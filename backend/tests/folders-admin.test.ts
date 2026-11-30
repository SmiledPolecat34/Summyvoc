import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { H, app, installNetworkStubs, login, makeUser, PASSWORD, post, prisma, resetDb } from './helpers.js';
import { seedDocument, seedFolder, seedQuiz, seedRecording } from './seed.js';

type Agent = Awaited<ReturnType<typeof login>>;
let alice: Agent;
let bob: Agent;
let admin: Agent;
let aliceId: string;
let bobId: string;
let adminId: string;

beforeAll(async () => {
  installNetworkStubs();
  await resetDb();
  aliceId = (await makeUser('alice@test.io')).id;
  bobId = (await makeUser('bob@test.io')).id;
  adminId = (await makeUser('admin@test.io', 'ADMIN')).id;
  alice = await login('alice@test.io');
  bob = await login('bob@test.io');
  admin = await login('admin@test.io');
});

describe('dossiers', () => {
  it('crée un dossier avec couleur par défaut et le liste', async () => {
    const r = await post(alice, '/api/folders', { name: 'Droit' });
    expect(r.status).toBe(201);
    expect(r.body.folder).toMatchObject({ name: 'Droit', color: '#64748b', parentId: null });
    const list = await alice.get('/api/folders');
    expect(list.body.folders.map((f: { name: string }) => f.name)).toContain('Droit');
  });

  it('gère l’imbrication et refuse un dossier parent étranger', async () => {
    const parent = (await post(alice, '/api/folders', { name: 'Parent' })).body.folder;
    const child = await post(alice, '/api/folders', { name: 'Enfant', parentId: parent.id, color: '#0f766e' });
    expect(child.status).toBe(201);
    expect(child.body.folder.parentId).toBe(parent.id);
    expect((await post(bob, '/api/folders', { name: 'Intrus', parentId: parent.id })).status).toBe(404);
  });

  it.each([[{ name: '' }], [{ name: 'x'.repeat(81) }], [{ name: 'ok', color: 'rouge' }], [{ name: 'ok', color: '#12345' }], [{ name: 'ok', color: '#GGGGGG' }], [{}]])('refuse la création %j', async (body) => {
    expect((await post(alice, '/api/folders', body)).status).toBe(400);
  });

  it('renomme, recolore, déplace ; un dossier ne peut pas être son propre parent', async () => {
    const f = (await post(alice, '/api/folders', { name: 'Brouillon' })).body.folder;
    const g = (await post(alice, '/api/folders', { name: 'Autre' })).body.folder;
    let r = await alice.patch(`/api/folders/${f.id}`).set(H).send({ name: 'Final', color: '#2563eb', parentId: g.id });
    expect(r.body.folder).toMatchObject({ name: 'Final', color: '#2563eb', parentId: g.id });
    r = await alice.patch(`/api/folders/${f.id}`).set(H).send({ parentId: f.id });
    expect(r.status).toBe(400);
    r = await alice.patch(`/api/folders/${f.id}`).set(H).send({ parentId: null });
    expect(r.body.folder.parentId).toBeNull();
    expect((await alice.patch(`/api/folders/${f.id}`).set(H).send({ name: '' })).status).toBe(400);
  });

  it('supprimer un dossier garde ses enregistrements (sans dossier) et ses sous-dossiers deviennent racine', async () => {
    const parent = await seedFolder(aliceId, 'Parent à supprimer');
    const child = await seedFolder(aliceId, 'Enfant', parent.id);
    const rec = await seedRecording(aliceId, { folderId: parent.id, title: 'Reste là' });
    expect((await alice.delete(`/api/folders/${parent.id}`).set(H)).status).toBe(204);
    expect((await prisma.recording.findUniqueOrThrow({ where: { id: rec.id } })).folderId).toBeNull();
    expect((await prisma.folder.findUniqueOrThrow({ where: { id: child.id } })).parentId).toBeNull();
    expect((await alice.delete(`/api/folders/${parent.id}`).set(H)).status).toBe(404);
  });

  it('Bob ne voit, ne renomme ni ne supprime les dossiers d’Alice', async () => {
    const f = await seedFolder(aliceId, 'Secret');
    expect((await bob.get('/api/folders')).body.folders.map((x: { id: string }) => x.id)).not.toContain(f.id);
    expect((await bob.patch(`/api/folders/${f.id}`).set(H).send({ name: 'pwned' })).status).toBe(404);
    expect((await bob.delete(`/api/folders/${f.id}`).set(H)).status).toBe(404);
    expect((await prisma.folder.findUniqueOrThrow({ where: { id: f.id } })).name).toBe('Secret');
  });
});

