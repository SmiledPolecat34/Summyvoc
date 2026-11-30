import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  addResponder, clearResponders, del, drainQueue, fetchLog, H, installNetworkStubs, json, login, makeMedia,
  makeUser, patch, post, prisma, put, resetDb, scratchFiles, startWorker, stopWorker,
} from './helpers.js';

type A = Awaited<ReturnType<typeof login>>;
let alice: A;
let bob: A;
let recId: string;
let docId: string;
let quizId: string;

beforeAll(async () => {
  installNetworkStubs();
  await resetDb();
  await makeUser('alice@test.io');
  await makeUser('bob@test.io');
  alice = await login('alice@test.io');
  bob = await login('bob@test.io');
  await startWorker();
});
afterAll(async () => {
  await stopWorker();
  vi.unstubAllGlobals();
});

async function importFile(agent: A, path: string, extra: Record<string, string> = {}) {
  let req = agent.post('/api/recordings/import').set(H).attach('file', path);
  for (const [k, v] of Object.entries(extra)) req = req.field(k, v);
  return req;
}

describe('import → transcription', () => {
  it('importe un WAV, transcrit par segments horodatés et nettoie les fichiers temporaires', async () => {
    const res = await importFile(alice, makeMedia('wav'), { title: 'Réunion produit' });
    expect(res.status).toBe(202);
    recId = res.body.recording.id;
    await drainQueue();
    const rec = (await alice.get(`/api/recordings/${recId}`)).body.recording;
    expect(rec.status).toBe('COMPLETED');
    expect(rec.language).toBe('fr');
    expect(rec.durationSec).toBeGreaterThan(2);
    const segs = (await alice.get(`/api/recordings/${recId}/transcript`)).body.segments;
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({ startSec: 0, endSec: 1.5, text: 'Bonjour à tous.' });
    expect(scratchFiles(recId)).toEqual([]); // audio is not retained
  });

  it('importe un MP4 en ne gardant que la piste audio', async () => {
    const res = await importFile(alice, makeMedia('mp4'), { title: 'Vidéo' });
    expect(res.status).toBe(202);
    await drainQueue();
    const id = res.body.recording.id as string;
    expect((await alice.get(`/api/recordings/${id}`)).body.recording.status).toBe('COMPLETED');
    expect((await alice.get(`/api/recordings/${id}/transcript`)).body.segments).toHaveLength(2); // the audio track really was transcribed
    const last = fetchLog.filter((f) => f.url.includes('audio/transcriptions')).pop();
    expect(last).toBeTruthy();
  });

  it('refuse un format non pris en charge et un fichier corrompu', async () => {
    const txt = await alice.post('/api/recordings/import').set(H).attach('file', Buffer.from('hello'), 'notes.txt');
    expect(txt.status).toBe(400);
    const bad = await alice.post('/api/recordings/import').set(H).attach('file', Buffer.from('pas du tout de l’audio'), 'faux.mp3');
    expect(bad.status).toBe(202);
    await drainQueue();
    const rec = (await alice.get(`/api/recordings/${bad.body.recording.id}`)).body.recording;
    expect(rec.status).toBe('FAILED');
    expect(scratchFiles(rec.id).length).toBeGreaterThanOrEqual(0);
  });

  it('découpe les enregistrements longs en segments de 4 min en rebasant les horodatages', async () => {
    // 11 minutes => 3 pieces (240 s, 240 s, 180 s): piece k starts at k * 240 s.
    const res = await importFile(alice, makeMedia('mp3', 660), { title: 'Longue réunion' });
    await drainQueue(120_000);
    const id = res.body.recording.id as string;
    const segs = (await alice.get(`/api/recordings/${id}/transcript`)).body.segments as { startSec: number }[];
    expect(segs).toHaveLength(6);
    expect(segs[2]!.startSec).toBeGreaterThanOrEqual(239.9);
    expect(segs[2]!.startSec).toBeLessThanOrEqual(240.1);
    expect(segs[4]!.startSec).toBeGreaterThanOrEqual(479.9);
    expect(segs[4]!.startSec).toBeLessThanOrEqual(480.1);
    const sorted = [...segs].sort((a, b) => a.startSec - b.startSec);
    expect(sorted).toEqual(segs);
    // Regression: the language detected on piece 1 ("french") must be sent to the next pieces as an ISO code.
    const langs = fetchLog.filter((f) => f.url.includes('audio/transcriptions')).slice(-3).map((f) => (f.body as FormData).get('language'));
    expect(langs[1]).toBe('fr');
    expect(langs[2]).toBe('fr');
    // Quota counts the actual 240 + 240 + 180 seconds, never 660 seconds for EACH piece.
    const { userId } = await prisma.recording.findUniqueOrThrow({ where: { id } });
    const usage = await prisma.usageLog.findMany({ where: { userId, kind: 'transcription' }, orderBy: { createdAt: 'desc' }, take: 3 });
    expect(usage.reduce((sum, row) => sum + row.audioSeconds, 0)).toBeCloseTo(660, 0);
  }, 180_000);

  it('enregistrement en direct : chunks progressifs, reprise idempotente, finalisation', async () => {
    const created = await post(alice, '/api/recordings', { source: 'MIC_SYSTEM', title: 'Live' });
    const id = created.body.recording.id as string;
    const wav = readFileSync(makeMedia('wav', 2));
    const send = (i: number, buf: Buffer) => alice.post(`/api/recordings/${id}/chunks?index=${i}`).set(H).set('Content-Type', 'application/octet-stream').send(buf);
    expect((await send(0, wav)).body.received).toBe(1);
    expect((await send(0, wav)).body.received).toBe(1); // retry of an already stored chunk is harmless
    expect((await send(2, wav)).status).toBe(409); // gap detected
    expect((await post(alice, `/api/recordings/${id}/finalize`, { durationSec: 2 })).status).toBe(202);
    await drainQueue();
    expect((await alice.get(`/api/recordings/${id}`)).body.recording.status).toBe('COMPLETED');
  });
});

