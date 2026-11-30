import { Prisma, type JobType, type ProcessingJob } from '@prisma/client';
import { env } from '../../config/env.js';
import { HttpError, logger, prisma } from '../../shared/core.js';
import { clearBlocks, QuotaDeferred } from '../ai/limiter.js';
import { removeRecordingBlobs } from '../storage/blob.js';

/** Errors that must not be retried (bad input, lost temp file, quota). */
export class PermanentError extends Error {
  constructor(message: string, public code = 'PERMANENT') {
    super(message);
  }
}

export interface JobContext {
  /** Updates progress; `extra` keys are merged into the job's saved state (kept across retries and quota pauses). */
  progress(percent: number, extra?: Record<string, Prisma.InputJsonValue>): Promise<void>;
  /** Durable memo of expensive intermediate results (e.g. AI notes): a re-run after a quota pause does not pay twice. */
  memo: { get(key: string): string | undefined; set(key: string, value: string): Promise<void> };
}
export type JobHandler = (job: ProcessingJob, ctx: JobContext) => Promise<Prisma.InputJsonValue | void>;

const handlers = new Map<JobType, JobHandler>();
/** Hooks run after a job completes successfully (used for Notion auto-export). Failures are logged, never fatal. */
export const completionListeners: ((job: ProcessingJob) => Promise<void>)[] = [];
export const registerHandler = (type: JobType, fn: JobHandler) => handlers.set(type, fn);

/** Enqueues a job unless an identical one (same type + recording + dedupKey) is already pending. */
export async function enqueue(args: {
  userId: string;
  type: JobType;
  recordingId?: string;
  payload?: Prisma.InputJsonObject;
  dedupKey?: string;
}): Promise<ProcessingJob> {
  const payload = { ...(args.payload ?? {}), ...(args.dedupKey ? { dedupKey: args.dedupKey } : {}) };
  const existing = await prisma.processingJob.findFirst({
    where: {
      userId: args.userId,
      type: args.type,
      recordingId: args.recordingId ?? null,
      status: { in: ['QUEUED', 'RUNNING', 'WAITING_QUOTA'] },
      ...(args.dedupKey ? { payload: { path: ['dedupKey'], equals: args.dedupKey } } : {}),
    },
  });
  if (existing) return existing;
  const job = await prisma.processingJob.create({
    data: { userId: args.userId, type: args.type, recordingId: args.recordingId, payload },
  });
  kick();
  return job;
}

let running = 0;
let timer: NodeJS.Timeout | undefined;
let stopped = false;

/** SQL expression for "this instant" as a UTC `timestamp` - the representation Prisma uses for DateTime columns. */
const utc = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

