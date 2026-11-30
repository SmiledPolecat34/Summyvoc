import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { H, drainQueue, installNetworkStubs, login, makeMedia, makeUser, post, prisma, resetDb, scratchFiles } from './helpers.js';
import { seedCard, seedDocument, seedFolder, seedJob, seedRecording } from './seed.js';

type Agent = Awaited<ReturnType<typeof login>>;
let alice: Agent;
let aliceId: string;
const get = (a: Agent, url: string) => a.get(url);
const patch = (a: Agent, url: string, body: object) => a.patch(url).set(H).send(body);
const del = (a: Agent, url: string) => a.delete(url).set(H);

beforeAll(async () => {
  installNetworkStubs();
  await resetDb();
  aliceId = (await makeUser('alice@test.io')).id;
  alice = await login('alice@test.io');
});

describe('création d’un enregistrement en direct', () => {
  it('applique les valeurs par défaut (titre daté, statut RECORDING, source micro)', async () => {
    const r = await post(alice, '/api/recordings', {});
    expect(r.status).toBe(201);
    expect(r.body.recording.title).toContain('Enregistrement du');
    expect(r.body.recording.status).toBe('RECORDING');
    expect(r.body.recording.source).toBe('MICROPHONE');
    expect(r.body.recording.highQuality).toBe(false);
    expect(r.body.recording.glossary).toBe('');
  });

  it('retient titre, langue, source, glossaire nettoyé et mode qualité', async () => {
    const r = await post(alice, '/api/recordings', { title: 'Cours de droit', language: 'fr', source: 'TAB', glossary: 'Habeas corpus\n\nRes judicata;;', highQuality: true });
    expect(r.body.recording).toMatchObject({ title: 'Cours de droit', language: 'fr', source: 'TAB', glossary: 'Habeas corpus, Res judicata', highQuality: true });
  });

  it.each([
    [{ source: 'TELEPATHIE' }], [{ title: '' }], [{ title: 'x'.repeat(201) }], [{ language: 'f' }], [{ glossary: 'x'.repeat(2001) }], [{ highQuality: 'oui' }],
  ])('refuse %j', async (body) => {
    expect((await post(alice, '/api/recordings', body)).status).toBe(400);
  });
});

