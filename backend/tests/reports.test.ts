import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { H, addResponder, app, fetchLog, installNetworkStubs, json, login, makeUser, post, prisma, resetDb } from './helpers.js';

const OWNER = 'proprietaire@example.test';
let mode: 'ok' | 'fail' = 'ok';
const mails = () => fetchLog.filter((f) => f.url === 'https://api.resend.com/emails');

let alice: Awaited<ReturnType<typeof login>>;
let admin: Awaited<ReturnType<typeof login>>;

beforeAll(async () => {
  installNetworkStubs();
  addResponder((url) => {
    if (url !== 'https://api.resend.com/emails') return undefined;
    return mode === 'ok' ? json({ id: 'mail_1' }) : json({ message: 'The domain is not verified' }, 422);
  });
  await resetDb();
  await makeUser('alice@test.io');
  await makeUser('admin@test.io', 'ADMIN');
  alice = await login('alice@test.io');
  admin = await login('admin@test.io');
});

describe('signalements', () => {
  it('enregistre le message et l’envoie à l’administrateur avec reply-to sur l’utilisateur', async () => {
    mode = 'ok';
    const before = mails().length;
    const r = await post(alice, '/api/reports', { type: 'BUG', message: 'Le bouton <b>Démarrer</b> ne répond pas après le test audio.' });
    expect(r.status).toBe(201);
    expect(r.body.delivered).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain(OWNER); // le destinataire n'est jamais révélé
    const sent = mails().slice(before);
    expect(sent).toHaveLength(1);
    const mail = sent[0]!.body as { to: string[]; reply_to: string; subject: string; text: string; html: string };
    expect(mail.to).toEqual([OWNER]);
    expect(mail.reply_to).toBe('alice@test.io');
    expect(mail.subject).toContain('Bug');
    expect(mail.text).toContain('ne répond pas');
    expect(mail.text).toContain('alice@test.io');
    expect(mail.html).toContain('&lt;b&gt;Démarrer&lt;/b&gt;'); // contenu utilisateur échappé dans le HTML
    expect(mail.html).not.toContain('<b>Démarrer</b>');
    const row = await prisma.report.findFirstOrThrow({ orderBy: { createdAt: 'desc' } });
    expect(row.emailStatus).toBe('SENT');
    expect(row.type).toBe('BUG');
  });

  it('refuse un message trop court ou un type inconnu', async () => {
    expect((await post(alice, '/api/reports', { type: 'BUG', message: 'court' })).status).toBe(400);
    expect((await post(alice, '/api/reports', { type: 'PIRATAGE', message: 'Un message assez long pour passer.' })).status).toBe(400);
    expect((await post(alice, '/api/reports', { type: 'OTHER', message: 'x'.repeat(3001) })).status).toBe(400);
  });

  it('envoie le script reçu comme du texte inerte, sans balise exécutable dans l’e-mail HTML', async () => {
    const message = 'Il y a un pb de div, faut fix ca\n<script>alert("Hello world!")</script>\n<img src=x onerror="alert(1)">';
    const before = mails().length;
    const response = await post(alice, '/api/reports', { type: 'BUG', message });
    expect(response.status).toBe(201);
    const mail = mails().slice(before)[0]!.body as { text: string; html: string };
    expect(mail.text).toContain(message);
    expect(mail.html).toContain('&lt;script&gt;alert(&quot;Hello world!&quot;)&lt;/script&gt;');
    expect(mail.html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(mail.html).not.toMatch(/<script\b|<img\b/i);
  });

  it('échec d’envoi : le message est quand même enregistré, puis l’admin peut renvoyer l’e-mail', async () => {
    mode = 'fail';
    const r = await post(alice, '/api/reports', { type: 'SUGGESTION', message: 'Ce serait bien d’exporter les quiz en PDF.' });
    expect(r.status).toBe(201);
    expect(r.body.delivered).toBe(false);
    const row = await prisma.report.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(row.emailStatus).toBe('FAILED');
    expect(row.emailError).toContain('domain is not verified');

    mode = 'ok';
    const re = await post(admin, `/api/admin/reports/${r.body.id}/resend`);
    expect(re.status).toBe(200);
    expect(re.body.status).toBe('SENT');
    expect((await prisma.report.findUniqueOrThrow({ where: { id: r.body.id } })).emailStatus).toBe('SENT');
  });

  it('liste réservée à l’administrateur', async () => {
    expect((await alice.get('/api/admin/reports')).status).toBe(403);
    expect((await post(alice, `/api/admin/reports/xxx/resend`)).status).toBe(403);
    const list = await admin.get('/api/admin/reports');
    expect(list.status).toBe(200);
    expect(list.body.reports.length).toBeGreaterThanOrEqual(2);
    expect(list.body.reports[0].user.email).toBeTruthy();
  });

  it('limite à 5 signalements par heure et par utilisateur', async () => {
    await makeUser('spam@test.io');
    const spam = await login('spam@test.io');
    for (let i = 0; i < 5; i++) expect((await post(spam, '/api/reports', { type: 'OTHER', message: `Message numéro ${i + 1} pour tester la limite.` })).status).toBe(201);
    const sixth = await post(spam, '/api/reports', { type: 'OTHER', message: 'Un sixième message qui doit être refusé.' });
    expect(sixth.status).toBe(429);
  });

  it('exige d’être connecté', async () => {
    const r = await request(app).post('/api/reports').set(H).send({ type: 'BUG', message: 'Message sans être connecté.' });
    expect(r.status).toBe(401);
  });
});

describe('service e-mail : état et test d’envoi (administrateur)', () => {
  it('l’état indique la configuration, masque le destinataire et ne révèle jamais la clé API', async () => {
    const r = await admin.get('/api/admin/email');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ configured: true, hasKey: true, hasRecipient: true, usesTestSender: true });
    expect(r.body.to).toMatch(/^p•+@example\.test$/);
    const text = JSON.stringify(r.body);
    expect(text).not.toContain(OWNER);
    expect(text).not.toMatch(/re_[A-Za-z0-9]{8,}/);
  });

  it('« envoyer un test » part vers l’adresse configurée, sans reply-to, et le dit', async () => {
    mode = 'ok';
    const before = mails().length;
    const r = await post(admin, '/api/admin/email/test');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });
    const sent = mails().slice(before);
    expect(sent).toHaveLength(1);
    const mail = sent[0]!.body as { to: string[]; subject: string; reply_to?: string };
    expect(mail.to).toEqual([OWNER]);
    expect(mail.subject).toContain('test');
    expect(mail.reply_to).toBeUndefined();
  });

  it('un refus du fournisseur est expliqué (domaine non vérifié…) au lieu d’un faux succès', async () => {
    mode = 'fail';
    const r = await post(admin, '/api/admin/email/test');
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(false);
    expect(r.body.error).toContain('422');
    expect(r.body.error).toContain('domain');
    mode = 'ok';
  });

  it('réservé aux administrateurs et protégé contre le CSRF', async () => {
    expect((await alice.get('/api/admin/email')).status).toBe(403);
    expect((await post(alice, '/api/admin/email/test')).status).toBe(403);
    const anon = request(app);
    expect((await anon.get('/api/admin/email')).status).toBe(401);
    expect((await admin.post('/api/admin/email/test')).status).toBe(403); // sans l'en-tête anti-CSRF
    expect(H['X-Requested-With']).toBe('summyvoc');
  });
});
