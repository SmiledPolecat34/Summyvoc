import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { H, app, installNetworkStubs, login, makeUser, post, prisma, resetDb } from './helpers.js';
import { seedCard, seedConversation, seedDocument, seedFolder, seedJob, seedQuiz, seedRecording } from './seed.js';

type Agent = Awaited<ReturnType<typeof login>>;
let alice: Agent;
let bob: Agent;
let admin: Agent;
let ids: { rec: string; seg: string; doc: string; quiz: string; card: string; conv: string; folder: string; job: string; draft: string; aliceId: string; bobId: string };

beforeAll(async () => {
  installNetworkStubs();
  await resetDb();
  const a = await makeUser('alice@test.io');
  const b = await makeUser('bob@test.io');
  await makeUser('admin@test.io', 'ADMIN');
  alice = await login('alice@test.io');
  bob = await login('bob@test.io');
  admin = await login('admin@test.io');
  const folder = await seedFolder(a.id);
  const rec = await seedRecording(a.id, { folderId: folder.id });
  const seg = await prisma.transcriptSegment.findFirstOrThrow({ where: { recordingId: rec.id } });
  const doc = await seedDocument(a.id, rec.id);
  const quiz = await seedQuiz(a.id, [rec.id]);
  const card = await seedCard(a.id, rec.id);
  const conv = await seedConversation(a.id, [rec.id]);
  const job = await seedJob(a.id, { recordingId: rec.id, status: 'FAILED', error: 'x' });
  const init = await post(alice, '/api/recordings/uploads', { name: 'a.wav', size: 100 });
  ids = { rec: rec.id, seg: seg.id, doc: doc.id, quiz: quiz.id, card: card.id, conv: conv.id, folder: folder.id, job: job.id, draft: init.body.id, aliceId: a.id, bobId: b.id };
});

/** Toutes les routes de l'API avec des identifiants plausibles. */
const routes = (): [string, string, object?][] => [
  ['GET', '/api/auth/me'], ['POST', '/api/auth/change-password', { currentPassword: 'a', newPassword: 'b' }], ['POST', '/api/auth/me/purge-data', { password: 'x' }],
  ['DELETE', '/api/auth/me', { password: 'x' }], ['POST', '/api/auth/consent', { version: 'x' }], ['PATCH', '/api/auth/preferences', {}],
  ['GET', '/api/dashboard'], ['GET', '/api/folders'], ['POST', '/api/folders', { name: 'x' }], ['PATCH', `/api/folders/${ids.folder}`, { name: 'y' }], ['DELETE', `/api/folders/${ids.folder}`],
  ['GET', '/api/recordings'], ['POST', '/api/recordings', {}], ['GET', `/api/recordings/${ids.rec}`], ['PATCH', `/api/recordings/${ids.rec}`, { title: 'x' }], ['DELETE', `/api/recordings/${ids.rec}`],
  ['GET', `/api/recordings/${ids.rec}/transcript`], ['PATCH', `/api/recordings/${ids.rec}/segments/${ids.seg}`, { text: 'x' }],
  ['POST', `/api/recordings/${ids.rec}/finalize`, {}], ['POST', `/api/recordings/${ids.rec}/cancel`, {}], ['POST', `/api/recordings/${ids.rec}/retry`, {}], ['GET', `/api/recordings/${ids.rec}/jobs`],
  ['GET', '/api/recordings/uploads/config'], ['POST', '/api/recordings/uploads', { name: 'a.wav', size: 10 }], ['GET', `/api/recordings/uploads/${ids.draft}`], ['POST', `/api/recordings/uploads/${ids.draft}/complete`, {}],
  ['POST', `/api/recordings/${ids.rec}/documents/generate`, { type: 'SUMMARY' }], ['GET', `/api/recordings/${ids.rec}/documents`], ['GET', `/api/documents/${ids.doc}`], ['PUT', `/api/documents/${ids.doc}`, { contentMd: 'x' }],
  ['DELETE', `/api/documents/${ids.doc}`], ['GET', `/api/documents/${ids.doc}/versions`], ['POST', `/api/documents/${ids.doc}/versions/1/restore`, {}], ['POST', `/api/documents/${ids.doc}/regenerate-section`, { heading: 'x' }],
  ['GET', `/api/recordings/${ids.rec}/export?format=md`], ['POST', '/api/quizzes/generate', { recordingIds: [ids.rec] }], ['GET', '/api/quizzes'], ['GET', `/api/quizzes/${ids.quiz}`], ['DELETE', `/api/quizzes/${ids.quiz}`],
  ['POST', `/api/quizzes/${ids.quiz}/attempts`, { answers: { q1: [1] } }], ['POST', `/api/recordings/${ids.rec}/flashcards/generate`, {}], ['GET', '/api/flashcards'], ['POST', `/api/flashcards/${ids.card}/review`, { known: true }], ['DELETE', `/api/flashcards/${ids.card}`],
  ['POST', '/api/chat/send', { message: 'x', recordingIds: [ids.rec] }], ['GET', '/api/chat/conversations'], ['GET', `/api/chat/conversations/${ids.conv}`], ['DELETE', `/api/chat/conversations/${ids.conv}`], ['POST', `/api/chat/conversations/${ids.conv}/regenerate`, {}], ['GET', '/api/chat/suggestions'],
  ['GET', '/api/search?q=budget'], ['GET', '/api/jobs'], ['GET', `/api/jobs/${ids.job}`], ['POST', `/api/jobs/${ids.job}/resume`, {}], ['POST', `/api/jobs/${ids.job}/retry`, {}],
  ['GET', '/api/integrations'], ['GET', '/api/integrations/notion/connect'], ['GET', '/api/integrations/notion/pages'], ['GET', '/api/integrations/notion/destinations'], ['POST', '/api/integrations/notion/import', { pageId: '1'.repeat(32) }], ['PUT', '/api/integrations/notion/config', {}], ['DELETE', '/api/integrations/notion'],
  ['POST', `/api/recordings/${ids.rec}/notion/export`, {}], ['GET', '/api/storage'], ['GET', '/api/storage/summary'], ['POST', '/api/storage/recordings/delete', { ids: [ids.rec] }], ['POST', '/api/storage/purge', { what: 'chats' }],
  ['POST', '/api/reports', { type: 'BUG', message: 'Un message assez long.' }], ['GET', '/api/ai/quotas'],
];
const ADMIN_ROUTES: [string, string, object?][] = [
  ['GET', '/api/admin/users'], ['POST', '/api/admin/users', { name: 'x', email: 'x@x.io', password: 'Abcdefghij12' }], ['PATCH', '/api/admin/users/x', { active: false }],
  ['POST', '/api/admin/users/x/reset-password', { password: 'Abcdefghij12' }], ['DELETE', '/api/admin/users/x'], ['GET', '/api/admin/stats'], ['GET', '/api/admin/reports'], ['POST', '/api/admin/reports/x/resend', {}],
];

