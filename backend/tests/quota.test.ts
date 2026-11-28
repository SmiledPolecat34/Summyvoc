import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addResponder, app, clearResponders, drainQueue, fetchLog, H, installNetworkStubs, login, makeMedia, makeUser, post, prisma,
  resetDb, startWorker, stopWorker,
} from './helpers.js';
import { parseDuration, parseLimitKind, parseTryAgain, resetLimiterState, waitFor, WINDOWS } from '../src/modules/ai/limiter.js';

type A = Awaited<ReturnType<typeof login>>;
let alice: A;
let aliceId: string;

const TURBO = 'whisper-large-v3-turbo';
const V3 = 'whisper-large-v3';
const transcriptionCalls = () => fetchLog.filter((f) => f.url.includes('audio/transcriptions'));
const modelOf = (f: { body?: unknown }) => (f.body as FormData).get('model');
const importFile = (agent: A, path: string, title: string) => agent.post('/api/recordings/import').set(H).attach('file', path).field('title', title);
const rate429 = (retryAfter: number, msg: string) => new Response(JSON.stringify({ error: { message: msg, type: 'tokens', code: 'rate_limit_exceeded' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': String(retryAfter) } });
let ghostId: string;
/** Usage by *someone else* (or outside Summyvoc) that still counts against the shared provider quota. */
const seedAudio = (model: string, seconds: number, minutesAgo = 5) => prisma.usageLog.create({ data: { userId: ghostId, kind: 'transcription', model, audioSeconds: seconds, createdAt: new Date(Date.now() - minutesAgo * 60_000) } });

beforeAll(async () => {
  installNetworkStubs();
  await resetDb();
  const u = await makeUser('alice@quota.test');
  aliceId = u.id;
  ghostId = (await makeUser('ghost@quota.test')).id;
  alice = await login('alice@quota.test');
  await startWorker();
});
afterAll(async () => {
  await stopWorker();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  await drainQueue(30_000); // let anything left by the previous test finish before wiping state
  clearResponders();
  resetLimiterState();
  await prisma.processingJob.deleteMany();
  await prisma.recording.deleteMany();
  await prisma.usageLog.deleteMany();
  await prisma.providerRateInfo.deleteMany();
});

describe('analyse des réponses du fournisseur', () => {
  it('lit les durées et le délai de reprise', () => {
    expect(parseDuration('2m59.56s')).toBe(179_560);
    expect(parseDuration('7.66s')).toBe(7_660);
    expect(parseDuration('1h2m3s')).toBe(3_723_000);
    expect(parseDuration('120ms')).toBe(120);
    expect(parseDuration('12')).toBe(12_000);
    expect(parseDuration('n/a')).toBeUndefined();
    expect(parseTryAgain('Rate limit reached for model `whisper-large-v3-turbo` ... Please try again in 12m34.5s. Need more tokens?')).toBe(754_500);
    expect(parseTryAgain('Please try again in 800ms.')).toBe(800);
    expect(parseTryAgain('nothing')).toBeUndefined();
    expect(parseLimitKind('Rate limit reached ... on seconds of audio per hour (ASPH): Limit 7200')).toBe('secondes d’audio par heure');
    expect(parseLimitKind('... tokens per minute (TPM): Limit 8000')).toBe('jetons par minute');
  });

  it('calcule le moment où une fenêtre glissante se rouvre', () => {
    const now = 1_000_000_000;
    const hour = WINDOWS.find((w) => w.key === 'audioPerHour')!;
    const ev = [{ at: now - 50 * 60_000, requests: 1, tokens: 0, audio: 5000 }, { at: now - 10 * 60_000, requests: 1, tokens: 0, audio: 1000 }];
    expect(waitFor(ev, hour, 7200, 1000, now)).toBe(0); // 6000 + 1000 fits
    expect(waitFor(ev, hour, 7200, 2000, now)).toBe(10 * 60_000); // needs the 5000 to leave: 50 min + 10 min = at +60 min
    expect(waitFor(ev, hour, 7200, 8000, now)).toBe(Infinity); // can never fit
  });
});

describe('transcription et quotas', () => {
  it('429 avec Retry-After long : pause (quota atteint), jamais un échec définitif ; reprise sans refaire les segments déjà traités', async () => {
    let call = 0;
    let blockAll = false;
    addResponder((url) => {
      if (!url.includes('audio/transcriptions')) return undefined;
      call++;
      if (blockAll || call >= 2) return rate429(3600, 'Rate limit reached for model `whisper` on seconds of audio per hour (ASPH): Limit 7200, Used 7100. Please try again in 58m0s.');
      return undefined; // 1st piece succeeds on the real stub
    });
    // 6 minutes => 2 pieces (240 s + 120 s)
    const imp = await importFile(alice, makeMedia('mp3', 360), 'Deux morceaux');
    const id = imp.body.recording.id as string;
    await drainQueue();
    const rec = await prisma.recording.findUniqueOrThrow({ where: { id } });
    expect(rec.status).toBe('QUOTA_WAIT');
    expect((rec.metadata as { resumeAt?: string }).resumeAt).toBeTruthy();
    const resumeAt = new Date((rec.metadata as { resumeAt: string }).resumeAt).getTime();
    expect(resumeAt - Date.now()).toBeGreaterThan(50 * 60_000);
    const job = await prisma.processingJob.findFirstOrThrow({ where: { recordingId: id } });
    expect(job.status).toBe('WAITING_QUOTA');
    expect(job.attempts).toBe(0); // a quota pause does not consume a retry
    expect((job.result as { donePieces: number }).donePieces).toBe(1);
    expect(await prisma.transcriptSegment.count({ where: { recordingId: id } })).toBe(2); // piece 1 is saved
    const info = await prisma.providerRateInfo.findMany();
    expect(info.some((i) => i.lastLimitHit === 'secondes d’audio par heure' && (i.lastError ?? '').includes('Used 7100'))).toBe(true); // real provider message kept

    // The window reopens: "Relancer" clears the pause and resumes.
    clearResponders();
    const callsBefore = transcriptionCalls().length;
    const r = await post(alice, `/api/recordings/${id}/retry`);
    expect(r.status).toBe(202);
    await drainQueue();
    expect((await prisma.recording.findUniqueOrThrow({ where: { id } })).status).toBe('COMPLETED');
    expect(transcriptionCalls().length - callsBefore).toBe(1); // only the missing piece was sent
    const segs = await prisma.transcriptSegment.findMany({ where: { recordingId: id }, orderBy: { position: 'asc' } });
    expect(segs).toHaveLength(4);
    expect(segs[2]!.startSec).toBeGreaterThanOrEqual(239.9); // second piece rebased on the original timeline
  }, 120_000);

  it('limitation préventive : quota local épuisé sur tous les modèles → aucun appel au fournisseur, pause avec délai estimé', async () => {
    await seedAudio(TURBO, 7000, 20); // limit 7200 * 0.85 margin = 6120
    await seedAudio(V3, 7000, 20);
    const imp = await importFile(alice, makeMedia('wav'), 'Bloqué par la marge');
    await drainQueue();
    expect(transcriptionCalls()).toHaveLength(0);
    const rec = await prisma.recording.findUniqueOrThrow({ where: { id: imp.body.recording.id } });
    expect(rec.status).toBe('QUOTA_WAIT');
    const resumeIn = new Date((rec.metadata as { resumeAt: string }).resumeAt).getTime() - Date.now();
    expect(resumeIn).toBeGreaterThan(35 * 60_000); // usage seeded 20 min ago leaves the 1 h window in ~40 min
    expect(resumeIn).toBeLessThan(45 * 60_000);
    expect((rec.metadata as { quotaReason?: string }).quotaReason).toMatch(/Audio \/ heure/);
    // Regression: a delayed job must stay paused (timestamps are UTC, the DB session may be in another time zone).
    await new Promise((r) => setTimeout(r, 3500)); // longer than the worker poll interval
    const job = await prisma.processingJob.findFirstOrThrow({ where: { recordingId: rec.id } });
    expect(job.status).toBe('WAITING_QUOTA');
    expect(job.attempts).toBe(0);
  });

  it('bascule sur le modèle de repli quand le modèle principal est saturé (quotas propres à chaque modèle)', async () => {
    await seedAudio(TURBO, 7000, 5);
    const imp = await importFile(alice, makeMedia('wav'), 'Repli');
    await drainQueue();
    expect((await prisma.recording.findUniqueOrThrow({ where: { id: imp.body.recording.id } })).status).toBe('COMPLETED');
    const models = transcriptionCalls().map(modelOf);
    expect(models[0]).toBe(V3); // the saturated primary model is never tried
    expect(models).not.toContain(TURBO);
    expect(await prisma.usageLog.count({ where: { model: V3, kind: 'transcription' } })).toBe(1);
  });

  it('429 du fournisseur sur le modèle principal : bascule immédiate sur le repli, puis succès', async () => {
    addResponder((url, init) => (url.includes('audio/transcriptions') && (init.body as FormData).get('model') === TURBO ? rate429(30, 'Please try again in 30s') : undefined));
    const imp = await importFile(alice, makeMedia('wav'), 'Repli sur 429');
    await drainQueue();
    expect((await prisma.recording.findUniqueOrThrow({ where: { id: imp.body.recording.id } })).status).toBe('COMPLETED');
    expect(transcriptionCalls().map(modelOf)).toEqual([TURBO, V3]);
  });

  it('cinq utilisateurs simultanés : tout se termine, dans la marge de sécurité', async () => {
    const agents: A[] = [alice];
    for (let i = 1; i < 5; i++) {
      await makeUser(`u${i}@quota.test`);
      agents.push(await login(`u${i}@quota.test`));
    }
    const media = makeMedia('wav');
    const imports = await Promise.all(agents.map((a, i) => importFile(a, media, `Simultané ${i}`)));
    expect(imports.every((r) => r.status === 202)).toBe(true);
    await drainQueue(60_000);
    const recs = await prisma.recording.findMany();
    expect(recs.map((r) => r.status)).toEqual(Array(5).fill('COMPLETED'));
    expect(transcriptionCalls()).toHaveLength(5); // no duplicate / wasted request
    const perMinute = await prisma.usageLog.count({ where: { kind: 'transcription', createdAt: { gt: new Date(Date.now() - 60_000) } } });
    expect(perMinute).toBeLessThanOrEqual(Math.floor(20 * 0.85)); // 17 requests/min at most
  }, 120_000);
});

describe('relance manuelle', () => {
  it('relance une transcription en échec depuis le premier morceau manquant ; refuse proprement si le fichier a disparu', async () => {
    const imp = await importFile(alice, makeMedia('wav'), 'À relancer');
    const id = imp.body.recording.id as string;
    await drainQueue();
    expect((await post(alice, `/api/recordings/${id}/retry`)).status).toBe(409); // completed: nothing to retry

    // simulate a definitive failure whose temporary file is gone
    await prisma.recording.update({ where: { id }, data: { status: 'FAILED', metadata: { error: 'x' } } });
    const gone = await post(alice, `/api/recordings/${id}/retry`);
    expect(gone.status).toBe(409);
    expect(gone.body.error.code).toBe('FILE_LOST');
  });
});

describe('tableau de bord des quotas', () => {
  it('distingue les valeurs mesurées par le fournisseur des estimations calculées', async () => {
    await seedAudio(TURBO, 600, 5);
    let q = (await alice.get('/api/ai/quotas')).body;
    const turbo = q.models.find((m: { model: string }) => m.model === TURBO);
    const hour = turbo.windows.find((w: { key: string }) => w.key === 'audioPerHour');
    expect(hour).toMatchObject({ limit: 7200, safeLimit: 6120, used: 600, remaining: 6600, source: 'estimate' });
    expect(turbo.reported).toBeNull(); // nothing measured yet
    expect(turbo.availableNow).toBe(true);
    expect(q.models.some((m: { model: string; role: string }) => m.model === V3 && m.role === 'fallback')).toBe(true);
    expect(q.models.some((m: { kind: string }) => m.kind === 'llm')).toBe(true);

    // a provider response carrying rate-limit headers becomes a *measured* value
    addResponder((url) => (url.includes('chat/completions') ? new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200, headers: { 'content-type': 'application/json', 'x-ratelimit-limit-requests': '1000', 'x-ratelimit-remaining-requests': '987', 'x-ratelimit-limit-tokens': '8000', 'x-ratelimit-remaining-tokens': '7400', 'x-ratelimit-reset-tokens': '4.5s' } }) : undefined));
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'x', status: 'COMPLETED' } });
    await prisma.transcriptSegment.create({ data: { recordingId: rec.id, position: 0, startSec: 0, endSec: 2, text: 'bonjour', searchText: 'bonjour' } });
    await post(alice, `/api/recordings/${rec.id}/documents/generate`, { type: 'SUMMARY' });
    await drainQueue();
    q = (await alice.get('/api/ai/quotas')).body;
    const llm = q.models.find((m: { kind: string; role: string }) => m.kind === 'llm' && m.role === 'primary');
    expect(llm.reported).toMatchObject({ limitRequestsDay: 1000, remainingRequestsDay: 987, limitTokensMinute: 8000, remainingTokensMinute: 7400 });
    expect(q.queue).toMatchObject({ queued: 0, running: 0 });
    expect((await prisma.providerRateInfo.count())).toBeGreaterThan(0);
  });

  it('exige d’être connecté', async () => {
    expect((await request(app).get('/api/ai/quotas')).status).toBe(401);
  });
});

