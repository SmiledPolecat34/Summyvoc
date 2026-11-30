import { beforeAll, describe, expect, it } from 'vitest';
import { H, addResponder, drainQueue, fetchLog, installNetworkStubs, json, login, makeUser, post, prisma, resetDb } from './helpers.js';
import { QUESTIONS, seedCard, seedConversation, seedDocument, seedQuiz, seedRecording } from './seed.js';

type Agent = Awaited<ReturnType<typeof login>>;
let alice: Agent;
let aliceId: string;
let recId: string;
let failChat = false;

const sse = (req: ReturnType<typeof post>) => req.buffer(true).parse((r, cb) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => cb(null, d)); });
const events = (body: unknown) => String(body).split('\n\n').filter(Boolean).map((b) => ({ event: /event: (\w+)/.exec(b)?.[1] ?? '', data: JSON.parse(/data: (.*)/s.exec(b)?.[1] ?? 'null') as Record<string, unknown> }));

beforeAll(async () => {
  installNetworkStubs();
  addResponder((url) => (failChat && url.includes('chat/completions') ? json({ error: { message: 'requête invalide' } }, 400) : undefined));
  await resetDb();
  aliceId = (await makeUser('alice@test.io')).id;
  alice = await login('alice@test.io');
  recId = (await seedRecording(aliceId)).id;
});

describe('quiz : génération et consultation', () => {
  it('génère un quiz via un job, puis le liste sans les questions', async () => {
    const g = await post(alice, '/api/quizzes/generate', { recordingIds: [recId], count: 2, types: ['mcq_single', 'true_false'] });
    expect(g.status).toBe(202);
    expect(g.body.job.type).toBe('GENERATE_QUIZ');
    await drainQueue();
    const list = (await alice.get('/api/quizzes')).body.quizzes;
    expect(list.length).toBeGreaterThanOrEqual(1);
    expect(list[0]).toMatchObject({ questionCount: expect.any(Number) });
    expect(list[0].questions).toBeUndefined();
    expect(list[0].params.sourceKind).toBe('time');
  });

  it('ne renvoie jamais les réponses ni les explications avant la tentative', async () => {
    const q = await seedQuiz(aliceId, [recId]);
    const r = (await alice.get(`/api/quizzes/${q.id}`)).body;
    expect(r.quiz.questions).toHaveLength(QUESTIONS.length);
    for (const question of r.quiz.questions) {
      expect(question).not.toHaveProperty('answer');
      expect(question).not.toHaveProperty('explanation');
      expect(question.question).toBeTruthy();
    }
    expect(r.attempts).toEqual([]);
  });

  it.each([
    [{ recordingIds: [] }], [{}], [{ recordingIds: Array.from({ length: 11 }, (_, i) => `r${i}`) }],
    [{ recordingIds: ['x'], count: 0 }], [{ recordingIds: ['x'], count: 31 }], [{ recordingIds: ['x'], count: 2.5 }],
    [{ recordingIds: ['x'], types: [] }], [{ recordingIds: ['x'], types: ['devinette'] }], [{ recordingIds: ['x'], difficulty: 'impossible' }],
  ])('refuse la génération %j', async (body) => {
    expect((await post(alice, '/api/quizzes/generate', body)).status).toBe(400);
  });

  it('un enregistrement inexistant ou plusieurs sources dont une étrangère → 404', async () => {
    expect((await post(alice, '/api/quizzes/generate', { recordingIds: ['inconnu'] })).status).toBe(404);
    const other = await makeUser('autre@test.io');
    const foreign = await seedRecording(other.id);
    expect((await post(alice, '/api/quizzes/generate', { recordingIds: [recId, foreign.id] })).status).toBe(404);
  });

  it('une même demande répétée ne crée pas deux traitements', async () => {
    const body = { recordingIds: [recId], count: 3, types: ['open'] };
    const a = await post(alice, '/api/quizzes/generate', body);
    const b = await post(alice, '/api/quizzes/generate', body);
    expect(b.body.job.id).toBe(a.body.job.id);
    await drainQueue();
  });

  it('le titre du quiz et la source en pages pour un document', async () => {
    const doc = await seedRecording(aliceId, { title: 'Manuel PDF', source: 'DOCUMENT' });
    await post(alice, '/api/quizzes/generate', { recordingIds: [doc.id], count: 2, types: ['true_false'] });
    await drainQueue();
    const mine = (await alice.get('/api/quizzes')).body.quizzes.find((q: { title: string }) => q.title.includes('Manuel PDF'));
    expect(mine.params.sourceKind).toBe('page');
  });
});