describe('administration : comptes', () => {
  const create = (body: object) => admin.post('/api/admin/users').set(H).send(body);

  it('crée un compte (e-mail normalisé, changement de mot de passe imposé)', async () => {
    const r = await create({ name: 'Carla', email: '  Carla@Test.IO ', password: 'Temporaire-12x' });
    expect(r.status).toBe(201);
    expect(r.body.user).toMatchObject({ name: 'Carla', email: 'carla@test.io', role: 'USER', active: true, mustChangePassword: true });
    expect(JSON.stringify(r.body)).not.toMatch(/argon2|passwordHash/);
  });

  it('refuse e-mail en double (409), e-mail invalide, mot de passe faible, nom vide, rôle inconnu', async () => {
    expect((await create({ name: 'Doublon', email: 'alice@test.io', password: 'Temporaire-12x' })).status).toBe(409);
    expect((await create({ name: 'Doublon', email: 'ALICE@test.io', password: 'Temporaire-12x' })).status).toBe(409);
    for (const bad of [
      { name: 'X', email: 'pas-un-mail', password: 'Temporaire-12x' },
      { name: 'X', email: 'x1@test.io', password: 'court1A' },
      { name: 'X', email: 'x2@test.io', password: 'sansmajuscule12' },
      { name: 'X', email: 'x3@test.io', password: 'SANSMINUSCULE12' },
      { name: 'X', email: 'x4@test.io', password: 'SansChiffreIci' },
      { name: '', email: 'x5@test.io', password: 'Temporaire-12x' },
      { name: 'X', email: 'x6@test.io', password: 'Temporaire-12x', role: 'ROOT' },
    ]) expect((await create(bad)).status, JSON.stringify(bad)).toBe(400);
  });

  it('crée un administrateur supplémentaire', async () => {
    const r = await create({ name: 'Admin 2', email: 'admin2@test.io', password: 'Temporaire-12x', role: 'ADMIN' });
    expect(r.body.user.role).toBe('ADMIN');
  });

  it('la liste expose limites effectives, usage du jour et nombre d’enregistrements, sans contenu', async () => {
    await seedRecording(aliceId, { title: 'Contenu privé confidentiel' });
    const r = await admin.get('/api/admin/users');
    const a = r.body.users.find((u: { email: string }) => u.email === 'alice@test.io');
    expect(a._count.recordings).toBeGreaterThanOrEqual(1);
    expect(a.effectiveLimits).toMatchObject({ dailyAudioMinutes: expect.any(Number), dailyLlmRequests: expect.any(Number), storageMb: expect.any(Number), cloudMb: expect.any(Number) });
    expect(a.usageToday).toMatchObject({ audioMinutes: 0, llmRequests: 0 });
    expect(JSON.stringify(r.body)).not.toContain('Contenu privé confidentiel');
  });

  it('modifie les limites (et elles s’appliquent) puis les valeurs invalides sont refusées', async () => {
    const r = await admin.patch(`/api/admin/users/${bobId}`).set(H).send({ limits: { dailyLlmRequests: 7, storageMb: 5, cloudMb: 250 } });
    expect(r.body.user.limits).toMatchObject({ dailyLlmRequests: 7, storageMb: 5, cloudMb: 250 });
    expect((await bob.get('/api/auth/me')).body.quota.limits).toMatchObject({ dailyLlmRequests: 7, storageMb: 5, cloudMb: 250 });
    expect((await bob.get('/api/storage/summary')).body.quotaBytes).toBe(5 * 1024 * 1024);
    for (const limits of [{ dailyLlmRequests: -1 }, { storageMb: 1e9 }, { cloudMb: -5 }, { dailyAudioMinutes: 1.5 }, { storageMb: 'beaucoup' }]) {
      expect((await admin.patch(`/api/admin/users/${bobId}`).set(H).send({ limits })).status, JSON.stringify(limits)).toBe(400);
    }
  });

  it('désactiver un compte ferme ses sessions et empêche la connexion ; le réactiver la rétablit', async () => {
    const u = await makeUser('temp@test.io');
    const s = await login('temp@test.io');
    expect((await s.get('/api/auth/me')).status).toBe(200);
    await admin.patch(`/api/admin/users/${u.id}`).set(H).send({ active: false });
    expect((await s.get('/api/auth/me')).status).toBe(401);
    expect((await request(app).post('/api/auth/login').set(H).send({ email: 'temp@test.io', password: PASSWORD })).status).toBe(401);
    await admin.patch(`/api/admin/users/${u.id}`).set(H).send({ active: true });
    expect((await request(app).post('/api/auth/login').set(H).send({ email: 'temp@test.io', password: PASSWORD })).status).toBe(200);
  });

  it('renomme et change le rôle ; rôle ou champ inconnu refusés', async () => {
    const u = await makeUser('promo@test.io');
    const r = await admin.patch(`/api/admin/users/${u.id}`).set(H).send({ name: 'Promu', role: 'ADMIN' });
    expect(r.body.user).toMatchObject({ name: 'Promu', role: 'ADMIN' });
    expect((await admin.patch(`/api/admin/users/${u.id}`).set(H).send({ role: 'ROOT' })).status).toBe(400);
    expect((await admin.patch('/api/admin/users/inexistant').set(H).send({ name: 'x' })).status).toBe(404);
  });

  it('réinitialiser le mot de passe ferme les sessions, impose un changement et lève le verrouillage', async () => {
    const u = await makeUser('reset@test.io', 'USER', { failedLogins: 5, lockedUntil: new Date(Date.now() + 600_000) });
    const r = await admin.post(`/api/admin/users/${u.id}/reset-password`).set(H).send({ password: 'Nouveau-Temp-12' });
    expect(r.status).toBe(204);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.mustChangePassword).toBe(true);
    expect(row.failedLogins).toBe(0);
    expect(row.lockedUntil).toBeNull();
    expect((await request(app).post('/api/auth/login').set(H).send({ email: 'reset@test.io', password: 'Nouveau-Temp-12' })).status).toBe(200);
    expect((await admin.post(`/api/admin/users/${u.id}/reset-password`).set(H).send({ password: 'faible' })).status).toBe(400);
    expect((await admin.post('/api/admin/users/inexistant/reset-password').set(H).send({ password: 'Nouveau-Temp-12' })).status).toBe(404);
  });

  it('supprimer un compte emporte toutes ses données', async () => {
    const u = await makeUser('adieu@test.io');
    const rec = await seedRecording(u.id);
    await seedDocument(u.id, rec.id);
    await seedQuiz(u.id, [rec.id]);
    expect((await admin.delete(`/api/admin/users/${u.id}`).set(H)).status).toBe(204);
    expect(await prisma.recording.count({ where: { userId: u.id } })).toBe(0);
    expect(await prisma.document.count({ where: { userId: u.id } })).toBe(0);
    expect(await prisma.quiz.count({ where: { userId: u.id } })).toBe(0);
    expect((await admin.delete(`/api/admin/users/${u.id}`).set(H)).status).toBe(404);
  });

  it('protège l’administrateur : pas d’auto-suppression, pas de dernier admin rétrogradé ni désactivé', async () => {
    expect((await admin.delete(`/api/admin/users/${adminId}`).set(H)).status).toBe(403);
    // Il existe maintenant d'autres admins (admin2, promo) : on les retire pour tester le « dernier admin ».
    await prisma.user.updateMany({ where: { role: 'ADMIN', NOT: { id: adminId } }, data: { role: 'USER' } });
    expect((await admin.patch(`/api/admin/users/${adminId}`).set(H).send({ role: 'USER' })).status).toBe(403);
    expect((await admin.patch(`/api/admin/users/${adminId}`).set(H).send({ active: false })).status).toBe(403);
    expect(await prisma.user.count({ where: { role: 'ADMIN', active: true } })).toBe(1);
  });

  it('les statistiques comptent comptes, enregistrements et jobs sans exposer de contenu', async () => {
    const s = (await admin.get('/api/admin/stats')).body;
    expect(s.totals.users).toBeGreaterThanOrEqual(4);
    expect(s.totals.recordings).toBeGreaterThanOrEqual(1);
    expect(typeof s.jobs).toBe('object');
    expect(Array.isArray(s.usage30d)).toBe(true);
    expect(JSON.stringify(s)).not.toContain('Contenu privé');
  });
});