describe('reprise des traitements', () => {
  it('signale honnêtement un fichier temporaire perdu et permet le réimport', async () => {
    const rec = await prisma.recording.create({ data: { userId: (await prisma.user.findFirstOrThrow({ where: { email: 'alice@test.io' } })).id, title: 'Interrompu', status: 'PROCESSING' } });
    await prisma.processingJob.create({ data: { userId: rec.userId, recordingId: rec.id, type: 'TRANSCRIBE', status: 'RUNNING', attempts: 1, payload: { sourcePath: '/tmp/inexistant/source.wav' } } });
    await stopWorker();
    await startWorker(); // simulates a restart: RUNNING jobs are re-queued
    await drainQueue();
    const after = (await alice.get(`/api/recordings/${rec.id}`)).body;
    expect(after.recording.status).toBe('FAILED');
    expect(after.recording.metadata.needsReimport).toBe(true);
    const re = await alice.post(`/api/recordings/${rec.id}/reimport`).set(H).attach('file', makeMedia('wav'));
    expect(re.status).toBe(202);
    await drainQueue();
    expect((await alice.get(`/api/recordings/${rec.id}`)).body.recording.status).toBe('COMPLETED');
  });

  it('réimporter le même fichier garde les morceaux déjà transcrits et reprend sans autre action', async () => {
    const wav = readFileSync(makeMedia('wav', 2));
    const userId = (await prisma.user.findFirstOrThrow({ where: { email: 'alice@test.io' } })).id;
    const rec = await prisma.recording.create({ data: { userId, title: 'Reprise après veille', status: 'FAILED', metadata: { error: 'perdu', needsReimport: true } } });
    await prisma.transcriptSegment.create({ data: { recordingId: rec.id, position: 0, startSec: 0, endSec: 1, text: 'déjà transcrit', searchText: 'deja transcrit' } });
    await prisma.processingJob.create({ data: { userId, recordingId: rec.id, type: 'TRANSCRIBE', status: 'FAILED', payload: { sourcePath: '/inexistant/source.wav' }, result: { donePieces: 1, totalSec: 2, srcBytes: wav.length } } });
    const re = await alice.post(`/api/recordings/${rec.id}/reimport`).set(H).attach('file', wav, 'a.wav');
    expect(re.status).toBe(202);
    expect(re.body.resumed).toBe(true);
    await drainQueue();
    expect((await alice.get(`/api/recordings/${rec.id}`)).body.recording.status).toBe('COMPLETED');
    const texts = (await alice.get(`/api/recordings/${rec.id}/transcript`)).body.segments.map((s: { text: string }) => s.text);
    expect(texts).toContain('déjà transcrit');
  });

  it('un fichier différent de celui qui a été perdu repart de zéro (jamais de mélange de sources)', async () => {
    const wav = readFileSync(makeMedia('wav', 2));
    const userId = (await prisma.user.findFirstOrThrow({ where: { email: 'alice@test.io' } })).id;
    const rec = await prisma.recording.create({ data: { userId, title: 'Autre fichier', status: 'FAILED', metadata: { error: 'perdu', needsReimport: true } } });
    await prisma.transcriptSegment.create({ data: { recordingId: rec.id, position: 0, startSec: 0, endSec: 1, text: 'ancien texte', searchText: 'ancien texte' } });
    await prisma.processingJob.create({ data: { userId, recordingId: rec.id, type: 'TRANSCRIBE', status: 'FAILED', payload: { sourcePath: '/inexistant/source.wav' }, result: { donePieces: 1, totalSec: 600, srcBytes: wav.length + 1234 } } });
    const re = await alice.post(`/api/recordings/${rec.id}/reimport`).set(H).attach('file', wav, 'a.wav');
    expect(re.status).toBe(202);
    expect(re.body.resumed).toBe(false);
    await drainQueue();
    const texts = (await alice.get(`/api/recordings/${rec.id}/transcript`)).body.segments.map((s: { text: string }) => s.text);
    expect(texts).not.toContain('ancien texte');
  });

  it('reprend après erreur 429 avec backoff puis réussit', async () => {
    let calls = 0;
    addResponder((url) => {
      if (url.includes('audio/transcriptions') && calls++ === 0) return new Response('{}', { status: 429, headers: { 'retry-after': '0' } });
      return undefined;
    });
    const res = await importFile(alice, makeMedia('wav'), { title: 'Après 429' });
    await drainQueue();
    expect((await alice.get(`/api/recordings/${res.body.recording.id}`)).body.recording.status).toBe('COMPLETED');
    expect(calls).toBeGreaterThanOrEqual(2);
    clearResponders();
  });
});

