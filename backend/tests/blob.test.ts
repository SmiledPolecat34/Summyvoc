import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enqueue } from '../src/modules/jobs/queue.js';
import { setBlobStore, type BlobStore } from '../src/modules/storage/blob.js';
import { sweepCloud } from '../src/modules/storage/cloud.js';
import { recordingDir } from '../src/modules/transcription/handler.js';
import { drainQueue, H, installNetworkStubs, login, makeMedia, makeUser, post, prisma, resetDb, startWorker, stopWorker } from './helpers.js';

/** Stockage durable simulé en mémoire : mêmes opérations que R2, sans réseau. */
function memoryStore() {
  const objects = new Map<string, Buffer>();
  const times = new Map<string, number>(); // date d'écriture de chaque objet
  const puts: string[] = [];
  const store: BlobStore = {
    async put(key, source) { puts.push(key); times.set(key, Date.now()); objects.set(key, typeof source === 'string' ? readFileSync(source) : Buffer.from(source)); },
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
    async listSizes(prefix) { return [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, b]) => ({ key, size: b.length, modified: times.get(key) ?? Date.now() })); },
    async signedUrl(key, { filename, ttlSec }) { return `https://r2.test/${key}?filename=${encodeURIComponent(filename)}&ttl=${ttlSec}`; },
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
afterEach(() => {
  // L'audio terminé est conservé : on repart d'un stockage vide pour que les limites d'un test n'influencent pas le suivant.
  mem.objects.clear();
  mem.puts.length = 0;
  setBlobStore(mem.store); // invalide aussi la mesure mise en cache
});
afterAll(async () => {
  await stopWorker();
  setBlobStore(null);
  vi.unstubAllGlobals();
});

const keysOf = (id: string) => [...mem.objects.keys()].filter((k) => k.startsWith(`recordings/${id}/`));
const statusOf = async (id: string) => (await alice.get(`/api/recordings/${id}`)).body.recording.status as string;