const send = (agent: ReturnType<typeof request>, [method, url, body]: [string, string, object?], csrf = true) => {
  let r = agent[method.toLowerCase() as 'get'](url);
  if (csrf) r = r.set(H);
  return body !== undefined && method !== 'GET' ? r.send(body) : r;
};

describe('authentification obligatoire', () => {
  it('chaque route de l’API refuse un visiteur anonyme (401)', async () => {
    const failures: string[] = [];
    for (const rt of [...routes(), ...ADMIN_ROUTES]) {
      const r = await send(request(app), rt);
      if (r.status !== 401) failures.push(`${rt[0]} ${rt[1]} -> ${r.status}`);
    }
    expect(failures).toEqual([]);
  });

  it('la documentation de l’API et les routes inconnues sont protégées / en JSON', async () => {
    expect((await request(app).get('/api/docs/')).status).toBe(401);
    const unknown = await alice.get('/api/route-qui-nexiste-pas');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');
  });

  it('seuls /health et la connexion sont publics', async () => {
    expect((await request(app).get('/health')).body).toEqual({ status: 'ok' });
    expect((await request(app).post('/api/auth/login').set(H).send({ email: 'x@x.io', password: 'y' })).status).toBe(401);
  });
});

describe('protection CSRF', () => {
  it('toute requête qui modifie des données sans l’en-tête X-Requested-With est refusée', async () => {
    const failures: string[] = [];
    for (const rt of routes().filter(([m]) => m !== 'GET')) {
      const r = await send(alice, rt, false);
      if (r.status !== 403) failures.push(`${rt[0]} ${rt[1]} -> ${r.status}`);
    }
    expect(failures).toEqual([]);
  });

  it('les lectures (GET) restent possibles sans l’en-tête', async () => {
    expect((await alice.get('/api/recordings')).status).toBe(200);
  });
});

