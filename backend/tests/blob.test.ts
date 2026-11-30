import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { enqueue } from '../src/modules/jobs/queue.js';
import { setBlobStore, type BlobStore } from '../src/modules/storage/blob.js';
import { recordingDir } from '../src/modules/transcription/handler.js';
import { drainQueue, H, installNetworkStubs, login, makeMedia, makeUser, post, prisma, resetDb, startWorker, stopWorker } from './helpers.js';

/** Stockage durable simulé en mémoire : mêmes opérations que R2, sans réseau. */
function memoryStore() {
  const objects = new Map<string, Buffer>();
  const puts: string[] = [];
  const store: BlobStore = {
    async put(key, source) { puts.push(key); objects.set(key, typeof source === 'string' ? readFileSync(source) : Buffer.from(source)); },
    async get(key, dest) {
      const b = objects.get(key);
      if (!b) return false;
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, b);
      return true;
    },
    async read(key) { return objects.get(key) ?? null; },
    async exists(key) { return objects.has(key); },
    async list(prefix) { return [...objects.keys()].filter((k) => k.startsWith(prefix)); },
    async removePrefix(prefix) { for (const k of [...objects.keys()]) if (k.startsWith(prefix)) objects.delete(k); },
  };
  return { store, objects, puts };
}

type A = Awaited<ReturnType<typeof login>>;
let alice: A;
let aliceId: string;
const mem = memoryStore();

beforeAll(async () => {
  installNetworkStubs();
  await resetDb();
  aliceId = (await makeUser('alice@test.io')).id;
  alice = await login('alice@test.io');
  setBlobStore(mem.store);
  await startWorker();
});
afterAll(async () => {
  await stopWorker();
  setBlobStore(null);
  vi.unstubAllGlobals();
});

const keysOf = (id: string) => [...mem.objects.keys()].filter((k) => k.startsWith(`recordings/${id}/`));
const statusOf = async (id: string) => (await alice.get(`/api/recordings/${id}`)).body.recording.status as string;

describe('stockage durable de l’audio', () => {
  it('met l’audio à l’abri au début du traitement, puis le supprime une fois la transcription terminée', async () => {
    const res = await alice.post('/api/recordings/import').set(H).attach('file', makeMedia('wav'));
    const id = res.body.recording.id as string;
    await drainQueue();
    expect(await statusOf(id)).toBe('COMPLETED');
    expect(mem.puts).toContain(`recordings/${id}/source.wav`);
    expect(keysOf(id)).toEqual([]); // plus rien de conservé : l'audio n'est gardé que le temps du traitement
  });

  it('un fichier local disparu (redémarrage) est restauré depuis le stockage durable, sans réimport', async () => {
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'Après redémarrage', status: 'UPLOADED' } });
    mem.objects.set(`recordings/${rec.id}/source.wav`, readFileSync(makeMedia('wav')));
    await enqueue({ userId: aliceId, type: 'TRANSCRIBE', recordingId: rec.id, payload: { sourcePath: join(recordingDir(rec.id), 'source.wav'), language: null } });
    await drainQueue();
    expect(await statusOf(rec.id)).toBe('COMPLETED');
    expect(keysOf(rec.id)).toEqual([]);
  });

  it('sans copie durable, un fichier perdu reste signalé honnêtement (attente du fichier)', async () => {
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'Rien à restaurer', status: 'UPLOADED' } });
    await enqueue({ userId: aliceId, type: 'TRANSCRIBE', recordingId: rec.id, payload: { sourcePath: join(recordingDir(rec.id), 'source.wav'), language: null } });
    await drainQueue();
    const after = (await alice.get(`/api/recordings/${rec.id}`)).body.recording;
    expect(after.status).toBe('FAILED');
    expect(after.metadata.needsReimport).toBe(true);
  });

  it('« Relancer » fonctionne quand le fichier local a disparu mais reste récupérable', async () => {
    const wav = readFileSync(makeMedia('wav'));
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'Relance', status: 'FAILED', metadata: { error: 'x', needsReimport: true } } });
    mem.objects.set(`recordings/${rec.id}/source.wav`, wav);
    await prisma.processingJob.create({ data: { userId: aliceId, recordingId: rec.id, type: 'TRANSCRIBE', status: 'FAILED', payload: { sourcePath: join(recordingDir(rec.id), 'source.wav') } } });
    expect((await post(alice, `/api/recordings/${rec.id}/retry`)).status).toBe(202);
    await drainQueue();
    expect(await statusOf(rec.id)).toBe('COMPLETED');
  });

  it('enregistrement en direct : chaque segment est sauvegardé, un fichier tronqué par un redémarrage est reconstitué', async () => {
    const id = (await post(alice, '/api/recordings', { source: 'MIC_SYSTEM', title: 'Live durable' })).body.recording.id as string;
    const wav = readFileSync(makeMedia('wav', 2));
    const send = (i: number) => alice.post(`/api/recordings/${id}/chunks?index=${i}`).set(H).set('Content-Type', 'application/octet-stream').send(wav);
    const live = join(recordingDir(id), 'live.webm');

    expect((await send(0)).body.received).toBe(1);
    expect(mem.objects.has(`recordings/${id}/chunks/00000000`)).toBe(true);

    await rm(live, { force: true }); // redémarrage du serveur au milieu de la séance
    expect((await send(1)).body.received).toBe(2);
    expect(readFileSync(live).length).toBe(wav.length * 2); // segment 0 retrouvé, pas un fichier recommencé à zéro

    await rm(live, { force: true }); // nouveau redémarrage, juste avant la fin
    expect((await post(alice, `/api/recordings/${id}/finalize`, { durationSec: 4 })).status).toBe(202);
    await drainQueue();
    expect(await statusOf(id)).toBe('COMPLETED');
    expect(keysOf(id)).toEqual([]);
  });

  it('supprimer un enregistrement efface aussi sa copie durable', async () => {
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'À supprimer', status: 'FAILED' } });
    mem.objects.set(`recordings/${rec.id}/source.wav`, Buffer.from('x'));
    expect((await alice.delete(`/api/recordings/${rec.id}`).set(H)).status).toBe(204);
    expect(keysOf(rec.id)).toEqual([]);
    expect(existsSync(recordingDir(rec.id))).toBe(false);
  });
});