describe('stockage durable de l’audio', () => {
  it('met l’audio à l’abri au début du traitement et le conserve une fois la transcription terminée', async () => {
    const res = await alice.post('/api/recordings/import').set(H).attach('file', makeMedia('wav'));
    const id = res.body.recording.id as string;
    await drainQueue();
    expect(await statusOf(id)).toBe('COMPLETED');
    expect(mem.puts).toContain(`recordings/${id}/source.wav`);
    expect(keysOf(id)).toEqual([`recordings/${id}/source.wav`]); // conservé (7 jours au plus), pas supprimé automatiquement
    expect(existsSync(recordingDir(id))).toBe(false); // mais le disque local est libéré
  });

  it('après la transcription, l’audio est téléchargeable par lien direct R2 et la fiche indique sa date de suppression', async () => {
    const id = (await alice.post('/api/recordings/import').set(H).attach('file', makeMedia('wav'))).body.recording.id as string;
    await drainQueue();
    const { audio } = (await alice.get(`/api/recordings/${id}`)).body;
    expect(audio.bytes).toBeGreaterThan(0);
    const days = (new Date(audio.expiresAt).getTime() - Date.now()) / 86400e3;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);

    const dl = await alice.get(`/api/recordings/${id}/audio`).set(H);
    expect(dl.status).toBe(302); // redirection vers R2 : le fichier ne transite pas par le serveur
    expect(dl.headers.location).toContain(`recordings/${id}/source.wav`);
    expect(dl.headers.location).toContain('ttl=120'); // lien valable 2 minutes
  });

  it('on peut supprimer l’audio seul : l’enregistrement et sa transcription restent', async () => {
    const id = (await alice.post('/api/recordings/import').set(H).attach('file', makeMedia('wav'))).body.recording.id as string;
    await drainQueue();
    const segments = await prisma.transcriptSegment.count({ where: { recordingId: id } });
    expect(segments).toBeGreaterThan(0);
    expect((await alice.delete(`/api/recordings/${id}/audio`).set(H)).status).toBe(204);
    expect(keysOf(id)).toEqual([]);
    expect(await prisma.transcriptSegment.count({ where: { recordingId: id } })).toBe(segments);
    expect((await alice.get(`/api/recordings/${id}`)).body.audio).toBeNull();
    expect((await alice.get(`/api/recordings/${id}/audio`).set(H)).status).toBe(404);
    expect((await alice.delete(`/api/recordings/${id}/audio`).set(H)).status).toBe(404); // déjà supprimé
  });

  it('l’audio d’une autre personne n’est ni téléchargeable ni supprimable', async () => {
    const id = (await alice.post('/api/recordings/import').set(H).attach('file', makeMedia('wav'))).body.recording.id as string;
    await drainQueue();
    await makeUser('voisin@test.io');
    const voisin = await login('voisin@test.io');
    expect((await voisin.get(`/api/recordings/${id}/audio`).set(H)).status).toBe(404);
    expect((await voisin.delete(`/api/recordings/${id}/audio`).set(H)).status).toBe(404);
    expect(keysOf(id)).toHaveLength(1);
  });

  it('l’audio d’un traitement en cours ne peut pas être supprimé', async () => {
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'En cours', status: 'QUOTA_WAIT' } });
    await prisma.processingJob.create({ data: { userId: aliceId, recordingId: rec.id, type: 'TRANSCRIBE', status: 'WAITING_QUOTA', runAfter: new Date(Date.now() + 86400e3), payload: { sourcePath: '/x' } } });
    mem.objects.set(`recordings/${rec.id}/source.wav`, Buffer.alloc(10));
    setBlobStore(mem.store);
    expect((await alice.delete(`/api/recordings/${rec.id}/audio`).set(H)).status).toBe(409);
    expect(keysOf(rec.id)).toHaveLength(1);
    await prisma.processingJob.deleteMany({ where: { recordingId: rec.id } });
  });

  it('un fichier local disparu (redémarrage) est restauré depuis le stockage durable, sans réimport', async () => {
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'Après redémarrage', status: 'UPLOADED' } });
    mem.objects.set(`recordings/${rec.id}/source.wav`, readFileSync(makeMedia('wav')));
    await enqueue({ userId: aliceId, type: 'TRANSCRIBE', recordingId: rec.id, payload: { sourcePath: join(recordingDir(rec.id), 'source.wav'), language: null } });
    await drainQueue();
    expect(await statusOf(rec.id)).toBe('COMPLETED');
    expect(keysOf(rec.id)).toEqual([`recordings/${rec.id}/source.wav`]); // restauré, transcrit, puis conservé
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
    // L'audio complet reconstitué est conservé ; les segments, devenus inutiles, sont supprimés (pas de son en double).
    expect(keysOf(id)).toEqual([`recordings/${id}/live.webm`]);
  });

  it('supprimer un enregistrement efface aussi sa copie durable', async () => {
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'À supprimer', status: 'FAILED' } });
    mem.objects.set(`recordings/${rec.id}/source.wav`, Buffer.from('x'));
    expect((await alice.delete(`/api/recordings/${rec.id}`).set(H)).status).toBe(204);
    expect(keysOf(rec.id)).toEqual([]);
    expect(existsSync(recordingDir(rec.id))).toBe(false);
  });
});