describe('liste, filtres et pagination', () => {
  let folderId: string;
  beforeAll(async () => {
    folderId = (await seedFolder(aliceId, 'Droit')).id;
    const base = Date.now() + 3600_000; // plus récents que tout ce qui a été créé plus haut dans ce fichier
    const mk = (i: number, o: Parameters<typeof seedRecording>[1] = {}) => seedRecording(aliceId, { createdAt: new Date(base - i * 60_000), ...o });
    await mk(1, { title: 'Réunion budget', tags: ['finance', 'q4'], favorite: true });
    await mk(2, { title: 'Éléphants & œufs', folderId });
    await mk(3, { title: 'Échec réseau', status: 'FAILED' });
    await mk(4, { title: 'Interview candidat', folderId, favorite: true });
    await mk(5, { title: 'Podcast IA' });
    const withDoc = await mk(6, { title: 'Cours avec résumé' });
    await seedDocument(aliceId, withDoc.id, 'SUMMARY');
    const withSheet = await mk(7, { title: 'Cours avec fiche' });
    await seedDocument(aliceId, withSheet.id, 'STUDY_SHEET');
  });

  it('trie du plus récent au plus ancien et expose total / page / pageSize', async () => {
    const r = await get(alice, '/api/recordings?pageSize=100');
    expect(r.status).toBe(200);
    const titles = r.body.items.map((i: { title: string }) => i.title);
    expect(titles.slice(0, 3)).toEqual(['Réunion budget', 'Éléphants & œufs', 'Échec réseau']);
    expect(r.body.page).toBe(1);
    expect(r.body.pageSize).toBe(100);
    expect(r.body.total).toBeGreaterThanOrEqual(9);
  });

  it('pagine sans doublon ni trou', async () => {
    const all = (await get(alice, '/api/recordings?pageSize=100')).body.items.map((i: { id: string }) => i.id);
    const p1 = (await get(alice, '/api/recordings?pageSize=4&page=1')).body.items.map((i: { id: string }) => i.id);
    const p2 = (await get(alice, '/api/recordings?pageSize=4&page=2')).body.items.map((i: { id: string }) => i.id);
    const p3 = (await get(alice, '/api/recordings?pageSize=4&page=3')).body.items.map((i: { id: string }) => i.id);
    expect([...p1, ...p2, ...p3]).toEqual(all.slice(0, p1.length + p2.length + p3.length));
    expect(new Set([...p1, ...p2, ...p3]).size).toBe(p1.length + p2.length + p3.length);
    expect((await get(alice, '/api/recordings?pageSize=4&page=99')).body.items).toEqual([]);
  });

  it('filtre par dossier, favoris, statut et type de document', async () => {
    expect((await get(alice, `/api/recordings?folderId=${folderId}`)).body.total).toBe(2);
    expect((await get(alice, '/api/recordings?favorite=true')).body.total).toBe(2);
    expect((await get(alice, '/api/recordings?status=FAILED')).body.items.map((i: { title: string }) => i.title)).toEqual(['Échec réseau']);
    expect((await get(alice, '/api/recordings?hasDoc=SUMMARY')).body.items.map((i: { title: string }) => i.title)).toEqual(['Cours avec résumé']);
    expect((await get(alice, '/api/recordings?hasDoc=STUDY_SHEET')).body.items.map((i: { title: string }) => i.title)).toEqual(['Cours avec fiche']);
    expect((await get(alice, '/api/recordings?favorite=true&folderId=' + folderId)).body.items.map((i: { title: string }) => i.title)).toEqual(['Interview candidat']);
  });

  it('recherche par titre ou tag sans tenir compte des accents ni de la casse', async () => {
    const titles = async (q: string) => (await get(alice, `/api/recordings?search=${encodeURIComponent(q)}`)).body.items.map((i: { title: string }) => i.title);
    expect(await titles('reunion')).toEqual(['Réunion budget']);
    expect(await titles('ELEPHANTS')).toEqual(['Éléphants & œufs']);
    expect(await titles('finance')).toEqual(['Réunion budget']); // tag
    expect(await titles('introuvable')).toEqual([]);
  });

  it('masque les brouillons d’envoi par morceaux', async () => {
    const init = await post(alice, '/api/recordings/uploads', { name: 'gros.wav', size: 100, title: 'Brouillon invisible' });
    const list = await get(alice, '/api/recordings?pageSize=100');
    expect(list.body.items.some((i: { id: string }) => i.id === init.body.id)).toBe(false);
    await post(alice, `/api/recordings/${init.body.id}/cancel`);
  });

  it('indique les documents présents et les traitements actifs de chaque ligne', async () => {
    const r = await seedRecording(aliceId, { title: 'En cours', status: 'PROCESSING' });
    await seedJob(aliceId, { type: 'TRANSCRIBE', status: 'RUNNING', recordingId: r.id });
    const item = (await get(alice, '/api/recordings?search=en+cours')).body.items[0];
    expect(item.jobs).toHaveLength(1);
    expect(item.jobs[0].status).toBe('RUNNING');
    await prisma.processingJob.deleteMany({ where: { userId: aliceId, status: 'RUNNING' } }); // un job « en cours » factice bloquerait drainQueue
    const doc = (await get(alice, '/api/recordings?search=cours+avec+resume')).body.items[0];
    expect(doc.documents).toEqual([{ type: 'SUMMARY' }]);
  });
});

