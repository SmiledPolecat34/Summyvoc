import type { JobType, Prisma, ProcessingJob } from '@prisma/client';
import { env } from '../../config/env.js';
import { HttpError, logger, prisma } from '../../shared/core.js';

/** Errors that must not be retried (bad input, lost temp file, quota). */
export class PermanentError extends Error {
  constructor(message: string, public code = 'PERMANENT') {
    super(message);
  }
}

export interface JobContext {
  progress(percent: number, result?: Prisma.InputJsonValue): Promise<void>;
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
      status: { in: ['QUEUED', 'RUNNING'] },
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

async function claim(): Promise<ProcessingJob | null> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "ProcessingJob" SET status = 'RUNNING', "lockedAt" = now(), attempts = attempts + 1, "updatedAt" = now()
    WHERE id = (
      SELECT id FROM "ProcessingJob"
      WHERE status = 'QUEUED' AND "runAfter" <= now()
      ORDER BY "createdAt" FOR UPDATE SKIP LOCKED LIMIT 1
    ) RETURNING id`;
  const id = rows[0]?.id;
  return id ? prisma.processingJob.findUnique({ where: { id } }) : null;
}

async function execute(job: ProcessingJob) {
  const handler = handlers.get(job.type);
  const ctx: JobContext = {
    progress: async (percent, result) => {
      await prisma.processingJob.update({
        where: { id: job.id },
        data: { progress: Math.min(99, Math.max(0, Math.round(percent))), lockedAt: new Date(), ...(result ? { result } : {}) },
      });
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
  if (job.type === 'TRANSCRIBE' && job.recordingId) {
    await prisma.recording.update({
      where: { id: job.recordingId },
      data: { status: 'FAILED', metadata: { error: message, needsReimport: code === 'FILE_LOST' } },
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
      void execute(job).finally(() => {
        running--;
        kick();
      });
    }
  } catch (e) {
    logger.error({ err: (e as Error).message }, 'queue tick failed');
  }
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
  timer = setInterval(() => void tick(), 3000);
  kick();
}

export async function stopWorker() {
  stopped = true;
  if (timer) clearInterval(timer);
  const deadline = Date.now() + 10_000;
  while (running > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
}

/** Test helper: waits until no job is queued/running. */
export async function drainQueue(timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    kick();
    const pending = await prisma.processingJob.count({ where: { status: { in: ['QUEUED', 'RUNNING'] } } });
    if (pending === 0) return;
    if (Date.now() > end) throw new Error('Queue drain timeout');
    await new Promise((r) => setTimeout(r, 100));
  }
}