async function claim(): Promise<ProcessingJob | null> {
  // Columns are `timestamp without time zone` holding UTC. Comparing them with now() or with a timestamptz parameter makes
  // PostgreSQL reinterpret them in the *session* time zone (a Europe/Paris database would fire delayed jobs an hour early),
  // so the comparison is done explicitly in UTC.
  const now = new Date();
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "ProcessingJob" SET status = 'RUNNING', "lockedAt" = ${utc(now)}, attempts = attempts + 1, "updatedAt" = ${utc(now)}
    WHERE id = (
      SELECT id FROM "ProcessingJob"
      WHERE status IN ('QUEUED', 'WAITING_QUOTA') AND "runAfter" <= ${utc(now)}
      ORDER BY "createdAt" FOR UPDATE SKIP LOCKED LIMIT 1
    ) RETURNING id`;
  const id = rows[0]?.id;
  return id ? prisma.processingJob.findUnique({ where: { id } }) : null;
}

async function execute(job: ProcessingJob) {
  const handler = handlers.get(job.type);
  const state: Record<string, Prisma.InputJsonValue> = { ...((job.result as Record<string, Prisma.InputJsonValue> | null) ?? {}) };
  const memo: Record<string, string> = { ...((state.memo as Record<string, string> | undefined) ?? {}) };
  const ctx: JobContext = {
    progress: async (percent, extra) => {
      Object.assign(state, extra ?? {});
      await prisma.processingJob.update({
        where: { id: job.id },
        data: { progress: Math.min(99, Math.max(0, Math.round(percent))), lockedAt: new Date(), result: { ...state, memo } },
      });
    },
    memo: {
      get: (k) => memo[k],
      set: async (k, v) => {
        memo[k] = v;
        await prisma.processingJob.update({ where: { id: job.id }, data: { lockedAt: new Date(), result: { ...state, memo } } });
      },
    },
  };
  try {
    if (!handler) throw new PermanentError(`Aucun gestionnaire pour ${job.type}`);
    const result = await handler(job, ctx);
    await prisma.processingJob.update({
      where: { id: job.id },
      data: { status: 'COMPLETED', progress: 100, lockedAt: null, error: null, ...(result ? { result } : {}) },
    });
    for (const fn of completionListeners) await fn(job).catch((e) => logger.warn({ err: (e as Error).message }, 'completion listener failed'));
  } catch (e) {
    if (e instanceof QuotaDeferred) {
      // Provider quota window is closed: pause until it reopens. Not a failure, no retry consumed, saved progress kept.
      logger.info({ jobId: job.id, type: job.type, until: e.until.toISOString(), reason: e.reason }, 'job paused for AI quota');
      // One transaction: the job and its recording always change state together (no half-paused state is ever visible).
      const pauseJob = prisma.processingJob.update({
        where: { id: job.id },
        data: { status: 'WAITING_QUOTA', lockedAt: null, error: e.message, runAfter: e.until, attempts: { decrement: 1 }, result: { ...state, memo } },
      });
      if (job.type === 'TRANSCRIBE' && job.recordingId) {
        await prisma.$transaction([
          prisma.recording.update({ where: { id: job.recordingId }, data: { status: 'QUOTA_WAIT', metadata: { resumeAt: e.until.toISOString(), quotaReason: e.reason, quotaModel: e.model ?? null } } }),
          pauseJob,
        ]);
      } else await pauseJob;
      return;
    }
    const permanent = e instanceof PermanentError || (e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429);
    const message = e instanceof Error ? e.message : 'Erreur inconnue';
    const exhausted = job.attempts >= job.maxAttempts;
    logger.warn({ jobId: job.id, type: job.type, permanent, attempts: job.attempts, code: (e as { code?: string }).code }, 'job failed');
    if (permanent || exhausted) {
      await prisma.processingJob.update({ where: { id: job.id }, data: { status: 'FAILED', lockedAt: null, error: message } });
      await onJobFailed(job, message, (e as { code?: string }).code);
    } else {
      const backoffMs = Math.min(5 * 60_000, 10_000 * 2 ** (job.attempts - 1));
      await prisma.processingJob.update({
        where: { id: job.id },
        data: { status: 'QUEUED', lockedAt: null, error: message, runAfter: new Date(Date.now() + backoffMs) },
      });
    }
  }
}

async function onJobFailed(job: ProcessingJob, message: string, code?: string) {
  if ((job.type === 'TRANSCRIBE' || job.type === 'NOTION_IMPORT') && job.recordingId) {
    const fileLost = code === 'FILE_LOST';
    // Fichier inutilisable (illisible, sans piste audio, trop gros) : relancer ne servirait à rien, la copie cloud est supprimée tout de suite.
    if (code && ['BAD_MEDIA', 'NO_AUDIO', 'NO_TEXT', 'TOO_LARGE'].includes(code)) await removeRecordingBlobs(job.recordingId);
    // Fichier perdu : ce n'est pas un échec définitif, l'enregistrement attend le fichier. Les segments déjà transcrits sont conservés.
    const keptSec = fileLost ? (await prisma.transcriptSegment.aggregate({ where: { recordingId: job.recordingId }, _max: { endSec: true } }))._max.endSec ?? 0 : 0;
    await prisma.recording.update({
      where: { id: job.recordingId },
      data: { status: 'FAILED', metadata: { error: message, needsReimport: fileLost, ...(keptSec > 0 ? { keptSec: Math.round(keptSec) } : {}) } },
    });
  }
}

async function tick() {
  if (stopped) return;
  try {
    while (running < env.MAX_CONCURRENT_JOBS) {
      const job = await claim();
      if (!job) break;
      running++;
      void execute(job).catch((e) => logger.error({ jobId: job.id, err: (e as Error).message }, 'job bookkeeping failed')).finally(() => {
        running--;
        kick();
      });
    }
  } catch (e) {
    logger.error({ err: (e as Error).message }, 'queue tick failed');
  }
}

/**
 * Poll loop. Busy: every 3 s. Idle: every 15 s, so an idle app lets the (free, auto-suspending) database sleep.
 * New work never waits for the next poll: enqueue / retry / resume call kick() directly.
 */
function schedule() {
  if (stopped) return;
  timer = setTimeout(() => void tick().finally(schedule), running > 0 ? 3000 : 15_000);
}

/** Runs a paused (quota) job as soon as possible, e.g. when the user clicks "Reprendre". */
export async function resumeNow(jobId: string) {
  clearBlocks();
  await prisma.processingJob.updateMany({ where: { id: jobId, status: 'WAITING_QUOTA' }, data: { runAfter: new Date() } });
  kick();
}

export function kick() {
  setImmediate(() => void tick());
}

/**
 * Boot-time recovery: on a single instance any job still RUNNING was interrupted by a restart.
 * They go back to the queue; handlers resume from their saved progress when the data still exists.
 */
export async function startWorker() {
  stopped = false;
  await prisma.processingJob.updateMany({ where: { status: 'RUNNING' }, data: { status: 'QUEUED', lockedAt: null } });
  schedule();
  kick();
}

export async function stopWorker() {
  stopped = true;
  if (timer) clearTimeout(timer);
  const deadline = Date.now() + 10_000;
  while (running > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
}

/** Test helper: waits until no job is queued/running. */
export async function drainQueue(timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    kick();
    // A paused job whose resume time has come counts as pending; one still waiting for its window does not.
    const pending = await prisma.processingJob.count({ where: { OR: [{ status: { in: ['QUEUED', 'RUNNING'] } }, { status: 'WAITING_QUOTA', runAfter: { lte: new Date() } }] } });
    if (pending === 0) return;
    if (Date.now() > end) throw new Error('Queue drain timeout');
    await new Promise((r) => setTimeout(r, 100));
  }
}
