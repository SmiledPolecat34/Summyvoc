import request from 'supertest';
import { CONSENT_VERSION } from '@summyvoc/shared';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, del, H, login, makeUser, PASSWORD, patch, post, prisma, resetDb } from './helpers.js';

beforeAll(resetDb);
beforeEach(resetDb);

describe('authentification', () => {
  it('connecte un utilisateur valide et pose un cookie HttpOnly SameSite=Lax', async () => {
    await makeUser('a@test.io');
    const res = await request(app).post('/api/auth/login').set(H).send({ email: 'A@test.io', password: PASSWORD });
    expect(res.status).toBe(200);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/sv_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(res.body.user.email).toBe('a@test.io');
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash/);
  });

  it('stocke le mot de passe en Argon2id', async () => {
    const u = await makeUser('a@test.io');
    expect(u.passwordHash.startsWith('$argon2id$')).toBe(true);
  });

  it('refuse un mauvais mot de passe et verrouille après 5 échecs', async () => {
    await makeUser('a@test.io');
    for (let i = 0; i < 5; i++) {
      const r = await request(app).post('/api/auth/login').set(H).send({ email: 'a@test.io', password: 'mauvais-mot-de-passe' });
      expect(r.status).toBe(401);
    }
    const locked = await request(app).post('/api/auth/login').set(H).send({ email: 'a@test.io', password: PASSWORD });
    expect(locked.status).toBe(429);
  });

  it('refuse les comptes désactivés', async () => {
    await makeUser('off@test.io', 'USER', { active: false });
    const r = await request(app).post('/api/auth/login').set(H).send({ email: 'off@test.io', password: PASSWORD });
    expect(r.status).toBe(401);
  });

  it('exige l’authentification et l’en-tête CSRF', async () => {
    await makeUser('a@test.io');
    expect((await request(app).get('/api/recordings')).status).toBe(401);
    const noHeader = await request(app).post('/api/auth/login').send({ email: 'a@test.io', password: PASSWORD });
    expect(noHeader.status).toBe(403);
    const a = await login('a@test.io');
    const noCsrf = await a.post('/api/recordings').send({});
    expect(noCsrf.status).toBe(403);
    const badOrigin = await a.post('/api/recordings').set(H).set('Origin', 'https://evil.example').send({});
    expect(badOrigin.status).toBe(403);
  });

  it('déconnecte et invalide la session côté serveur', async () => {
    await makeUser('a@test.io');
    const a = await login('a@test.io');
    expect((await a.get('/api/auth/me')).status).toBe(200);
    const token = (await prisma.session.findFirstOrThrow()).id;
    await post(a, '/api/auth/logout');
    expect(await prisma.session.count({ where: { id: token } })).toBe(0);
    expect((await a.get('/api/auth/me')).status).toBe(401);
  });

  it('change le mot de passe (politique de complexité) et révoque les autres sessions', async () => {
    await makeUser('a@test.io');
    const a = await login('a@test.io');
    await login('a@test.io'); // second session
    expect(await prisma.session.count()).toBe(2);
    expect((await post(a, '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'court' })).status).toBe(400);
    expect((await post(a, '/api/auth/change-password', { currentPassword: 'faux', newPassword: 'Nouveau-Mot-De-Passe-1' })).status).toBe(401);
    expect((await post(a, '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Nouveau-Mot-De-Passe-1' })).status).toBe(204);
    expect(await prisma.session.count()).toBe(1);
  });
});

describe('consentement et préférences', () => {
  it('enregistre le consentement versionné et fusionne les préférences', async () => {
    await makeUser('a@test.io');
    const a = await login('a@test.io');
    expect((await a.get('/api/auth/me')).body.user.preferences.consent).toBeUndefined();
    expect((await post(a, '/api/auth/consent', { version: 'ancienne' })).status).toBe(400);
    const ok = await post(a, '/api/auth/consent', { version: CONSENT_VERSION });
    expect(ok.status).toBe(200);
    expect((await patch(a, '/api/auth/preferences', { tutorialDone: true })).status).toBe(200);
    const prefs = (await a.get('/api/auth/me')).body.user.preferences;
    expect(prefs.consent.version).toBe(CONSENT_VERSION); // not overwritten by the preferences update
    expect(prefs.tutorialDone).toBe(true);
    expect((await patch(a, '/api/auth/preferences', { consent: { version: CONSENT_VERSION } })).body.preferences.consent.version).toBe(CONSENT_VERSION);
    // unknown keys are ignored, not stored
    await patch(a, '/api/auth/preferences', { isAdmin: true });
    expect((await a.get('/api/auth/me')).body.user.preferences.isAdmin).toBeUndefined();
  });
});

describe('administration', () => {
  it('réserve /admin aux administrateurs', async () => {
    await makeUser('u@test.io');
    const u = await login('u@test.io');
    expect((await u.get('/api/admin/users')).status).toBe(403);
  });

  it('crée, désactive, réinitialise et supprime des comptes', async () => {
    await makeUser('admin@test.io', 'ADMIN');
    const admin = await login('admin@test.io');
    const created = await post(admin, '/api/admin/users', { name: 'Bob', email: 'bob@test.io', password: 'Bob-Secret-Phrase-123' });
    expect(created.status).toBe(201);
    expect(created.body.user.mustChangePassword).toBe(true);
    const id = created.body.user.id as string;
    expect((await post(admin, '/api/admin/users', { name: 'Bob', email: 'bob@test.io', password: 'Bob-Secret-Phrase-123' })).status).toBe(409);

    const bob = await request(app).post('/api/auth/login').set(H).send({ email: 'bob@test.io', password: 'Bob-Secret-Phrase-123' });
    expect(bob.status).toBe(200);

    expect((await patch(admin, `/api/admin/users/${id}`, { active: false })).status).toBe(200);
    expect(await prisma.session.count({ where: { userId: id } })).toBe(0);
    expect((await request(app).post('/api/auth/login').set(H).send({ email: 'bob@test.io', password: 'Bob-Secret-Phrase-123' })).status).toBe(401);

    expect((await post(admin, `/api/admin/users/${id}/reset-password`, { password: 'Autre-Mot-De-Passe-9' })).status).toBe(204);
    expect((await patch(admin, `/api/admin/users/${id}`, { active: true, limits: { dailyLlmRequests: 5 } })).status).toBe(200);
    expect((await del(admin, `/api/admin/users/${id}`)).status).toBe(204);
    expect(await prisma.user.count({ where: { id } })).toBe(0);
  });

  it('protège le dernier administrateur', async () => {
    const a = await makeUser('admin@test.io', 'ADMIN');
    const admin = await login('admin@test.io');
    expect((await patch(admin, `/api/admin/users/${a.id}`, { role: 'USER' })).status).toBe(403);
    expect((await del(admin, `/api/admin/users/${a.id}`)).status).toBe(403);
  });

  it('n’expose pas le contenu privé dans les stats', async () => {
    await makeUser('admin@test.io', 'ADMIN');
    const u = await makeUser('u@test.io');
    await prisma.recording.create({ data: { userId: u.id, title: 'Secret perso', status: 'COMPLETED' } });
    const admin = await login('admin@test.io');
    const stats = await admin.get('/api/admin/stats');
    const users = await admin.get('/api/admin/users');
    expect(stats.status).toBe(200);
    expect(stats.body.totals.recordings).toBe(1);
    expect(JSON.stringify([stats.body, users.body])).not.toContain('Secret perso');
    // and the admin cannot read another user's recording through the normal API
    const rec = await prisma.recording.findFirstOrThrow();
    expect((await admin.get(`/api/recordings/${rec.id}`)).status).toBe(404);
  });
});
