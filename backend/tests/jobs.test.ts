import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearResponders, drainQueue, H, installNetworkStubs, login, makeMedia, makeUser, post, prisma, resetDb, startWorker, stopWorker } from './helpers.js';
import { resetLimiterState } from '../src/modules/ai/limiter.js';

type A = Awaited<ReturnType<typeof login>>;
let alice: A;
let bob: A;
let aliceId: string;
let ghostId: string;

beforeAll(async () => {
  installNetworkStubs();
  await resetDb();
  aliceId = (await makeUser('alice@jobs.test')).id;
  await makeUser('bob@jobs.test');
  ghostId = (await makeUser('ghost@jobs.test')).id;
  alice = await login('alice@jobs.test');
  bob = await login('bob@jobs.test');
  await startWorker();
});
afterAll(async () => {
  await stopWorker();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  await drainQueue(30_000);
  clearResponders();
  resetLimiterState();
  await prisma.processingJob.deleteMany();
  await prisma.recording.deleteMany();
  await prisma.usageLog.deleteMany();
});

describe('suivi détaillé des traitements', () => {
  it('un traitement en pause quota expose étape, avancement, raison, heure de reprise ; puis se reprend à la demande', async () => {
    // someone else used up the audio window on both models
    for (const model of ['whisper-large-v3-turbo', 'whisper-large-v3']) {
      await prisma.usageLog.create({ data: { userId: ghostId, kind: 'transcription', model, audioSeconds: 7000, createdAt: new Date(Date.now() - 20 * 60_000) } });
    }
    const imp = await alice.post('/api/recordings/import').set(H).attach('file', makeMedia('wav')).field('title', 'Suivi');
    await drainQueue();
    const list = (await alice.get('/api/jobs')).body.jobs as { id: string }[];
    expect(list).toHaveLength(1);

    const { job } = (await alice.get(`/api/jobs/${list[0]!.id}`)).body;
    expect(job.status).toBe('WAITING_QUOTA');
    expect(job.recording).toMatchObject({ id: imp.body.recording.id, title: 'Suivi', status: 'QUOTA_WAIT' });
    expect(job.result.step).toBe('Transcription du morceau 1 sur 1'); // where it stands
    expect(job.result).toMatchObject({ donePieces: 0, totalPieces: 1 });
    expect(job.error).toMatch(/Quota IA atteint.*Audio \/ heure/); // why it waits
    expect(new Date(job.runAfter).getTime() - Date.now()).toBeGreaterThan(35 * 60_000); // when it resumes
    expect(job.payload).toBeUndefined(); // internal data (file paths) is never exposed

    expect((await alice.get('/api/jobs?active=true')).body.jobs).toHaveLength(1);

    // the window reopens (the other usage ages out) and the user presses "Reprendre maintenant"
    await prisma.usageLog.deleteMany();
    expect((await post(alice, `/api/jobs/${job.id}/resume`)).status).toBe(202);
    await drainQueue();
    const done = (await alice.get(`/api/jobs/${job.id}`)).body.job;
    expect(done).toMatchObject({ status: 'COMPLETED', progress: 100 });
    expect((await alice.get('/api/jobs?active=true')).body.jobs).toHaveLength(0);
    expect((await post(alice, `/api/jobs/${job.id}/resume`)).status).toBe(409); // not paused any more
  });

  it('relance un traitement en échec (nouvelle tentative), refuse le reste', async () => {
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'Doc', status: 'COMPLETED', language: 'fr' } });
    await prisma.transcriptSegment.create({ data: { recordingId: rec.id, position: 0, startSec: 0, endSec: 2, text: 'bonjour à tous', searchText: 'bonjour a tous' } });
    const failed = await prisma.processingJob.create({
      data: { userId: aliceId, recordingId: rec.id, type: 'GENERATE_DOCUMENT', status: 'FAILED', error: 'Service indisponible', payload: { type: 'SUMMARY', kind: 'general', language: 'français', length: 'medium', tone: 'neutral', level: 'intermediate', force: false } },
    });
    const r = await post(alice, `/api/jobs/${failed.id}/retry`);
    expect(r.status).toBe(202);
    expect(r.body.job.id).not.toBe(failed.id);
    await drainQueue();
    expect(await prisma.document.count({ where: { recordingId: rec.id } })).toBe(1);
    expect((await post(alice, `/api/jobs/${r.body.job.id}/retry`)).status).toBe(409); // completed, nothing to retry
  });

  it('une transcription en échec dont le fichier a disparu demande de réimporter (FILE_LOST)', async () => {
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'Perdu', status: 'FAILED' } });
    const job = await prisma.processingJob.create({ data: { userId: aliceId, recordingId: rec.id, type: 'TRANSCRIBE', status: 'FAILED', payload: { sourcePath: '/inexistant/source.wav' } } });
    const r = await post(alice, `/api/jobs/${job.id}/retry`);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('FILE_LOST');
  });

  it('isolation : Bob ne voit ni ne pilote les traitements d’Alice', async () => {
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'Privé', status: 'FAILED' } });
    const job = await prisma.processingJob.create({ data: { userId: aliceId, recordingId: rec.id, type: 'TRANSCRIBE', status: 'WAITING_QUOTA', runAfter: new Date(Date.now() + 3600_000), payload: {} } });
    expect((await bob.get('/api/jobs')).body.jobs).toHaveLength(0);
    expect((await bob.get(`/api/jobs/${job.id}`)).status).toBe(404);
    expect((await post(bob, `/api/jobs/${job.id}/resume`)).status).toBe(404);
    expect((await post(bob, `/api/jobs/${job.id}/retry`)).status).toBe(404);
  });
});