describe('génération longue : reprise sans repayer les étapes déjà faites', () => {
  it('le quota se ferme en cours de map-reduce : pause, puis reprise qui réutilise les notes déjà produites', async () => {
    const rec = await prisma.recording.create({ data: { userId: aliceId, title: 'Longue', status: 'COMPLETED', language: 'fr' } });
    const text = 'Phrase de test assez longue pour simuler une vraie conversation de plusieurs personnes. '.repeat(3);
    await prisma.transcriptSegment.createMany({ data: Array.from({ length: 220 }, (_, i) => ({ recordingId: rec.id, position: i, startSec: i * 8, endSec: i * 8 + 8, text: `${text} n°${i}`, searchText: `${text} n°${i}`.toLowerCase() })) });

    let chatCalls = 0;
    let closed = false;
    addResponder((url) => {
      if (!url.includes('chat/completions')) return undefined;
      chatCalls++;
      return closed && chatCalls > 4 ? rate429(3600, 'Rate limit reached on tokens per minute (TPM): Limit 8000. Please try again in 59m0s.') : undefined;
    });
    closed = true; // the quota window closes after the 4th call
    await post(alice, `/api/recordings/${rec.id}/documents/generate`, { type: 'SUMMARY' });
    await drainQueue();
    const job = await prisma.processingJob.findFirstOrThrow({ where: { recordingId: rec.id, type: 'GENERATE_DOCUMENT' } });
    expect(job.status).toBe('WAITING_QUOTA');
    const memoKeys = Object.keys(((job.result as { memo?: Record<string, string> } | null)?.memo) ?? {});
    expect(memoKeys.length).toBeGreaterThanOrEqual(3); // the notes already produced are saved

    // reopen: resume must not re-send the chunks that already have notes
    closed = false;
    const sentBefore = fetchLog.filter((f) => f.url.includes('chat/completions')).map((f) => JSON.stringify(f.body));
    const { resumeNow } = await import('../src/modules/jobs/queue.js');
    await resumeNow(job.id);
    await drainQueue(60_000);
    expect((await prisma.processingJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('COMPLETED');
    expect(await prisma.document.count({ where: { recordingId: rec.id } })).toBe(1);
    const sentAfter = fetchLog.filter((f) => f.url.includes('chat/completions')).map((f) => JSON.stringify(f.body)).slice(sentBefore.length);
    const mapPrompts = (arr: string[]) => arr.filter((b) => b.includes('notes factuelles'));
    const already = new Set(mapPrompts(sentBefore.slice(0, 4)).map((b) => (JSON.parse(b) as { messages: { content: string }[] }).messages[1]!.content));
    for (const b of mapPrompts(sentAfter)) expect(already.has((JSON.parse(b) as { messages: { content: string }[] }).messages[1]!.content)).toBe(false);
  }, 120_000);
});