describe('détail, modification et suppression', () => {
  it('le détail regroupe documents, traitements, exports et dossier', async () => {
    const folder = await seedFolder(aliceId, 'Détail');
    const rec = await seedRecording(aliceId, { title: 'Détaillé', folderId: folder.id });
    await seedDocument(aliceId, rec.id);
    await seedJob(aliceId, { recordingId: rec.id });
    const r = await get(alice, `/api/recordings/${rec.id}`);
    expect(r.body.recording.title).toBe('Détaillé');
    expect(r.body.documents).toHaveLength(1);
    expect(r.body.jobs).toHaveLength(1);
    expect(r.body.exports).toEqual([]);
    expect(r.body.folder).toMatchObject({ id: folder.id, name: 'Détail' });
  });

  it('PATCH : titre (et recherche mise à jour), tags, favori, langue, dossier puis retrait du dossier', async () => {
    const folder = await seedFolder(aliceId, 'Cible');
    const rec = await seedRecording(aliceId, { title: 'Avant' });
    let r = await patch(alice, `/api/recordings/${rec.id}`, { title: 'Après rénovation', tags: ['rh', 'urgent'], favorite: true, language: 'en', folderId: folder.id });
    expect(r.status).toBe(200);
    expect(r.body.recording).toMatchObject({ title: 'Après rénovation', tags: ['rh', 'urgent'], favorite: true, language: 'en', folderId: folder.id });
    expect((await get(alice, '/api/recordings?search=renovation')).body.items.map((i: { id: string }) => i.id)).toContain(rec.id);
    expect((await get(alice, '/api/recordings?search=avant')).body.items.map((i: { id: string }) => i.id)).not.toContain(rec.id);
    expect((await get(alice, '/api/recordings?search=urgent')).body.items.map((i: { id: string }) => i.id)).toContain(rec.id);
    r = await patch(alice, `/api/recordings/${rec.id}`, { folderId: null, language: null, favorite: false });
    expect(r.body.recording).toMatchObject({ folderId: null, language: null, favorite: false });
  });

  it.each([
    [{ title: '' }], [{ title: 'x'.repeat(201) }], [{ tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }], [{ tags: ['x'.repeat(41)] }], [{ tags: [''] }],
    [{ favorite: 'oui' }], [{ language: 'x' }], [{ folderId: 42 }],
  ])('PATCH refuse %j', async (body) => {
    const rec = await seedRecording(aliceId, { title: 'Valide' });
    expect((await patch(alice, `/api/recordings/${rec.id}`, body)).status).toBe(400);
  });

  it('la suppression emporte segments, documents, flashcards, traitements et fichiers temporaires', async () => {
    const rec = await seedRecording(aliceId, { title: 'À supprimer' });
    await seedDocument(aliceId, rec.id);
    await seedCard(aliceId, rec.id);
    await seedJob(aliceId, { recordingId: rec.id });
    const { ensureRecordingDir } = await import('../src/modules/transcription/handler.js');
    const dir = await ensureRecordingDir(rec.id);
    await import('node:fs/promises').then((fs) => fs.writeFile(`${dir}/source.wav`, 'x'));
    expect(scratchFiles(rec.id)).toContain('source.wav');
    expect((await del(alice, `/api/recordings/${rec.id}`)).status).toBe(204);
    expect(await prisma.transcriptSegment.count({ where: { recordingId: rec.id } })).toBe(0);
    expect(await prisma.document.count({ where: { recordingId: rec.id } })).toBe(0);
    expect(await prisma.flashcard.count({ where: { recordingId: rec.id } })).toBe(0);
    expect(await prisma.processingJob.count({ where: { recordingId: rec.id } })).toBe(0);
    expect(scratchFiles(rec.id)).toEqual([]);
    expect((await get(alice, `/api/recordings/${rec.id}`)).status).toBe(404);
    expect((await del(alice, `/api/recordings/${rec.id}`)).status).toBe(404);
  });
});

describe('transcription : lecture et correction', () => {
  it('renvoie les segments dans l’ordre, avec horodatages', async () => {
    const rec = await seedRecording(aliceId, { segments: ['Un.', 'Deux.', 'Trois.'] });
    const r = await get(alice, `/api/recordings/${rec.id}/transcript`);
    expect(r.body.segments.map((s: { text: string }) => s.text)).toEqual(['Un.', 'Deux.', 'Trois.']);
    expect(r.body.segments.map((s: { startSec: number }) => s.startSec)).toEqual([0, 15, 30]);
  });

  it('corrige un segment et met à jour la recherche', async () => {
    const rec = await seedRecording(aliceId, { segments: ['Le projet Alfa avance.'] });
    const seg = await prisma.transcriptSegment.findFirstOrThrow({ where: { recordingId: rec.id } });
    const r = await patch(alice, `/api/recordings/${rec.id}/segments/${seg.id}`, { text: 'Le projet Alpha avance bien.' });
    expect(r.status).toBe(200);
    expect(r.body.segment.text).toBe('Le projet Alpha avance bien.');
    expect((await get(alice, '/api/search?q=alpha&types=transcript')).body.results.length).toBeGreaterThan(0);
    expect((await get(alice, '/api/search?q=alfa&types=transcript')).body.results).toHaveLength(0);
  });

  it.each([[{ text: '' }], [{ text: 'x'.repeat(5001) }], [{}], [{ text: 42 }]])('refuse la correction %j', async (body) => {
    const rec = await seedRecording(aliceId, { segments: ['Texte.'] });
    const seg = await prisma.transcriptSegment.findFirstOrThrow({ where: { recordingId: rec.id } });
    expect((await patch(alice, `/api/recordings/${rec.id}/segments/${seg.id}`, body)).status).toBe(400);
  });

  it('un segment d’un autre enregistrement n’est pas modifiable via ce chemin', async () => {
    const a = await seedRecording(aliceId, { segments: ['A.'] });
    const b = await seedRecording(aliceId, { segments: ['B.'] });
    const segB = await prisma.transcriptSegment.findFirstOrThrow({ where: { recordingId: b.id } });
    expect((await patch(alice, `/api/recordings/${a.id}/segments/${segB.id}`, { text: 'piraté' })).status).toBe(404);
    expect((await prisma.transcriptSegment.findUniqueOrThrow({ where: { id: segB.id } })).text).toBe('B.');
  });
});