/* Limites : R2_USER_LIMIT_MB=1 et R2_TOTAL_LIMIT_MB=5 (vitest.config.ts). */
describe('stockage cloud : visibilité, limites et ménage automatique', () => {
  const big = (mb: number) => Buffer.alloc(mb * 1024 * 1024, 1);
  const refreshUsage = () => setBlobStore(mem.store); // la mesure est mise en cache : on l'invalide après avoir modifié les objets à la main
  const importWav = () => alice.post('/api/recordings/import').set(H).attach('file', makeMedia('wav'));
  const failedRec = (title: string, metadata: object = { error: 'perdu', needsReimport: true }) => prisma.recording.create({ data: { userId: aliceId, title, status: 'FAILED', metadata } });

  it('l’utilisateur voit ses fichiers cloud avec leur taille', async () => {
    const rec = await failedRec('Visible');
    mem.objects.set(`recordings/${rec.id}/source.wav`, Buffer.alloc(2048));
    refreshUsage();
    const cloud = (await alice.get('/api/storage').set(H)).body.cloud;
    expect(cloud.enabled).toBe(true);
    expect(cloud.limitBytes).toBe(1024 * 1024);
    expect(cloud.items.find((i: { recordingId: string }) => i.recordingId === rec.id)).toMatchObject({ bytes: 2048, awaitingFile: true, busy: false });
    await alice.delete(`/api/recordings/${rec.id}`).set(H);
  });

  it('au-delà de la limite, les nouveaux imports sont bloqués ; libérer les débloque (l’enregistrement est conservé)', async () => {
    const rec = await failedRec('Gros fichier en attente');
    mem.objects.set(`recordings/${rec.id}/source.wav`, big(2));
    refreshUsage();
    const blocked = await importWav();
    expect(blocked.status).toBe(413);
    expect(blocked.body.error.code).toBe('CLOUD_FULL');
    expect((await post(alice, '/api/recordings', { source: 'MIC_SYSTEM', title: 'Live bloqué' })).status).toBe(413); // le direct aussi

    const freed = await post(alice, '/api/storage/cloud/release', {});
    expect(freed.body.released).toBe(1);
    expect(keysOf(rec.id)).toEqual([]);
    expect(await prisma.recording.count({ where: { id: rec.id } })).toBe(1);

    expect((await importWav()).status).toBe(202);
    await drainQueue();
    await alice.delete(`/api/recordings/${rec.id}`).set(H);
  });

  it('la limite cloud fixée par l’administrateur pour une personne remplace la limite par défaut, pour elle seule', async () => {
    const other = await makeUser('autre-cloud@test.io');
    const rec = await failedRec('Fichier de 2 Mo');
    const rec2 = await prisma.recording.create({ data: { userId: other.id, title: 'Autre personne', status: 'FAILED', metadata: { needsReimport: true } } });
    mem.objects.set(`recordings/${rec.id}/source.wav`, big(2));
    mem.objects.set(`recordings/${rec2.id}/source.wav`, big(2));
    // Par défaut (1 Mo) les deux seraient bloquées ; l'admin relève la limite d'Alice seulement.
    await prisma.user.update({ where: { id: aliceId }, data: { limits: { cloudMb: 3 } } });
    refreshUsage();
    expect((await alice.get('/api/storage').set(H)).body.cloud.limitBytes).toBe(3 * 1024 * 1024);
    expect((await importWav()).status).toBe(202); // 2 Mo < 3 Mo : autorisée
    await drainQueue();
    const otherAgent = await login('autre-cloud@test.io');
    const blocked = await otherAgent.post('/api/recordings/import').set(H).attach('file', makeMedia('wav'));
    expect(blocked.body.error.code).toBe('CLOUD_FULL'); // 2 Mo ≥ 1 Mo : bloquée, la limite d'Alice ne la concerne pas
    // L'admin peut aussi la réduire.
    await prisma.user.update({ where: { id: aliceId }, data: { limits: { cloudMb: 1 } } });
    refreshUsage();
    expect((await importWav()).body.error.code).toBe('CLOUD_FULL');
    await prisma.user.update({ where: { id: aliceId }, data: { limits: {} } });
    await alice.delete(`/api/recordings/${rec.id}`).set(H);
    await prisma.recording.delete({ where: { id: rec2.id } });
    for (const k of [...mem.objects.keys()]) if (k.startsWith('recordings/')) mem.objects.delete(k);
    refreshUsage();
  });

  it('on ne libère jamais la copie d’un traitement en cours', async () => {
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'En pause quota', status: 'QUOTA_WAIT' } });
    await prisma.processingJob.create({ data: { userId: aliceId, recordingId: rec.id, type: 'TRANSCRIBE', status: 'WAITING_QUOTA', runAfter: new Date(Date.now() + 86400e3), payload: { sourcePath: '/inexistant/source.wav' } } });
    mem.objects.set(`recordings/${rec.id}/source.wav`, big(2));
    refreshUsage();
    const r = await post(alice, '/api/storage/cloud/release', {});
    expect(r.body).toMatchObject({ released: 0, skipped: 1 });
    expect(keysOf(rec.id)).toHaveLength(1);
    await prisma.processingJob.deleteMany({ where: { recordingId: rec.id } });
    await alice.delete(`/api/recordings/${rec.id}`).set(H);
  });

  it('quand le bucket entier est plein, les imports de tous sont refusés (503) jusqu’au ménage des copies orphelines', async () => {
    mem.objects.set('recordings/orphelin/source.wav', big(6));
    refreshUsage();
    const blocked = await importWav();
    expect(blocked.status).toBe(503);
    expect(blocked.body.error.code).toBe('CLOUD_SERVICE_FULL');
    expect(await sweepCloud()).toBeGreaterThanOrEqual(1);
    expect(mem.objects.has('recordings/orphelin/source.wav')).toBe(false);
    expect((await importWav()).status).toBe(202);
    await drainQueue();
  });

  it('le ménage supprime l’audio terminé après 7 jours (pas avant), les échecs abandonnés, jamais un traitement en cours ni un échec récent', async () => {
    const done = await prisma.recording.create({ data: { userId: aliceId, title: 'Terminé', status: 'COMPLETED' } });
    const fresh = await failedRec('Échec récent');
    const old = await failedRec('Échec ancien');
    const oldBusy = await failedRec('Ancien mais actif');
    await prisma.processingJob.create({ data: { userId: aliceId, recordingId: oldBusy.id, type: 'TRANSCRIBE', status: 'WAITING_QUOTA', runAfter: new Date(Date.now() + 86400e3), payload: { sourcePath: '/x' } } });
    for (const r of [done, fresh, old, oldBusy]) mem.objects.set(`recordings/${r.id}/source.wav`, Buffer.alloc(10));
    refreshUsage();

    await sweepCloud(); // maintenant : rien ne disparaît, l'audio terminé est conservé 7 jours
    expect(keysOf(done.id)).toHaveLength(1);
    expect(keysOf(fresh.id)).toHaveLength(1);
    expect(keysOf(old.id)).toHaveLength(1);

    await sweepCloud(new Date(Date.now() + 4 * 86400e3)); // dans 4 jours : l'échec abandonné disparaît, l'audio terminé reste
    expect(keysOf(done.id)).toHaveLength(1);
    expect(keysOf(fresh.id)).toEqual([]);
    expect(keysOf(old.id)).toEqual([]);
    expect(keysOf(oldBusy.id)).toHaveLength(1); // son traitement est encore actif

    await sweepCloud(new Date(Date.now() + 8 * 86400e3)); // dans 8 jours : l'audio terminé expire
    expect(keysOf(done.id)).toEqual([]);
    expect(keysOf(oldBusy.id)).toHaveLength(1);

    await prisma.processingJob.deleteMany({ where: { recordingId: oldBusy.id } });
    await prisma.recording.deleteMany({ where: { id: { in: [done.id, fresh.id, old.id, oldBusy.id] } } });
    for (const k of [...mem.objects.keys()]) if (k.startsWith('recordings/')) mem.objects.delete(k);
  });

  it('un fichier inutilisable (PDF corrompu) : la copie cloud est supprimée dès l’échec, sans attendre', async () => {
    const res = await alice.post('/api/recordings/import').set(H).attach('file', Buffer.from('%PDF-1.4 pas vraiment un pdf'), 'casse.pdf');
    const id = res.body.recording.id as string;
    await drainQueue();
    expect(await statusOf(id)).toBe('FAILED');
    expect(mem.puts).toContain(`recordings/${id}/source.pdf`);
    expect(keysOf(id)).toEqual([]);
  });
});