describe('droits administrateur', () => {
  it('un utilisateur simple reçoit 403 sur toutes les routes admin', async () => {
    const failures: string[] = [];
    for (const rt of ADMIN_ROUTES) {
      const r = await send(alice, rt);
      if (r.status !== 403) failures.push(`${rt[0]} ${rt[1]} -> ${r.status}`);
    }
    expect(failures).toEqual([]);
  });

  it('impossible de s’octroyer le rôle admin par les routes utilisateur (mass assignment)', async () => {
    await alice.patch('/api/auth/preferences').set(H).send({ role: 'ADMIN', tutorialDone: true });
    await alice.patch(`/api/recordings/${ids.rec}`).set(H).send({ userId: ids.bobId, status: 'FAILED', title: 'Renommé' });
    const u = await prisma.user.findUniqueOrThrow({ where: { id: ids.aliceId } });
    expect(u.role).toBe('USER');
    expect(u.preferences).not.toHaveProperty('role');
    const rec = await prisma.recording.findUniqueOrThrow({ where: { id: ids.rec } });
    expect(rec.userId).toBe(ids.aliceId); // propriétaire inchangé
    expect(rec.status).toBe('COMPLETED');
    expect(rec.title).toBe('Renommé');
    await prisma.recording.update({ where: { id: ids.rec }, data: { title: 'Réunion produit' } });
  });

  it('l’administrateur ne voit pas le contenu des enregistrements des utilisateurs', async () => {
    expect((await admin.get(`/api/recordings/${ids.rec}`)).status).toBe(404);
    expect((await admin.get(`/api/recordings/${ids.rec}/transcript`)).status).toBe(404);
    expect((await admin.get(`/api/documents/${ids.doc}`)).status).toBe(404);
    expect((await admin.get(`/api/chat/conversations/${ids.conv}`)).status).toBe(404);
    const list = await admin.get('/api/recordings');
    expect(list.body.items).toHaveLength(0);
  });
});

describe('isolation entre utilisateurs (IDOR) sur chaque ressource', () => {
  it('Bob n’accède à aucune ressource d’Alice (404, jamais 200)', async () => {
    const touching = routes().filter(([, url]) => url.includes(ids.rec) || url.includes(ids.doc) || url.includes(ids.quiz) || url.includes(ids.card) || url.includes(ids.conv) || url.includes(ids.job) || url.includes(ids.draft) || url.includes(ids.folder));
    const failures: string[] = [];
    for (const rt of touching) {
      // Les requêtes d'écriture « génériques » de Bob ne doivent pas non plus aboutir sur les ressources d'Alice.
      const r = await send(bob, rt);
      if (![404, 409].includes(r.status)) failures.push(`${rt[0]} ${rt[1]} -> ${r.status}`);
    }
    expect(failures).toEqual([]);
  });

  it('après toutes ces tentatives, les données d’Alice sont intactes', async () => {
    expect(await prisma.recording.count({ where: { id: ids.rec } })).toBe(1);
    expect(await prisma.transcriptSegment.count({ where: { recordingId: ids.rec } })).toBe(4);
    expect(await prisma.document.count({ where: { id: ids.doc } })).toBe(1);
    expect(await prisma.quiz.count({ where: { id: ids.quiz } })).toBe(1);
    expect(await prisma.flashcard.count({ where: { id: ids.card } })).toBe(1);
    expect(await prisma.chatConversation.count({ where: { id: ids.conv } })).toBe(1);
    expect(await prisma.folder.count({ where: { id: ids.folder } })).toBe(1);
    expect(await prisma.processingJob.count({ where: { id: ids.job } })).toBe(1);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: ids.doc } })).contentMd).toContain('Le budget est validé');
  });

  it('les listes de Bob ne contiennent rien d’Alice', async () => {
    for (const url of ['/api/recordings', '/api/folders', '/api/quizzes', '/api/flashcards', '/api/chat/conversations', '/api/jobs']) {
      const r = await bob.get(url);
      expect(r.status, url).toBe(200);
      expect(JSON.stringify(r.body), url).not.toContain(ids.rec);
    }
    expect((await bob.get('/api/search?q=budget')).body.results).toHaveLength(0);
    expect((await bob.get('/api/storage')).body.recordings).toHaveLength(0);
    expect((await bob.get('/api/dashboard')).body.counts.recordings).toBe(0);
  });

  it('Bob ne peut pas rattacher ses ressources à celles d’Alice', async () => {
    expect((await post(bob, '/api/recordings', { folderId: ids.folder })).status).toBe(404);
    const mine = await seedRecording(ids.bobId, { title: 'À moi' });
    expect((await bob.patch(`/api/recordings/${mine.id}`).set(H).send({ folderId: ids.folder })).status).toBe(404);
    expect((await post(bob, '/api/folders', { name: 'sous-dossier', parentId: ids.folder })).status).toBe(404);
    expect((await post(bob, '/api/quizzes/generate', { recordingIds: [mine.id, ids.rec] })).status).toBe(404);
    expect((await post(bob, '/api/chat/send', { message: 'coucou', recordingIds: [ids.rec] })).status).toBe(404);
    expect((await post(bob, '/api/chat/send', { message: 'coucou', conversationId: ids.conv })).status).toBe(404);
    expect((await post(bob, '/api/storage/recordings/delete', { ids: [ids.rec] })).body.deleted).toBe(0);
  });
});