describe('enregistrement en direct : morceaux et finalisation', () => {
  const chunk = (a: Agent, id: string, index: number, body: Buffer | string = 'abc') =>
    a.post(`/api/recordings/${id}/chunks?index=${index}`).set(H).set('Content-Type', 'application/octet-stream').send(Buffer.from(body));

  it('accepte les morceaux dans l’ordre, de façon idempotente', async () => {
    const id = (await post(alice, '/api/recordings', {})).body.recording.id as string;
    expect((await chunk(alice, id, 0)).body.received).toBe(1);
    expect((await chunk(alice, id, 0)).body.received).toBe(1); // renvoi du même morceau
    expect((await chunk(alice, id, 1)).body.received).toBe(2);
  });

  it('refuse un trou (CHUNK_GAP), un morceau vide et un index invalide', async () => {
    const id = (await post(alice, '/api/recordings', {})).body.recording.id as string;
    const gap = await chunk(alice, id, 3);
    expect(gap.status).toBe(409);
    expect(gap.body.error.code).toBe('CHUNK_GAP');
    expect((await chunk(alice, id, 0, '')).status).toBe(400);
    expect((await alice.post(`/api/recordings/${id}/chunks?index=-1`).set(H).set('Content-Type', 'application/octet-stream').send(Buffer.from('x'))).status).toBe(400);
    expect((await alice.post(`/api/recordings/${id}/chunks?index=abc`).set(H).set('Content-Type', 'application/octet-stream').send(Buffer.from('x'))).status).toBe(400);
  });

  it('refuse un enregistrement plus gros que la limite d’envoi', async () => {
    const id = (await post(alice, '/api/recordings', {})).body.recording.id as string;
    const big = Buffer.alloc(11 * 1024 * 1024, 1);
    expect((await chunk(alice, id, 0, big)).status).toBe(200);
    const over = await chunk(alice, id, 1, big);
    expect(over.status).toBe(400);
    expect(over.body.error.message).toContain('trop volumineux');
  }, 60_000);

  it('finalise : sans audio → 400 ; avec audio → job de transcription ; puis plus de morceaux acceptés', async () => {
    const empty = (await post(alice, '/api/recordings', {})).body.recording.id as string;
    expect((await post(alice, `/api/recordings/${empty}/finalize`, {})).status).toBe(400);

    const id = (await post(alice, '/api/recordings', { title: 'Live' })).body.recording.id as string;
    const wav = readFileSync(makeMedia('wav', 2));
    await chunk(alice, id, 0, wav);
    const fin = await post(alice, `/api/recordings/${id}/finalize`, { durationSec: 2, language: 'fr' });
    expect(fin.status).toBe(202);
    expect(fin.body.job.type).toBe('TRANSCRIBE');
    expect((await post(alice, `/api/recordings/${id}/finalize`, {})).status).toBe(409); // déjà finalisé
    expect((await chunk(alice, id, 1)).status).toBe(409);
    await drainQueue();
    expect((await get(alice, `/api/recordings/${id}`)).body.recording.status).toBe('COMPLETED');
  });

  it.each([[{ durationSec: -1 }], [{ durationSec: 60 * 60 * 13 }], [{ language: 'x' }]])('finalisation : refuse %j', async (body) => {
    const id = (await post(alice, '/api/recordings', {})).body.recording.id as string;
    await chunk(alice, id, 0);
    expect((await post(alice, `/api/recordings/${id}/finalize`, body)).status).toBe(400);
  });

  it('annuler supprime l’enregistrement et ses fichiers', async () => {
    const id = (await post(alice, '/api/recordings', {})).body.recording.id as string;
    await chunk(alice, id, 0);
    expect((await post(alice, `/api/recordings/${id}/cancel`)).status).toBe(204);
    expect((await get(alice, `/api/recordings/${id}`)).status).toBe(404);
    expect(scratchFiles(id)).toEqual([]);
  });
});