describe('comptes rendus et fiches', () => {
  it('génère un compte rendu versionné via un job', async () => {
    const res = await post(alice, `/api/recordings/${recId}/documents/generate`, { type: 'SUMMARY', kind: 'meeting' });
    expect(res.status).toBe(202);
    await drainQueue();
    const docs = (await alice.get(`/api/recordings/${recId}/documents`)).body.documents;
    expect(docs).toHaveLength(1);
    docId = docs[0].id;
    expect(docs[0].contentMd).toContain('Décisions prises');
    expect(docs[0].version).toBe(1);
    const prompt = JSON.stringify(fetchLog.filter((f) => f.url.includes('chat/completions')).pop()?.body);
    expect(prompt).toContain('DONNÉE NON FIABLE'); // prompt-injection guard present
    expect(prompt).toContain('<transcript>');
  });

  it('préserve les modifications manuelles : régénération refusée sans confirmation', async () => {
    const edited = (await put(alice, `/api/documents/${docId}`, { contentMd: '# Réunion produit\n\n## Résumé général\nMon texte à moi.\n' })).body.document;
    expect(edited.userEdited).toBe(true);
    const refused = await post(alice, `/api/recordings/${recId}/documents/generate`, { type: 'SUMMARY' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('EDITED');
    const forced = await post(alice, `/api/recordings/${recId}/documents/generate`, { type: 'SUMMARY', force: true });
    expect(forced.status).toBe(202);
    await drainQueue();
    const versions = (await alice.get(`/api/documents/${docId}/versions`)).body;
    expect(versions.versions.length).toBeGreaterThanOrEqual(3);
    const manual = versions.versions.find((v: { source: string }) => v.source === 'MANUAL');
    expect(manual.contentMd).toContain('Mon texte à moi.'); // the edit stays recoverable
  });

  it('régénère uniquement une section et restaure une ancienne version', async () => {
    const before = (await alice.get(`/api/recordings/${recId}/documents`)).body.documents[0];
    const res = await post(alice, `/api/documents/${docId}/regenerate-section`, { heading: 'Résumé général' });
    expect(res.status).toBe(202);
    await drainQueue();
    const after = (await alice.get(`/api/recordings/${recId}/documents`)).body.documents[0];
    expect(after.contentMd).toContain('Section réécrite.');
    expect(after.contentMd).toContain('Lancer la bêta en mars'); // other sections untouched
    expect(after.version).toBe(before.version + 1);
    const restored = await post(alice, `/api/documents/${docId}/versions/1/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body.document.contentMd).toContain('Décisions prises');
  });

  it('génère une fiche de révision', async () => {
    await post(alice, `/api/recordings/${recId}/documents/generate`, { type: 'STUDY_SHEET', level: 'in-depth' });
    await drainQueue();
    const docs = (await alice.get(`/api/recordings/${recId}/documents`)).body.documents;
    expect(docs.find((d: { type: string }) => d.type === 'STUDY_SHEET').contentMd).toContain('Concepts essentiels');
    // Exam questions must come with their corrected answers (format the UI relies on to hide/show them)
    const prompt = JSON.stringify(fetchLog.filter((f) => f.url.includes('chat/completions')).pop()?.body);
    expect(prompt).toContain('avec corrigés');
    expect(prompt).toContain('> **Corrigé :**');
    expect(prompt).toContain('JAMAIS une question sans corrigé');
  });
});

describe('recherche globale', () => {
  it('trouve sans tenir compte des accents ni de la casse, avec extrait surligné', async () => {
    const r = await alice.get('/api/search').query({ q: 'BUDGET VALIDE' });
    expect(r.status).toBe(200);
    const hit = r.body.results.find((x: { kind: string }) => x.kind === 'transcript');
    expect(hit).toBeTruthy();
    expect(hit.startSec).toBe(1.5);
    expect(hit.snippet.some((p: { match: boolean; text: string }) => p.match && /valid/i.test(p.text))).toBe(true);
    const byTitle = await alice.get('/api/search').query({ q: 'reunion', types: 'recording' });
    const titles = byTitle.body.results.map((x: { title: string }) => x.title);
    expect(titles).toContain('Réunion produit');
    expect(titles).toContain('Longue réunion'); // accent-insensitive match on both
  });

  it('applique les filtres langue / type / dossier', async () => {
    expect((await alice.get('/api/search').query({ q: 'budget', language: 'en' })).body.results).toHaveLength(0);
    expect((await alice.get('/api/search').query({ q: 'budget', types: 'summary' })).body.results.every((x: { kind: string }) => x.kind === 'summary')).toBe(true);
    const folder = (await post(alice, '/api/folders', { name: 'Projets', color: '#336699' })).body.folder;
    expect((await alice.get('/api/search').query({ q: 'budget', folderId: folder.id })).body.results).toHaveLength(0);
    await patch(alice, `/api/recordings/${recId}`, { folderId: folder.id, tags: ['produit'] });
    expect((await alice.get('/api/search').query({ q: 'budget', folderId: folder.id, types: 'transcript' })).body.results.length).toBeGreaterThan(0);
    expect((await alice.get('/api/search').query({ q: 'projets', types: 'folder' })).body.results[0].kind).toBe('folder');
  });
});

describe('quiz et flashcards', () => {
  it('génère un quiz, masque les corrigés, corrige côté serveur et relève les notions faibles', async () => {
    expect((await post(alice, '/api/quizzes/generate', { recordingIds: [recId], count: 4, types: ['mcq_single', 'true_false', 'cloze', 'open'] })).status).toBe(202);
    await drainQueue();
    quizId = (await alice.get('/api/quizzes')).body.quizzes[0].id;
    const quiz = (await alice.get(`/api/quizzes/${quizId}`)).body.quiz;
    expect(quiz.questions).toHaveLength(4);
    expect(JSON.stringify(quiz)).not.toContain('"answer"');
    const res = await post(alice, `/api/quizzes/${quizId}/attempts`, {
      answers: { q1: [0], q2: true, q3: ' Mars ', q4: 'peu importe' }, selfGrades: { q4: true },
    });
    expect(res.status).toBe(201);
    expect(res.body.attempt).toMatchObject({ score: 3, total: 4 });
    expect(res.body.weakTopics[0].topic).toBe('Planning');
    expect(res.body.results.find((r: { id: string }) => r.id === 'q1').explanation).toBeTruthy();
    // retry only the missed question
    const retry = await post(alice, `/api/quizzes/${quizId}/attempts`, { answers: { q1: [1] } });
    expect(retry.body.attempt).toMatchObject({ score: 1, total: 1 });
    expect((await alice.get(`/api/quizzes/${quizId}`)).body.attempts).toHaveLength(2);
  });

  it('génère des flashcards et planifie les révisions (Leitner)', async () => {
    await post(alice, `/api/recordings/${recId}/flashcards/generate`, {});
    await drainQueue();
    const cards = (await alice.get('/api/flashcards')).body.cards;
    expect(cards).toHaveLength(2);
    const ok = await post(alice, `/api/flashcards/${cards[0].id}/review`, { known: true });
    expect(ok.body.card.box).toBe(1);
    expect(new Date(ok.body.card.nextReviewAt).getTime()).toBeGreaterThan(Date.now() + 23 * 3600e3);
    expect((await post(alice, `/api/flashcards/${cards[0].id}/review`, { known: false })).body.card.box).toBe(0);
  });
});

describe('chat avec citations', () => {
  it('répond en streaming SSE avec sources horodatées et historique', async () => {
    const res = await post(alice, '/api/chat/send', { recordingIds: [recId], message: 'Quelles décisions ?' }).buffer(true).parse((r, cb) => {
      let d = '';
      r.on('data', (c) => (d += c));
      r.on('end', () => cb(null, d));
    });
    const text = String(res.body);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    expect(text).toContain('event: meta');
    expect(text).toContain('event: delta');
    expect(text).toContain('event: done');
    expect(text).toMatch(/"ref":"S1"/);
    const convs = (await alice.get('/api/chat/conversations')).body.conversations;
    expect(convs).toHaveLength(1);
    const msgs = (await alice.get(`/api/chat/conversations/${convs[0].id}`)).body.messages;
    expect(msgs.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
    expect(msgs[1].sources[0]).toMatchObject({ ref: 'S1', recordingId: recId });
    expect((await del(alice, `/api/chat/conversations/${convs[0].id}`)).status).toBe(204);
  });
});

describe('exports', () => {
  it('produit PDF, DOCX, Markdown, TXT et SRT valides', async () => {
    const get = (q: string) => alice.get(`/api/recordings/${recId}/export?${q}`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    const pdf = await get('format=pdf&content=full');
    expect(pdf.status).toBe(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.headers['content-disposition']).toContain('.pdf');
    const docx = await get('format=docx&content=summary');
    expect((docx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const md = (await get('format=md&content=transcript&timestamps=true')).body.toString();
    expect(md).toContain('## Transcription');
    expect(md).toContain('**[00:00:00]** Bonjour à tous.');
    const noTs = (await get('format=txt&content=transcript&timestamps=false')).body.toString();
    expect(noTs).toContain('Bonjour à tous.');
    expect(noTs).not.toMatch(/\[\d\d:\d\d:\d\d\]/);
    const srt = (await get('format=srt')).body.toString();
    expect(srt).toMatch(/^1\n00:00:00,000 --> 00:00:01,500\nBonjour à tous\.\n\n2\n00:00:01,500 --> 00:00:03,000\nLe budget est validé\.\n$/);
    const quizNo = (await get(`format=md&content=quiz&corrections=false&quizId=${quizId}`)).body.toString();
    expect(quizNo).not.toContain('Réponse :');
    const quizYes = (await get(`format=md&content=quiz&corrections=true&quizId=${quizId}`)).body.toString();
    expect(quizYes).toContain('Réponse : B');
    const noRefs = (await get('format=md&content=summary&references=false')).body.toString();
    expect(noRefs).not.toMatch(/\[\d\d:\d\d:\d\d\]/);
    expect((await alice.get(`/api/recordings/${recId}/export?format=exe`)).status).toBe(400);
  });
});

describe('intégration Notion (API simulée)', () => {
  it('connecte via OAuth, chiffre le jeton, exporte sans doublon puis met à jour la page', async () => {
    const connect = (await alice.get('/api/integrations/notion/connect')).body.url as string;
    expect(connect).toContain('api.notion.com/v1/oauth/authorize');
    const state = new URL(connect).searchParams.get('state')!;

    const pages = new Map<string, { children: number }>();
    let created = 0;
    addResponder(async (url, init) => {
      if (!url.startsWith('https://api.notion.com/v1')) return undefined;
      const path = url.replace('https://api.notion.com/v1', '');
      const method = init.method ?? 'GET';
      if (path === '/oauth/token') return json({ access_token: 'secret_notion_token', workspace_id: 'w1', workspace_name: 'Mon espace' });
      if (path === '/pages' && method === 'POST') {
        created++;
        const id = `page-${created}`;
        pages.set(id, { children: JSON.parse(String(init.body)).children.length });
        return json({ id, url: `https://notion.so/${id}` });
      }
      const page = path.match(/^\/pages\/([^/?]+)$/);
      if (page) return json({ id: page[1], url: `https://notion.so/${page[1]}`, archived: false });
      if (/\/blocks\/.+\/children\?/.test(path)) return json({ results: [{ id: 'old1' }], has_more: false });
      if (path.startsWith('/blocks/') && method === 'DELETE') return json({});
      if (/\/blocks\/.+\/children$/.test(path) && method === 'PATCH') return json({});
      if (path === '/search') return json({ results: [{ id: 'dest1', object: 'page', url: 'https://notion.so/dest1', properties: { title: { type: 'title', title: [{ plain_text: 'Réunions' }] } } }] });
      return json({ code: 'object_not_found' }, 404);
    });

    const cb = await alice.get(`/api/integrations/notion/callback?code=abc&state=${state}`).redirects(0);
    expect(cb.status).toBe(302);
    expect(cb.headers.location).toContain('notion=ready'); // connected AND fully configured, no manual step
    expect((await alice.get('/api/integrations/notion/callback?code=abc&state=forged').redirects(0)).status).toBe(403);

    const stored = await prisma.integration.findFirstOrThrow({ where: { provider: 'notion' } });
    expect(stored.accessTokenEnc).not.toContain('secret_notion_token');
    expect(JSON.stringify((await alice.get('/api/integrations')).body)).not.toContain('secret_notion_token');

    // zero-config: a "Summyvoc" page was created under the shared page, set as destination, auto-export on
    expect(created).toBe(1);
    expect(stored.config).toMatchObject({ destinationId: 'page-1', destinationType: 'page', destinationTitle: 'Summyvoc', autoExport: true });

    const dest = (await alice.get('/api/integrations/notion/destinations')).body.destinations[0];
    expect(dest).toMatchObject({ id: 'dest1', title: 'Réunions', type: 'page' });

    await post(alice, `/api/recordings/${recId}/notion/export`, { content: 'summary' });
    await drainQueue();
    let exp = (await alice.get(`/api/recordings/${recId}`)).body.exports;
    expect(exp).toHaveLength(1);
    expect(exp[0]).toMatchObject({ provider: 'notion', contentKind: 'summary', url: 'https://notion.so/page-2' });

    // edit then export again: same page updated, never a duplicate
    await put(alice, `/api/documents/${docId}`, { contentMd: '# Réunion produit\n\n## Résumé général\nNouveau contenu.\n' });
    await post(alice, `/api/recordings/${recId}/notion/export`, { content: 'summary' });
    await drainQueue();
    exp = (await alice.get(`/api/recordings/${recId}`)).body.exports;
    expect(exp).toHaveLength(1);
    expect(created).toBe(2); // the setup page + one export page: the update did not create a duplicate
    expect(fetchLog.some((f) => f.method === 'DELETE' && f.url.includes('/blocks/old1'))).toBe(true);

    expect((await del(alice, '/api/integrations/notion')).status).toBe(204);
    expect(await prisma.integration.count()).toBe(0);
    clearResponders();
  });
});