describe('entrées malformées : jamais d’erreur 500', () => {
  const garbage: string[] = [{}, [], null, 'texte', 12345, true, JSON.parse('{"__proto__":{"admin":true},"constructor":{"prototype":{"admin":true}}}'), { a: 'x'.repeat(5000) }, { title: { $ne: null } }, { ids: 'pas-un-tableau', name: ['x'], email: 42 }].map((b) => JSON.stringify(b));

  it('les routes d’écriture rejettent proprement les corps invalides (4xx)', async () => {
    const targets = routes().filter(([m, url]) => m !== 'GET' && !url.includes('/uploads') && !url.includes('logout'));
    const bad: string[] = [];
    for (const [method, url] of targets) {
      for (const body of garbage) {
        const r = await alice[method.toLowerCase() as 'post'](url).set(H).set('Content-Type', 'application/json').send(body);
        if (r.status >= 500) bad.push(`${method} ${url} ${body.slice(0, 40)} -> ${r.status}`);
      }
    }
    expect(bad).toEqual([]);
  }, 120_000);

  it('les identifiants piégés dans l’URL donnent 404 ou 400', async () => {
    const evil = ['../../etc/passwd', '%00', "' OR 1=1 --", '<script>alert(1)</script>', 'x'.repeat(2000), '..%2f..%2fetc', '{{7*7}}'];
    const bad: string[] = [];
    for (const id of evil) {
      for (const url of [`/api/recordings/${encodeURIComponent(id)}`, `/api/documents/${encodeURIComponent(id)}`, `/api/quizzes/${encodeURIComponent(id)}`, `/api/jobs/${encodeURIComponent(id)}`, `/api/chat/conversations/${encodeURIComponent(id)}`, `/api/recordings/uploads/${encodeURIComponent(id)}`]) {
        const r = await alice.get(url);
        if (![400, 404].includes(r.status)) bad.push(`${url.slice(0, 60)} -> ${r.status}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('JSON invalide et corps trop gros : erreurs 4xx propres', async () => {
    const broken = await alice.post('/api/folders').set(H).set('Content-Type', 'application/json').send('{"name": ');
    expect(broken.status).toBe(400);
    const huge = await alice.post('/api/folders').set(H).send({ name: 'x'.repeat(2_000_000) });
    expect(huge.status).toBe(413);
  });

  it('paramètres de requête hors limites : 400', async () => {
    for (const url of ['/api/recordings?page=0', '/api/recordings?pageSize=1000', '/api/recordings?page=abc', '/api/search?q=a', '/api/search?q=budget&limit=999', '/api/jobs?limit=0', '/api/search?q=budget&sort=hack']) {
      expect((await alice.get(url)).status, url).toBe(400);
    }
  });
});

describe('en-têtes de sécurité et cookies', () => {
  it('CSP stricte, pas de x-powered-by, cookie de session HttpOnly + SameSite', async () => {
    const r = await request(app).post('/api/auth/login').set(H).send({ email: 'alice@test.io', password: 'Sup3r-Secret-Pass' });
    expect(r.status).toBe(200);
    const csp = String(r.headers['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(r.headers['x-powered-by']).toBeUndefined();
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    const cookie = String(r.headers['set-cookie']);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('la réponse de connexion ne contient jamais le hash du mot de passe', async () => {
    const r = await request(app).post('/api/auth/login').set(H).send({ email: 'alice@test.io', password: 'Sup3r-Secret-Pass' });
    expect(JSON.stringify(r.body)).not.toMatch(/argon2|passwordHash/i);
    const me = await alice.get('/api/auth/me');
    expect(JSON.stringify(me.body)).not.toMatch(/argon2|passwordHash/i);
    const users = await admin.get('/api/admin/users');
    expect(JSON.stringify(users.body)).not.toMatch(/argon2|passwordHash/i);
  });
});