describe('import classique et relance', () => {
  const importFile = (a: Agent, buf: Buffer, name: string, fields: Record<string, string> = {}) => {
    let r = a.post('/api/recordings/import').set(H);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return r.attach('file', buf, name);
  };

  it('retient titre, langue et dossier ; titre par défaut = nom du fichier', async () => {
    const folder = await seedFolder(aliceId, 'Import');
    const wav = readFileSync(makeMedia('wav', 2));
    const a = await importFile(alice, wav, 'mon-cours.wav', { title: 'Titre choisi', language: 'fr', folderId: folder.id });
    expect(a.status).toBe(202);
    expect(a.body.recording).toMatchObject({ title: 'Titre choisi', language: 'fr', folderId: folder.id, source: 'IMPORT' });
    const b = await importFile(alice, wav, 'mon-cours.wav');
    expect(b.body.recording.title).toBe('mon-cours');
    await drainQueue();
  });

  it('refuse sans fichier, avec un dossier étranger, trop gros ou au mauvais format', async () => {
    const wav = readFileSync(makeMedia('wav', 2));
    expect((await post(alice, '/api/recordings/import', {})).status).toBe(400);
    const stranger = await makeUser('autre@test.io');
    const other = await seedFolder(stranger.id, 'Privé');
    expect((await importFile(alice, wav, 'a.wav', { folderId: other.id })).status).toBe(404);
    expect((await importFile(alice, Buffer.alloc(21 * 1024 * 1024), 'enorme.wav')).status).toBe(413);
    for (const name of ['virus.exe', 'notes.txt', 'archive.zip', 'sans-extension']) expect((await importFile(alice, wav, name)).status, name).toBe(400);
  }, 60_000);

  it('relancer un enregistrement qui n’est ni en échec ni en pause est refusé', async () => {
    const rec = await seedRecording(aliceId, { status: 'COMPLETED' });
    expect((await post(alice, `/api/recordings/${rec.id}/retry`)).status).toBe(409);
    expect((await post(alice, `/api/recordings/${rec.id}/reimport`)).status).toBe(400); // pas de fichier
    const wav = readFileSync(makeMedia('wav', 2));
    expect((await alice.post(`/api/recordings/${rec.id}/reimport`).set(H).attach('file', wav, 'a.wav')).status).toBe(409);
  });

  it('réimporter un fichier sur un enregistrement en échec relance la transcription', async () => {
    const rec = await seedRecording(aliceId, { status: 'FAILED', segments: ['reste'] });
    const wav = readFileSync(makeMedia('wav', 2));
    const r = await alice.post(`/api/recordings/${rec.id}/reimport`).set(H).attach('file', wav, 'a.wav');
    expect(r.status).toBe(202);
    await drainQueue();
    expect((await get(alice, `/api/recordings/${rec.id}`)).body.recording.status).toBe('COMPLETED');
    const texts = (await get(alice, `/api/recordings/${rec.id}/transcript`)).body.segments.map((s: { text: string }) => s.text);
    expect(texts).not.toContain('reste'); // l'ancien texte est remplacé
  });

  it('jobs d’un enregistrement : liste les plus récents', async () => {
    const rec = await seedRecording(aliceId, { title: 'Avec jobs' });
    for (let i = 0; i < 3; i++) await seedJob(aliceId, { recordingId: rec.id });
    expect((await get(alice, `/api/recordings/${rec.id}/jobs`)).body.jobs).toHaveLength(3);
  });
});

describe('tableau de bord', () => {
  it('compte enregistrements, documents, quiz et révisions dues', async () => {
    const d = (await get(alice, '/api/dashboard')).body;
    expect(d.counts.recordings).toBeGreaterThan(5);
    expect(d.counts.summaries).toBeGreaterThanOrEqual(1);
    expect(d.counts.studySheets).toBeGreaterThanOrEqual(1);
    expect(d.recent.length).toBeLessThanOrEqual(6);
    expect(d.favorites.every((f: { id: string }) => f.id)).toBe(true);
    expect(d.quota.limits.storageMb).toBeGreaterThan(0);
    expect(d.learning.accuracy).toBeNull(); // aucune tentative de quiz
  });
});
