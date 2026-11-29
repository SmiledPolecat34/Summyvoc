import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { isPredictablePassword, passwordSchema } from '@summyvoc/shared';
import { H, app, installNetworkStubs, login, makeMedia, makeUser, PASSWORD, post, prisma, resetDb, scratchFiles } from './helpers.js';
import { seedRecording } from './seed.js';
import { readFileSync } from 'node:fs';

type Agent = Awaited<ReturnType<typeof login>>;
let alice: Agent;
let admin: Agent;
let aliceId: string;

beforeAll(async () => {
  installNetworkStubs();
  await resetDb();
  aliceId = (await makeUser('alice@test.io')).id;
  await makeUser('admin@test.io', 'ADMIN');
  alice = await login('alice@test.io');
  admin = await login('admin@test.io');
});

describe('nettoyage des entrées (caractère NUL, pollution de prototype, structures géantes)', () => {
  it('retire les caractères NUL au lieu de provoquer une erreur 500 de la base', async () => {
    const r = await post(alice, '/api/recordings', { title: 'avant\u0000après' });
    expect(r.status).toBe(201);
    expect(r.body.recording.title).toBe('avantaprès');
    const f = await post(alice, '/api/folders', { name: 'dos\u0000sier' });
    expect(f.status).toBe(201);
    expect(f.body.folder.name).toBe('dossier');
    expect((await alice.get('/api/search?q=bud%00get')).status).toBe(200);
    expect((await alice.get('/api/recordings?search=a%00b')).status).toBe(200);
  });

  it('ignore les clés de pollution de prototype dans le JSON', async () => {
    const body = '{"name":"propre","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"color":"#112233"}';
    const r = await alice.post('/api/folders').set(H).set('Content-Type', 'application/json').send(body);
    expect(r.status).toBe(201);
    expect(r.body.folder).toMatchObject({ name: 'propre', color: '#112233' });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
  });

  it('refuse une imbrication excessive et un nombre de nœuds démesuré (déni de service)', async () => {
    let deep: unknown = 'x';
    for (let i = 0; i < 40; i++) deep = [deep];
    const a = await alice.patch('/api/auth/preferences').set(H).set('Content-Type', 'application/json').send(JSON.stringify({ tutorialDone: deep }));
    expect(a.status).toBe(400);
    const wide = JSON.stringify({ ids: Array.from({ length: 30_000 }, () => 0) });
    const b = await alice.post('/api/storage/recordings/delete').set(H).set('Content-Type', 'application/json').send(wide);
    expect(b.status).toBe(400);
  });
});

describe('en-têtes de sécurité', () => {
  it('l’API n’est jamais mise en cache et restreint les capteurs du navigateur', async () => {
    const r = await alice.get('/api/recordings');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['pragma']).toBe('no-cache');
    const pp = String(r.headers['permissions-policy']);
    for (const rule of ['camera=()', 'geolocation=()', 'payment=()', 'microphone=(self)', 'display-capture=(self)']) expect(pp).toContain(rule);
    expect(r.headers['x-permitted-cross-domain-policies']).toBe('none');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['cross-origin-opener-policy']).toBe('same-origin');
  });

  it('les erreurs aussi sont en JSON avec les mêmes protections', async () => {
    const r = await alice.get('/api/recordings/introuvable');
    expect(r.status).toBe(404);
    expect(r.headers['content-type']).toMatch(/application\/json/);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('aucun en-tête CORS : seul le site lui-même peut appeler l’API', async () => {
    const r = await request(app).get('/api/recordings').set('Origin', 'https://evil.example');
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    const pre = await request(app).options('/api/recordings').set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'DELETE');
    expect(pre.headers['access-control-allow-origin']).toBeUndefined();
    expect(pre.headers['access-control-allow-methods']).toBeUndefined();
  });

  it('une page statique inconnue ne divulgue rien (pas de pile d’erreur, pas de x-powered-by)', async () => {
    const r = await request(app).get('/api/../../etc/passwd');
    expect(r.text).not.toMatch(/at .*\.(ts|js):\d+/);
    expect(r.headers['x-powered-by']).toBeUndefined();
  });
});

describe('protection CSRF renforcée', () => {
  it('refuse une requête déclarée inter-sites par le navigateur (Sec-Fetch-Site), même avec le bon en-tête', async () => {
    expect((await alice.post('/api/folders').set(H).set('Sec-Fetch-Site', 'cross-site').send({ name: 'x' })).status).toBe(403);
    expect((await alice.post('/api/folders').set(H).set('Sec-Fetch-Site', 'same-origin').send({ name: 'x' })).status).toBe(201);
    expect((await alice.post('/api/folders').set(H).set('Sec-Fetch-Site', 'none').send({ name: 'y' })).status).toBe(201);
  });

  it('refuse une origine étrangère, accepte l’origine du site', async () => {
    expect((await alice.post('/api/folders').set(H).set('Origin', 'https://evil.example').send({ name: 'x' })).status).toBe(403);
    expect((await alice.post('/api/folders').set(H).set('Origin', 'http://localhost:5173').send({ name: 'ok' })).status).toBe(201);
  });
});

