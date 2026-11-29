import { beforeAll, describe, expect, it } from 'vitest';
import { login, makeUser, post, prisma, resetDb } from './helpers.js';

let agent: Awaited<ReturnType<typeof login>>;
let other: Awaited<ReturnType<typeof login>>;
let userId: string;
let bigId: string;
let smallId: string;

beforeAll(async () => {
  await resetDb();
  const u = await makeUser('stock@test.io', 'USER', { limits: { storageMb: 1 } });
  userId = u.id;
  await makeUser('autre@test.io');
  agent = await login('stock@test.io');
  other = await login('autre@test.io');
  const big = await prisma.recording.create({ data: { userId, title: 'Gros', status: 'COMPLETED', durationSec: 600 } });
  const small = await prisma.recording.create({ data: { userId, title: 'Petit', status: 'COMPLETED', durationSec: 60 } });
  bigId = big.id;
  smallId = small.id;
  const text = 'a'.repeat(1000);
  await prisma.transcriptSegment.createMany({ data: Array.from({ length: 50 }, (_, i) => ({ recordingId: big.id, position: i, startSec: i, endSec: i + 1, text, searchText: text })) });
  await prisma.transcriptSegment.create({ data: { recordingId: small.id, position: 0, startSec: 0, endSec: 1, text: 'court', searchText: 'court' } });
  const doc = await prisma.document.create({ data: { recordingId: big.id, userId, type: 'SUMMARY', title: 'CR', contentMd: 'b'.repeat(2000), version: 3 } });
  await prisma.documentVersion.createMany({ data: [1, 2, 3].map((v) => ({ documentId: doc.id, version: v, contentMd: 'c'.repeat(500), source: 'GENERATED' as const })) });
});

describe('stockage', () => {
  it('résumé : quota, utilisé, restant et répartition', async () => {
    const r = await agent.get('/api/storage/summary');
    expect(r.status).toBe(200);
    expect(r.body.quotaBytes).toBe(1024 * 1024);
    expect(r.body.usedBytes).toBeGreaterThan(50_000);
    expect(r.body.remainingBytes).toBe(r.body.quotaBytes - r.body.usedBytes);
    expect(r.body.breakdown.transcripts).toBeGreaterThan(50_000);
    expect(r.body.breakdown.documents).toBeGreaterThan(3_000);
  });

  it('liste les enregistrements du plus volumineux au plus petit', async () => {
    const r = await agent.get('/api/storage');
    expect(r.status).toBe(200);
    expect(r.body.recordings.map((x: { id: string }) => x.id)).toEqual([bigId, smallId]);
    expect(r.body.recordings[0].totalBytes).toBeGreaterThan(r.body.recordings[1].totalBytes);
  });

  it('purge de l’historique : garde la version actuelle', async () => {
    const before = (await agent.get('/api/storage/summary')).body.usedBytes;
    const r = await post(agent, '/api/storage/purge', { what: 'versions' });
    expect(r.status).toBe(200);
    expect(r.body.usedBytes).toBeLessThan(before);
    expect(await prisma.documentVersion.count({ where: { document: { userId } } })).toBe(1);
  });

  it('ne supprime pas les enregistrements des autres utilisateurs', async () => {
    const r = await post(other, '/api/storage/recordings/delete', { ids: [bigId] });
    expect(r.status).toBe(200);
    expect(r.body.deleted).toBe(0);
    expect(await prisma.recording.count({ where: { id: bigId } })).toBe(1);
  });

  it('quota plein : création refusée, puis possible après suppression', async () => {
    await prisma.user.update({ where: { id: userId }, data: { limits: { storageMb: 0 } } });
    const full = await post(agent, '/api/recordings', { source: 'MICROPHONE' });
    expect(full.status).toBe(413);
    expect(full.body.error.code).toBe('STORAGE_FULL');
    await prisma.user.update({ where: { id: userId }, data: { limits: { storageMb: 1 } } });
    const del = await post(agent, '/api/storage/recordings/delete', { ids: [bigId, smallId] });
    expect(del.body.deleted).toBe(2);
    expect(del.body.usedBytes).toBe(0);
    expect((await post(agent, '/api/recordings', { source: 'MICROPHONE' })).status).toBe(201);
  });
});