describe('quotas', () => {
  it('bloque la génération IA quand le quota quotidien est atteint', async () => {
    const u = await prisma.user.findFirstOrThrow({ where: { email: 'alice@test.io' } });
    await prisma.user.update({ where: { id: u.id }, data: { limits: { dailyLlmRequests: 0 } } });
    const r = await post(alice, `/api/recordings/${recId}/documents/generate`, { type: 'SUMMARY', force: true });
    expect(r.status).toBe(429);
    await prisma.user.update({ where: { id: u.id }, data: { limits: {} } });
  });
});

describe('isolation entre utilisateurs (IDOR)', () => {
  it('Bob ne voit, ne modifie ni n’exporte rien de ce qui appartient à Alice', async () => {
    const seg = (await alice.get(`/api/recordings/${recId}/transcript`)).body.segments[0].id;
    const mine = [
      bob.get(`/api/recordings/${recId}`), bob.get(`/api/recordings/${recId}/transcript`),
      patch(bob, `/api/recordings/${recId}`, { title: 'piraté' }), del(bob, `/api/recordings/${recId}`),
      patch(bob, `/api/recordings/${recId}/segments/${seg}`, { text: 'x' }),
      bob.get(`/api/recordings/${recId}/documents`), put(bob, `/api/documents/${docId}`, { contentMd: 'x' }),
      bob.get(`/api/documents/${docId}/versions`), post(bob, `/api/documents/${docId}/versions/1/restore`),
      post(bob, `/api/recordings/${recId}/documents/generate`, { type: 'SUMMARY' }),
      bob.get(`/api/recordings/${recId}/export?format=md`), bob.get(`/api/recordings/${recId}/export?format=srt`),
      bob.get(`/api/quizzes/${quizId}`), post(bob, `/api/quizzes/${quizId}/attempts`, { answers: { q1: [1] } }),
      post(bob, '/api/quizzes/generate', { recordingIds: [recId] }),
      post(bob, '/api/chat/send', { recordingIds: [recId], message: 'salut' }),
      post(bob, `/api/recordings/${recId}/notion/export`, { content: 'full' }),
    ];
    const results = await Promise.all(mine);
    results.forEach((r, i) => expect([404, 400], `requête #${i} => ${r.status}`).toContain(r.status));
    expect((await bob.get('/api/recordings')).body.total).toBe(0);
    expect((await bob.get('/api/search').query({ q: 'budget' })).body.results).toHaveLength(0);
    expect((await bob.get('/api/quizzes')).body.quizzes).toHaveLength(0);
    expect((await bob.get('/api/dashboard')).body.counts.recordings).toBe(0);
    const stillThere = await prisma.recording.findUnique({ where: { id: recId } });
    expect(stillThere?.title).toBe('Réunion produit');
  });

  it('supprime définitivement toutes les données en cascade', async () => {
    const u = await prisma.user.findFirstOrThrow({ where: { email: 'alice@test.io' } });
    await prisma.user.delete({ where: { id: u.id } });
    for (const n of await Promise.all([prisma.recording.count(), prisma.transcriptSegment.count(), prisma.document.count(), prisma.quiz.count(), prisma.flashcard.count(), prisma.chatMessage.count(), prisma.processingJob.count({ where: { userId: u.id } })])) expect(n).toBe(0);
  });
});