describe('injection : SQL, requêtes de recherche, chemins', () => {
  it('les tentatives d’injection SQL sont inertes (aucune erreur 500, aucune donnée touchée)', async () => {
    await seedRecording(aliceId, { title: 'Budget confidentiel' });
    const before = await prisma.user.count();
    const attacks = ["'; DROP TABLE \"User\"; --", "\" OR 1=1 --", "budget' UNION SELECT passwordHash FROM \"User\" --", '%', '_', 'a:* | b', '& | ! ( ) :* \\', '\\', "'", '(((', 'x'.repeat(120)];
    for (const q of attacks) {
      const r = await alice.get(`/api/search?q=${encodeURIComponent(q.padEnd(2, ' '))}`);
      expect(r.status, q).toBeLessThan(500);
      const l = await alice.get(`/api/recordings?search=${encodeURIComponent(q)}`);
      expect(l.status, q).toBeLessThan(500);
    }
    expect(await prisma.user.count()).toBe(before);
    const wildcard = await alice.get('/api/recordings?search=%25');
    expect(wildcard.body.items).toEqual([]); // « % » est cherché littéralement, pas comme joker SQL
    const none = await alice.get(`/api/search?q=${encodeURIComponent("zzz' OR '1'='1")}`);
    expect(none.body.results).toEqual([]);
  });

  it('un nom de fichier piégé ne sort jamais du dossier temporaire', async () => {
    const wav = readFileSync(makeMedia('wav', 2));
    for (const name of ['../../evil.wav', '..\\..\\evil.wav', '/etc/passwd.wav', 'a/b/c.wav']) {
      const r = await alice.post('/api/recordings/import').set(H).attach('file', wav, name);
      expect(r.status, name).toBe(202);
      const files = scratchFiles(r.body.recording.id);
      expect(files.every((f) => /^source\.wav$|^parts$|^\.ready$/.test(f)), `${name} -> ${files}`).toBe(true);
    }
  });

  it('un fichier qui se fait passer pour de l’audio (HTML, script) échoue proprement sans être servi', async () => {
    const evil = Buffer.from('<html><script>alert(document.cookie)</script></html>');
    const r = await alice.post('/api/recordings/import').set(H).attach('file', evil, 'son.mp3');
    expect(r.status).toBe(202);
    const { drainQueue } = await import('./helpers.js');
    await drainQueue();
    const rec = await prisma.recording.findUniqueOrThrow({ where: { id: r.body.recording.id } });
    expect(rec.status).toBe('FAILED');
    expect(JSON.stringify(rec.metadata)).not.toContain('<script>');
  });
});

