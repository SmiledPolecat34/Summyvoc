import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { login, makeUser, post, prisma, resetDb } from './helpers.js';
import { seedConversation, seedDocument, seedJob, seedQuiz, seedRecording } from './seed.js';

let alice: Awaited<ReturnType<typeof login>>;
let aliceId: string;
let bobId: string;
beforeAll(async () => {
  await resetDb();
  aliceId = (await makeUser('alice@merge.test')).id;
  bobId = (await makeUser('bob@merge.test')).id;
  alice = await login('alice@merge.test');
});
beforeEach(async () => {
  await prisma.quiz.deleteMany();
  await prisma.chatConversation.deleteMany();
  await prisma.recording.deleteMany();
});

describe('fusion de plusieurs transcriptions', () => {
  it('fusionne trois sources dans un ordre arbitraire avec des positions et offsets continus', async () => {
    const sources = await Promise.all(['A', 'B', 'C'].map((text) => seedRecording(aliceId, { segments: [text] })));
    const ids = [sources[2]!.id, sources[0]!.id, sources[1]!.id];
    const response = await post(alice, '/api/recordings/merge', { recordingIds: ids, title: 'Trois parties' });
    expect(response.status).toBe(201);
    const segments = await prisma.transcriptSegment.findMany({ where: { recordingId: response.body.recording.id }, orderBy: { position: 'asc' } });
    expect(segments.map((s) => [s.text, s.startSec, s.position])).toEqual([['C', 0, 0], ['A', 60, 1], ['B', 120, 2]]);
    expect(response.body.recording.durationSec).toBe(180);
    expect((await post(alice, '/api/recordings/merge', { recordingIds: [ids[0]], title: 'Une seule' })).status).toBe(400);
    expect((await post(alice, '/api/recordings/merge', { recordingIds: Array.from({ length: 51 }, (_, i) => `id-${i}`), title: 'Trop' })).status).toBe(400);
  });
  it('recopie le texte corrigé et les intervenants, décale les horodatages et conserve les originales par défaut', async () => {
    const a = await seedRecording(aliceId, { title: 'Partie A', segments: ['Texte A'], tags: ['cours'] });
    const b = await seedRecording(aliceId, { title: 'Partie B', segments: ['Texte B'], tags: ['cours', 'suite'] });
    await prisma.transcriptSegment.updateMany({ where: { recordingId: a.id }, data: { text: 'Texte A corrigé', speaker: 'Professeur', endSec: 75 } });
    const r = await post(alice, '/api/recordings/merge', { recordingIds: [a.id, b.id], title: 'Cours complet' });
    expect(r.status).toBe(201);
    expect(r.body.recording).toMatchObject({ status: 'COMPLETED', durationSec: 135, tags: ['cours', 'suite'], metadata: { kind: 'merged', mergedFrom: [{ id: a.id, offsetSec: 0 }, { id: b.id, offsetSec: 75 }] } });
    const segments = await prisma.transcriptSegment.findMany({ where: { recordingId: r.body.recording.id }, orderBy: { position: 'asc' } });
    expect(segments).toMatchObject([
      { position: 0, startSec: 0, endSec: 75, text: 'Texte A corrigé', searchText: 'texte a corrige', speaker: 'Professeur' },
      { position: 1, startSec: 75, endSec: 89, text: 'Texte B' },
    ]);
    expect(await prisma.recording.count()).toBe(3);
    expect(await prisma.processingJob.count()).toBe(0);
    expect(await prisma.usageLog.count()).toBe(0);
  });

  it('respecte l’ordre choisi, même inverse de l’ordre de création', async () => {
    const a = await seedRecording(aliceId, { segments: ['Premier créé'] });
    const b = await seedRecording(aliceId, { segments: ['Deuxième créé'] });
    const r = await post(alice, '/api/recordings/merge', { recordingIds: [b.id, a.id], title: 'Ordre inverse' });
    expect(r.status).toBe(201);
    const segments = (await alice.get(`/api/recordings/${r.body.recording.id}/transcript`)).body.segments;
    expect(segments.map((s: { text: string }) => s.text)).toEqual(['Deuxième créé', 'Premier créé']);
    expect(segments[1].startSec).toBe(60);
  });

  it('supprime les originales et leurs dépendances uniquement après création de la fusion', async () => {
    const a = await seedRecording(aliceId);
    const b = await seedRecording(aliceId);
    const unrelated = await seedRecording(bobId);
    await seedDocument(aliceId, a.id);
    await seedQuiz(aliceId, [a.id, b.id]);
    await seedConversation(aliceId, [b.id]);
    const r = await post(alice, '/api/recordings/merge', { recordingIds: [a.id, b.id], title: 'Remplacement', deleteOriginals: true });
    expect(r.status).toBe(201);
    expect(await prisma.recording.count({ where: { id: { in: [a.id, b.id] } } })).toBe(0);
    expect(await prisma.recording.findUnique({ where: { id: unrelated.id } })).not.toBeNull();
    expect(await prisma.transcriptSegment.count({ where: { recordingId: r.body.recording.id } })).toBe(8);
    expect(await prisma.document.count()).toBe(0);
    expect(await prisma.quiz.count()).toBe(0);
    expect(await prisma.chatConversation.count()).toBe(0);
  });

  it('refuse les doublons, les IDs étrangers ou manquants sans supprimer aucune source', async () => {
    const a = await seedRecording(aliceId);
    const b = await seedRecording(bobId);
    for (const [ids, status] of [[[a.id, a.id], 400], [[a.id, b.id], 404], [[a.id, 'absent'], 404]] as const) {
      expect((await post(alice, '/api/recordings/merge', { recordingIds: ids, title: 'Test', deleteOriginals: true })).status).toBe(status);
    }
    expect(await prisma.recording.count()).toBe(2);
  });

  it('refuse les sources inachevées, PDF, vides ou avec un traitement associé actif', async () => {
    const a = await seedRecording(aliceId);
    const b = await seedRecording(aliceId, { status: 'PROCESSING' });
    const attempt = () => post(alice, '/api/recordings/merge', { recordingIds: [a.id, b.id], title: 'Test', deleteOriginals: true });
    expect((await attempt()).status).toBe(409);
    await prisma.recording.update({ where: { id: b.id }, data: { status: 'COMPLETED', source: 'DOCUMENT' } });
    expect((await attempt()).status).toBe(409);
    await prisma.recording.update({ where: { id: b.id }, data: { source: 'IMPORT' } });
    await seedJob(aliceId, { recordingId: a.id, status: 'WAITING_QUOTA' });
    expect((await attempt()).status).toBe(409);
    await prisma.processingJob.deleteMany();
    await prisma.transcriptSegment.deleteMany({ where: { recordingId: b.id } });
    expect((await attempt()).status).toBe(409);
    expect(await prisma.recording.count()).toBe(2);
  });
});
