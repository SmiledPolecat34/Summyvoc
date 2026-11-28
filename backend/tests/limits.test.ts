import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drainQueue, fetchLog, installNetworkStubs, login, makeUser, post, prisma, resetDb, startWorker, stopWorker } from './helpers.js';
import { env } from '../src/config/env.js';

/** A 1h+ recording must never produce an AI request above the provider's per-request limit (HTTP 413 on free tiers). */
let agent: Awaited<ReturnType<typeof login>>;
let recId: string;

beforeAll(async () => {
  installNetworkStubs();
  await resetDb();
  const u = await makeUser('long@test.io');
  agent = await login('long@test.io');
  const rec = await prisma.recording.create({ data: { userId: u.id, title: 'Très longue', status: 'COMPLETED', language: 'fr', durationSec: 4080 } });
  recId = rec.id;
  const text = 'Phrase de test assez longue pour simuler une vraie conversation de plusieurs personnes. '.repeat(3);
  await prisma.transcriptSegment.createMany({ data: Array.from({ length: 500 }, (_, i) => ({ recordingId: rec.id, position: i, startSec: i * 8, endSec: i * 8 + 8, text, searchText: text.toLowerCase() })) });
  await startWorker();
});
afterAll(async () => {
  await stopWorker();
  vi.unstubAllGlobals();
});

const chatBodies = () => fetchLog.filter((f) => f.url.includes('chat/completions')).map((f) => f.body as { messages: { content: string }[]; max_tokens?: number });
const userChars = (b: { messages: { content: string }[] }) => b.messages.map((m) => m.content).join('').length;

describe('taille des requêtes IA', () => {
  it('compte rendu d’un très long enregistrement : map-reduce, chaque requête reste sous la limite', async () => {
    expect((await post(agent, `/api/recordings/${recId}/documents/generate`, { type: 'SUMMARY' })).status).toBe(202);
    await drainQueue(60_000);
    const bodies = chatBodies();
    expect(bodies.length).toBeGreaterThan(4); // several map calls + reduce + final
    for (const b of bodies) {
      expect(userChars(b)).toBeLessThan(env.AI_MAX_INPUT_CHARS + 4000); // + system prompt
      expect(b.max_tokens ?? 4096).toBeLessThanOrEqual(3500);
    }
    expect((await prisma.document.count({ where: { recordingId: recId } }))).toBe(1);
  });

  it('quiz, flashcards et chat : contexte borné', async () => {
    fetchLog.length = 0;
    await post(agent, '/api/quizzes/generate', { recordingIds: [recId] });
    await post(agent, `/api/recordings/${recId}/flashcards/generate`, {});
    await drainQueue(30_000);
    await post(agent, '/api/chat/send', { recordingIds: [recId], message: 'phrase conversation' }).buffer(true).parse((r, cb) => { r.on('data', () => undefined); r.on('end', () => cb(null, '')); });
    await drainQueue(60_000); // a job may still be sleeping briefly for a quota window
    const bodies = chatBodies();
    // With 8k tokens/min, a quiz and a chat in the same minute may legitimately be paused: what matters is that nothing FAILED
    // and every request that was actually sent stayed within the size budget.
    const jobs = await prisma.processingJob.findMany({ select: { status: true } });
    expect(jobs.map((j) => j.status).filter((s) => s === 'FAILED' || s === 'CANCELED')).toEqual([]); // paused or running is fine, failed is not
    expect(bodies.length).toBeGreaterThanOrEqual(2);
    for (const b of bodies) {
      expect(userChars(b)).toBeLessThan(env.AI_MAX_INPUT_CHARS + 4000);
      expect(b.max_tokens ?? 4096).toBeLessThanOrEqual(3500);
    }
  });
});