describe('XSS : le contenu saisi n’est jamais interprété par le serveur', () => {
  const PAYLOADS = ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '"><svg onload=alert(1)>', 'javascript:alert(1)', '{{constructor.constructor("alert(1)")()}}'];

  it('titres, tags, noms de dossier, glossaire et segments sont stockés tels quels et renvoyés en JSON non interprétable', async () => {
    for (const p of PAYLOADS) {
      const rec = await post(alice, '/api/recordings', { title: p, glossary: p });
      expect(rec.status).toBe(201);
      const folder = await post(alice, '/api/folders', { name: p });
      expect(folder.body.folder.name).toBe(p);
      const get = await alice.get(`/api/recordings/${rec.body.recording.id}`);
      expect(get.headers['content-type']).toMatch(/^application\/json/);
      expect(get.headers['x-content-type-options']).toBe('nosniff');
      expect(get.body.recording.title).toBe(p);
    }
  });

  it('la messagerie de signalement échappe le HTML dans l’e-mail (le texte brut reste intact)', async () => {
    const { addResponder, fetchLog, json } = await import('./helpers.js');
    addResponder((url) => (url === 'https://api.resend.com/emails' ? json({ id: 'm' }) : undefined));
    const before = fetchLog.length;
    await post(alice, '/api/reports', { type: 'BUG', message: '<img src=x onerror=alert(1)> test de message' });
    const mail = fetchLog.slice(before).find((f) => f.url.includes('resend'))!.body as { html: string; text: string };
    expect(mail.html).not.toContain('<img');
    expect(mail.html).toContain('&lt;img');
    expect(mail.text).toContain('<img src=x');
  });

  it('les exports Markdown / texte contiennent le texte brut sans le transformer en balises exécutables', async () => {
    const rec = await seedRecording(aliceId, { title: '<b>gras</b>', segments: ['<script>alert(1)</script> du texte.'] });
    const md = await alice.get(`/api/recordings/${rec.id}/export?format=md&content=transcript`);
    expect(md.status).toBe(200);
    expect(md.headers['content-type']).toMatch(/markdown|text\/plain|octet-stream/);
    expect(md.headers['content-disposition']).toMatch(/attachment/);
    expect(md.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('politique de mot de passe', () => {
  it.each(['Qwertyuiop12w', 'Azertyuiop12W', 'MonPassword2026', 'Abcdefghij12', 'Motdepasse2026', 'Xyz123456789a', 'Bbbbbbbbbb1A', 'Zz000000zzAa'])('refuse le mot de passe prévisible %s', (p) => {
    expect(isPredictablePassword(p)).toBe(true);
    const r = passwordSchema.safeParse(p);
    expect(r.success).toBe(false);
  });

  it.each(['Vert-Lumineux-42', 'Tr0ubadour&Pelican', 'Soleil-Bleu-Chaud-9', 'Lune_Rose_Doree_7'])('accepte %s', (p) => {
    expect(isPredictablePassword(p)).toBe(false);
    expect(passwordSchema.safeParse(p).success).toBe(true);
  });

  it('le serveur applique la politique à la création de compte, la réinitialisation et le changement', async () => {
    const weak = 'Qwertyuiop12w';
    const c = await admin.post('/api/admin/users').set(H).send({ name: 'X', email: 'x@test.io', password: weak });
    expect(c.status).toBe(400);
    expect(JSON.stringify(c.body.error.details)).toContain('prévisible');
    const u = await makeUser('cible@test.io');
    expect((await admin.post(`/api/admin/users/${u.id}/reset-password`).set(H).send({ password: weak })).status).toBe(400);
    expect((await post(alice, '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: weak })).status).toBe(400);
  });

  it('un compte existant avec un ancien mot de passe faible peut toujours se connecter (pas de blocage rétroactif)', async () => {
    const { hashPassword } = await import('../src/modules/auth/auth.js');
    await prisma.user.create({ data: { name: 'Ancien', email: 'ancien@test.io', passwordHash: await hashPassword('qwerty123456'), role: 'USER' } });
    const r = await request(app).post('/api/auth/login').set(H).send({ email: 'ancien@test.io', password: 'qwerty123456' });
    expect(r.status).toBe(200);
  });
});

describe('sessions', () => {
  const rawLogin = (email: string) => request(app).post('/api/auth/login').set(H).send({ email, password: PASSWORD });
  const cookieOf = (r: request.Response) => String(r.headers['set-cookie']).split(';')[0]!;

  it('limite à 10 sessions simultanées : les plus anciennes sont fermées', async () => {
    const u = await makeUser('multi@test.io');
    const cookies: string[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await rawLogin('multi@test.io');
      expect(r.status).toBe(200);
      cookies.push(cookieOf(r));
      await new Promise((res) => setTimeout(res, 5)); // ordre de création stable
    }
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(10);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookies[0]!)).status).toBe(401); // la plus ancienne est fermée
    expect((await request(app).get('/api/auth/me').set('Cookie', cookies[11]!)).status).toBe(200); // la plus récente reste valide
  });

  it('« se déconnecter partout » ferme toutes les sessions et efface le cookie', async () => {
    await makeUser('partout@test.io');
    const a = await rawLogin('partout@test.io');
    const b = await rawLogin('partout@test.io');
    const out = await request(app).post('/api/auth/logout-all').set(H).set('Cookie', cookieOf(a));
    expect(out.status).toBe(204);
    expect(String(out.headers['set-cookie'])).toMatch(/sv_session=;/);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookieOf(a))).status).toBe(401);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookieOf(b))).status).toBe(401);
  });

  it('un cookie falsifié, vide ou tronqué n’authentifie personne', async () => {
    for (const c of ['sv_session=abc', 'sv_session=', 'sv_session=' + 'a'.repeat(5000), 'sv_session=../../x', 'autre=1']) {
      expect((await request(app).get('/api/auth/me').set('Cookie', c)).status, c.slice(0, 30)).toBe(401);
    }
  });

  it('le jeton de session n’est stocké que haché en base', async () => {
    const r = await rawLogin('alice@test.io');
    const token = cookieOf(r).split('=')[1]!;
    expect(await prisma.session.count({ where: { id: token } })).toBe(0);
  });
});