describe('quiz : correction côté serveur', () => {
  const attempt = (id: string, answers: object, selfGrades: object = {}) => post(alice, `/api/quizzes/${id}/attempts`, { answers, selfGrades });
  let quizId: string;
  beforeAll(async () => { quizId = (await seedQuiz(aliceId, [recId])).id; });

  it('toutes les bonnes réponses → score maximal, sans point faible', async () => {
    const r = await attempt(quizId, { q1: [1], q2: [2, 0], q3: true, q4: 'alpha', q5: 'Mars' }, { q4: true });
    expect(r.status).toBe(201);
    expect(r.body.attempt).toMatchObject({ score: 5, total: 5 });
    expect(r.body.weakTopics).toEqual([]);
    expect(r.body.results.every((x: { correct: boolean }) => x.correct)).toBe(true);
  });

  it('mauvaises réponses : corrigés, explications, références et points faibles triés', async () => {
    const r = await attempt(quizId, { q1: [0], q2: [0], q3: false, q4: 'Beta', q5: 'avril' });
    expect(r.body.attempt.score).toBe(0);
    const q1 = r.body.results.find((x: { id: string }) => x.id === 'q1');
    expect(q1).toMatchObject({ correct: false, expected: [1], explanation: 'Décision de lancer en mars.', sourceRef: 30, given: [0] });
    const topics = r.body.weakTopics.map((t: { topic: string; misses: number }) => [t.topic, t.misses]);
    expect(topics[0]).toEqual(['Planning', 2]); // 2 erreurs sur ce thème : il passe en tête
    expect(topics.map((t: [string, number]) => t[0])).toEqual(expect.arrayContaining(['Actions', 'Budget', 'Projet']));
  });

  it('choix multiple : il faut TOUTES les bonnes options, dans n’importe quel ordre, et rien d’autre', async () => {
    const ok = await attempt(quizId, { q2: [2, 0] });
    expect(ok.body.results[0].correct).toBe(true);
    for (const wrong of [[0], [0, 1, 2], [1], []]) expect((await attempt(quizId, { q2: wrong })).body.results[0].correct, JSON.stringify(wrong)).toBe(false);
  });

  it('texte à trous : insensible à la casse, aux accents et aux espaces autour', async () => {
    for (const given of ['mars', 'MARS', '  Mars  ']) expect((await attempt(quizId, { q5: given })).body.results[0].correct, given).toBe(true);
    expect((await attempt(quizId, { q5: 'mar' })).body.results[0].correct).toBe(false);
  });

  it('question ouverte : l’auto-évaluation décide', async () => {
    expect((await attempt(quizId, { q4: 'je ne sais pas' }, { q4: true })).body.results[0].correct).toBe(true);
    expect((await attempt(quizId, { q4: 'Alpha' }, { q4: false })).body.results[0].correct).toBe(false);
  });

  it('refaire seulement les questions ratées : le total ne compte que celles envoyées', async () => {
    const r = await attempt(quizId, { q1: [1], q3: true });
    expect(r.body.attempt).toMatchObject({ score: 2, total: 2 });
  });

  it('refuse une tentative vide, ou ne portant que sur des questions inconnues', async () => {
    expect((await attempt(quizId, {})).status).toBe(409);
    expect((await attempt(quizId, { zzz: [1] })).status).toBe(409);
    expect((await post(alice, `/api/quizzes/${quizId}/attempts`, { answers: 'oui' })).status).toBe(400);
    expect((await post(alice, `/api/quizzes/${quizId}/attempts`, { answers: { q1: [1] }, selfGrades: { q4: 'oui' } })).status).toBe(400);
  });

  it('l’historique des tentatives apparaît dans le quiz, la dernière en premier ; alimente le tableau de bord', async () => {
    const q = (await alice.get(`/api/quizzes/${quizId}`)).body;
    expect(q.attempts.length).toBeGreaterThanOrEqual(6);
    const times = q.attempts.map((a: { createdAt: string }) => +new Date(a.createdAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    const d = (await alice.get('/api/dashboard')).body;
    expect(d.learning.attempts).toBeGreaterThanOrEqual(6);
    expect(d.learning.accuracy).toBeGreaterThan(0);
    expect(d.learning.accuracy).toBeLessThanOrEqual(1);
  });

  it('supprimer le quiz supprime ses tentatives', async () => {
    const q = await seedQuiz(aliceId, [recId], 'À supprimer');
    await attempt(q.id, { q3: true });
    expect(await prisma.quizAttempt.count({ where: { quizId: q.id } })).toBe(1);
    expect((await alice.delete(`/api/quizzes/${q.id}`).set(H)).status).toBe(204);
    expect(await prisma.quizAttempt.count({ where: { quizId: q.id } })).toBe(0);
    expect((await alice.get(`/api/quizzes/${q.id}`)).status).toBe(404);
  });
});

describe('flashcards et répétition espacée (Leitner)', () => {
  const review = (id: string, known: boolean) => post(alice, `/api/flashcards/${id}/review`, { known });
  const DAY = 864e5;

  it('génère des cartes via un job ; refuse si la transcription n’est pas terminée ou le nombre est invalide', async () => {
    const g = await post(alice, `/api/recordings/${recId}/flashcards/generate`, { count: 5 });
    expect(g.status).toBe(202);
    await drainQueue();
    expect((await alice.get(`/api/flashcards?recordingId=${recId}`)).body.cards.length).toBeGreaterThanOrEqual(1);
    const pending = await seedRecording(aliceId, { status: 'PROCESSING' });
    expect((await post(alice, `/api/recordings/${pending.id}/flashcards/generate`, {})).status).toBe(409);
    for (const count of [0, 41, 1.5]) expect((await post(alice, `/api/recordings/${recId}/flashcards/generate`, { count })).status).toBe(400);
  });

  it('« je sais » fait monter de boîte et espace la prochaine révision (1, 3, 7, 14, 30 jours)', async () => {
    const card = await seedCard(aliceId, recId, { front: 'Boîtes ?' });
    const expectedDays = [1, 3, 7, 14, 30];
    for (const [i, days] of expectedDays.entries()) {
      const before = Date.now();
      const r = (await review(card.id, true)).body.card;
      expect(r.box, `étape ${i + 1}`).toBe(i + 1);
      expect(r.reviews).toBe(i + 1);
      expect(+new Date(r.nextReviewAt) - before).toBeGreaterThan(days * DAY - 5000);
      expect(+new Date(r.nextReviewAt) - before).toBeLessThan(days * DAY + 5000);
    }
    expect((await review(card.id, true)).body.card.box).toBe(5); // plafonné à la dernière boîte
  });

  it('« je ne sais pas » ramène en boîte 0, à revoir tout de suite', async () => {
    const card = await seedCard(aliceId, recId, { box: 4, front: 'Oubliée' });
    const before = Date.now();
    const r = (await review(card.id, false)).body.card;
    expect(r.box).toBe(0);
    expect(+new Date(r.nextReviewAt) - before).toBeLessThan(5000);
  });

  it('le filtre « à revoir » ne renvoie que les cartes échues, les plus anciennes d’abord', async () => {
    await prisma.flashcard.deleteMany({ where: { userId: aliceId } });
    const late = await seedCard(aliceId, recId, { front: 'En retard', nextReviewAt: new Date(Date.now() - 2 * DAY) });
    await seedCard(aliceId, recId, { front: 'Dans le futur', nextReviewAt: new Date(Date.now() + 5 * DAY) });
    const lessLate = await seedCard(aliceId, recId, { front: 'Un peu en retard', nextReviewAt: new Date(Date.now() - 1000) });
    const due = (await alice.get('/api/flashcards?due=true')).body.cards;
    expect(due.map((c: { id: string }) => c.id)).toEqual([late.id, lessLate.id]);
    expect((await alice.get('/api/flashcards')).body.cards).toHaveLength(3);
    expect((await alice.get('/api/dashboard')).body.learning.flashcardsDue).toBe(2);
  });

  it('valide le corps de la révision, supprime une carte', async () => {
    const card = await seedCard(aliceId, recId, { front: 'À effacer' });
    for (const body of [{}, { known: 'oui' }, { known: 1 }]) expect((await post(alice, `/api/flashcards/${card.id}/review`, body)).status).toBe(400);
    expect((await alice.delete(`/api/flashcards/${card.id}`).set(H)).status).toBe(204);
    expect((await alice.delete(`/api/flashcards/${card.id}`).set(H)).status).toBe(404);
    expect((await review('inconnue', true)).status).toBe(404);
  });
});

describe('chat avec les sources', () => {
  it('crée une conversation titrée d’après la question (60 caractères max) et diffuse meta → delta → done', async () => {
    const long = 'Peux-tu me détailler précisément toutes les décisions budgétaires prises pendant cette longue réunion ?';
    const res = await sse(post(alice, '/api/chat/send', { recordingIds: [recId], message: long }));
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    expect(res.headers['cache-control']).toContain('no-transform');
    const ev = events(res.body);
    expect(ev.map((e) => e.event)).toEqual(['meta', 'delta', 'delta', 'done']);
    expect(ev[0]!.data.mode).toBe('full');
    expect((ev[0]!.data.sources as unknown[]).length).toBe(4);
    const conv = (await alice.get('/api/chat/conversations')).body.conversations.find((c: { title: string }) => c.title.startsWith('Peux-tu'));
    expect(conv.title).toBe(long.slice(0, 60));
    expect(conv.recordingIds).toEqual([recId]);
    expect(conv.initialRecordingIds).toEqual([recId]);
  });

  it('renomme une discussion sans modifier ses messages ni ses sources', async () => {
    const c = await seedConversation(aliceId, [recId], 'Ancien titre');
    const count = await prisma.chatMessage.count({ where: { conversationId: c.id } });
    const r = await alice.patch(`/api/chat/conversations/${c.id}`).set(H).send({ title: '  Mon cours de droit  ' });
    expect(r.status).toBe(200);
    expect(r.body.conversation).toMatchObject({ title: 'Mon cours de droit', recordingIds: [recId] });
    expect(await prisma.chatMessage.count({ where: { conversationId: c.id } })).toBe(count);
  });

  it('ajoute et retire des sources supplémentaires mais garde toutes les sources initiales', async () => {
    const second = await seedRecording(aliceId, { title: 'Deuxième partie' });
    const extra = await seedRecording(aliceId, { title: 'Annexe' });
    const c = await prisma.chatConversation.create({ data: { userId: aliceId, title: 'Cours', recordingIds: [recId, second.id], initialRecordingIds: [recId, second.id] } });
    const patch = (recordingIds: string[]) => alice.patch(`/api/chat/conversations/${c.id}`).set(H).send({ recordingIds });
    const added = await patch([recId, second.id, extra.id, extra.id]);
    expect(added.status).toBe(200);
    expect(added.body.conversation.recordingIds).toEqual([recId, second.id, extra.id]);
    expect(added.body.conversation.initialRecordingIds).toEqual([recId, second.id]);
    expect((await patch([recId, extra.id])).status).toBe(400);
    const removed = await patch([recId, second.id]);
    expect(removed.status).toBe(200);
    expect(removed.body.conversation.recordingIds).toEqual([recId, second.id]);
    expect(removed.body.conversation.initialRecordingIds).toEqual([recId, second.id]);
  });

  it('protège aussi les sources initiales des anciennes discussions et refuse les sources étrangères ou non terminées', async () => {
    const c = await seedConversation(aliceId, [recId], 'Ancienne discussion');
    const second = await seedRecording(aliceId);
    const other = await makeUser('foreign-chat@test.io');
    const foreign = await seedRecording(other.id);
    const pending = await seedRecording(aliceId, { status: 'PROCESSING' });
    const patch = (body: object) => alice.patch(`/api/chat/conversations/${c.id}`).set(H).send(body);
    expect((await patch({ recordingIds: [second.id] })).status).toBe(400);
    expect((await patch({ recordingIds: [recId, foreign.id] })).status).toBe(404);
    expect((await patch({ recordingIds: [recId, pending.id] })).status).toBe(404);
    expect((await patch({ recordingIds: [recId, second.id], initialRecordingIds: [] })).status).toBe(400);
    expect((await patch({ recordingIds: [recId, second.id] })).body.conversation.initialRecordingIds).toEqual([recId]);
    const foreignConv = await seedConversation(other.id, [foreign.id], 'Privé');
    expect((await alice.patch(`/api/chat/conversations/${foreignConv.id}`).set(H).send({ title: 'Volé' })).status).toBe(404);
  });

  it.each([{}, { title: '   ' }, { title: 'x'.repeat(121) }, { recordingIds: [] }, { recordingIds: Array.from({ length: 51 }, (_, i) => `id${i}`) }])('valide la modification d’une discussion : %j', async (body) => {
    const c = await seedConversation(aliceId, [recId], 'Validation');
    expect((await alice.patch(`/api/chat/conversations/${c.id}`).set(H).send(body)).status).toBe(400);
  });

  it('poursuit une conversation existante et conserve l’historique dans l’ordre', async () => {
    const first = events((await sse(post(alice, '/api/chat/send', { recordingIds: [recId], message: 'Première question ?' }))).body);
    const id = first[0]!.data.conversationId as string;
    await sse(post(alice, '/api/chat/send', { conversationId: id, message: 'Deuxième question ?' }));
    const msgs = (await alice.get(`/api/chat/conversations/${id}`)).body.messages;
    expect(msgs.map((m: { role: string; content: string }) => `${m.role}:${m.content.slice(0, 10)}`)).toEqual(['user:Première q', 'assistant:Le budget ', 'user:Deuxième q', 'assistant:Le budget ']);
    // la 2e requête envoyée à l'IA contient l'historique
    const last = fetchLog.filter((f) => f.url.includes('chat/completions')).pop()!.body as { messages: { role: string; content: string }[] };
    expect(last.messages.some((m) => m.role === 'user' && m.content.includes('Première question'))).toBe(true);
  });

  it('ne conserve que les sources réellement citées', async () => {
    const ev = events((await sse(post(alice, '/api/chat/send', { recordingIds: [recId], message: 'Citations ?' }))).body);
    const done = ev.find((e) => e.event === 'done')!;
    expect((done.data.sources as { ref: string }[]).map((s) => s.ref)).toEqual(['S1']); // la réponse simulée ne cite que [S1]
  });

  it.each([[{ message: '', recordingIds: ['x'] }], [{ message: 'x'.repeat(4001), recordingIds: ['x'] }], [{ recordingIds: ['x'] }], [{ message: 'ok', recordingIds: [] }]])('refuse %j', async (body) => {
    expect((await post(alice, '/api/chat/send', body)).status).toBeGreaterThanOrEqual(400);
    expect((await post(alice, '/api/chat/send', body)).status).toBeLessThan(500);
  });

  it('sans source ni conversation → 404 ; avec une source inconnue → 404', async () => {
    expect((await post(alice, '/api/chat/send', { message: 'bonjour' })).status).toBe(404);
    expect((await post(alice, '/api/chat/send', { message: 'bonjour', recordingIds: ['inconnu'] })).status).toBe(404);
  });

  it('régénérer remplace la dernière réponse sans dupliquer la question', async () => {
    const conv = await seedConversation(aliceId, [recId], 'À régénérer');
    const before = await prisma.chatMessage.count({ where: { conversationId: conv.id } });
    const res = await sse(post(alice, `/api/chat/conversations/${conv.id}/regenerate`, {}));
    expect(events(res.body).map((e) => e.event)).toContain('done');
    const msgs = await prisma.chatMessage.findMany({ where: { conversationId: conv.id }, orderBy: { createdAt: 'asc' } });
    expect(msgs.length).toBe(before);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(msgs[1]!.content).toContain('Le budget a été validé'); // nouvelle réponse
  });

  it('régénérer une conversation vide → 404 ; erreur de l’IA → événement error, conversation conservée', async () => {
    const empty = await prisma.chatConversation.create({ data: { userId: aliceId, title: 'Vide', recordingIds: [recId] } });
    expect((await post(alice, `/api/chat/conversations/${empty.id}/regenerate`, {})).status).toBe(404);
    failChat = true;
    let res;
    try {
      res = await sse(post(alice, '/api/chat/send', { recordingIds: [recId], message: 'Cela va échouer' }));
    } finally {
      failChat = false; // toujours réinitialisé, même si l'assertion échoue : sinon tous les tests suivants échouent en cascade
    }
    const ev = events(res.body);
    expect(ev.map((e) => e.event)).toContain('error');
    expect(typeof ev.find((e) => e.event === 'error')!.data.message).toBe('string');
    const conv = (await alice.get('/api/chat/conversations')).body.conversations.find((c: { title: string }) => c.title === 'Cela va échouer');
    expect(conv).toBeTruthy();
  });

  it('liste filtrée par enregistrement, plus récente d’abord ; suppression en cascade', async () => {
    const other = await seedRecording(aliceId, { title: 'Autre source' });
    const c = await seedConversation(aliceId, [other.id], 'Sur autre source');
    const filtered = (await alice.get(`/api/chat/conversations?recordingId=${other.id}`)).body.conversations;
    expect(filtered.map((x: { id: string }) => x.id)).toEqual([c.id]);
    const all = (await alice.get('/api/chat/conversations')).body.conversations;
    const times = all.map((x: { updatedAt: string }) => +new Date(x.updatedAt));
    expect(times).toEqual([...times].sort((a: number, b: number) => b - a));
    expect((await alice.delete(`/api/chat/conversations/${c.id}`).set(H)).status).toBe(204);
    expect(await prisma.chatMessage.count({ where: { conversationId: c.id } })).toBe(0);
    expect((await alice.get(`/api/chat/conversations/${c.id}`)).status).toBe(404);
  });

  it('propose des questions de départ', async () => {
    const s = (await alice.get('/api/chat/suggestions')).body.suggestions as string[];
    expect(s.length).toBeGreaterThanOrEqual(4);
    expect(s.every((x) => x.endsWith('?') || x.endsWith('.'))).toBe(true);
  });

  it('le quota quotidien de requêtes IA bloque le chat (429)', async () => {
    const u = await makeUser('limite@test.io', 'USER', { limits: { dailyLlmRequests: 0 } });
    const a = await login('limite@test.io');
    const rec = await seedRecording(u.id);
    expect((await post(a, '/api/chat/send', { recordingIds: [rec.id], message: 'salut' })).status).toBe(429);
    expect((await post(a, `/api/recordings/${rec.id}/flashcards/generate`, {})).status).toBe(429);
    expect((await post(a, '/api/quizzes/generate', { recordingIds: [rec.id] })).status).toBe(429);
    expect((await post(a, `/api/recordings/${rec.id}/documents/generate`, { type: 'SUMMARY' })).status).toBe(429);
  });
});

describe('documents : versions, édition et suppression', () => {
  let docRec: string;
  beforeAll(async () => { docRec = (await seedRecording(aliceId, { title: 'Pour documents' })).id; });

  it('liste les documents d’un enregistrement sans exposer le texte de recherche', async () => {
    await seedDocument(aliceId, docRec, 'SUMMARY');
    const r = (await alice.get(`/api/recordings/${docRec}/documents`)).body.documents;
    expect(r).toHaveLength(1);
    expect(r[0]).not.toHaveProperty('searchText');
    expect(r[0]).toMatchObject({ type: 'SUMMARY', version: 1, userEdited: false });
  });

  it('modifier crée une version, marque « édité » et ignore un contenu identique', async () => {
    const doc = (await alice.get(`/api/recordings/${docRec}/documents`)).body.documents[0];
    const same = await alice.put(`/api/documents/${doc.id}`).set(H).send({ contentMd: doc.contentMd });
    expect(same.status).toBe(200);
    expect(same.body.document.version).toBe(1);
    const upd = await alice.put(`/api/documents/${doc.id}`).set(H).send({ contentMd: '# Compte rendu édité\n\n## Résumé\nTexte corrigé à la main.', title: 'Titre perso' });
    expect(upd.body.document).toMatchObject({ version: 2, userEdited: true, title: 'Titre perso' });
    const versions = (await alice.get(`/api/documents/${doc.id}/versions`)).body;
    expect(versions.current).toBe(2);
    expect(versions.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(versions.versions[0].source).toBe('MANUAL');
  });

  it('restaure une ancienne version (nouvelle version « restaurée »)', async () => {
    const doc = (await alice.get(`/api/recordings/${docRec}/documents`)).body.documents[0];
    const r = await post(alice, `/api/documents/${doc.id}/versions/1/restore`, {});
    expect(r.body.document.version).toBe(3);
    expect(r.body.document.contentMd).toContain('Le budget est validé');
    const v = (await alice.get(`/api/documents/${doc.id}/versions`)).body.versions;
    expect(v[0].source).toBe('RESTORED');
    expect((await post(alice, `/api/documents/${doc.id}/versions/99/restore`, {})).status).toBe(404);
  });

  it('valide les corps : contenu absent, trop long, titre vide, section sans titre', async () => {
    const doc = (await alice.get(`/api/recordings/${docRec}/documents`)).body.documents[0];
    for (const body of [{}, { contentMd: 'x'.repeat(400_001) }, { contentMd: 'ok', title: '' }]) expect((await alice.put(`/api/documents/${doc.id}`).set(H).send(body)).status).toBe(400);
    expect((await post(alice, `/api/documents/${doc.id}/regenerate-section`, {})).status).toBe(400);
  });

  it('génération : un seul document par type, régénération protégée tant qu’on n’a pas confirmé', async () => {
    const rec = (await seedRecording(aliceId, { title: 'Génération' })).id;
    expect((await post(alice, `/api/recordings/${rec}/documents/generate`, { type: 'SUMMARY' })).status).toBe(202);
    await drainQueue();
    expect((await alice.get(`/api/recordings/${rec}/documents`)).body.documents).toHaveLength(1);
    const doc = (await alice.get(`/api/recordings/${rec}/documents`)).body.documents[0];
    await alice.put(`/api/documents/${doc.id}`).set(H).send({ contentMd: '# Édité à la main\n\nContenu précieux.' });
    const refused = await post(alice, `/api/recordings/${rec}/documents/generate`, { type: 'SUMMARY' });
    expect(refused.status).toBe(409); // il faut confirmer pour écraser l'édition manuelle
    const forced = await post(alice, `/api/recordings/${rec}/documents/generate`, { type: 'SUMMARY', force: true });
    expect(forced.status).toBe(202);
    await drainQueue();
    const after = (await alice.get(`/api/recordings/${rec}/documents`)).body.documents.find((d: { id: string }) => d.id === doc.id);
    expect(after.version).toBeGreaterThanOrEqual(3);
  });

  it.each([
    [{ type: 'AUTRE' }], [{}], [{ type: 'SUMMARY', kind: 'inconnu' }], [{ type: 'SUMMARY', length: 'énorme' }], [{ type: 'SUMMARY', tone: 'agressif' }],
    [{ type: 'STUDY_SHEET', level: 'expert' }], [{ type: 'SUMMARY', instructions: 'x'.repeat(2001) }],
  ])('refuse la génération %j', async (body) => {
    expect((await post(alice, `/api/recordings/${docRec}/documents/generate`, body)).status).toBe(400);
  });

  it('refuse de générer tant que la transcription n’est pas terminée', async () => {
    const pending = await seedRecording(aliceId, { status: 'PROCESSING' });
    expect((await post(alice, `/api/recordings/${pending.id}/documents/generate`, { type: 'SUMMARY' })).status).toBe(409);
  });

  it('supprime un document et ses versions', async () => {
    const rec = (await seedRecording(aliceId)).id;
    const doc = await seedDocument(aliceId, rec, 'STUDY_SHEET');
    expect((await alice.delete(`/api/documents/${doc.id}`).set(H)).status).toBe(204);
    expect(await prisma.documentVersion.count({ where: { documentId: doc.id } })).toBe(0);
    expect((await alice.get(`/api/documents/${doc.id}`)).status).toBe(404);
  });
});
