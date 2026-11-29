import { Router } from 'express';
import { z } from 'zod';
import { conflict, h, notFound, parse, prisma } from '../../shared/core.js';
import { requireAuth } from '../auth/auth.js';
import { resumeNow } from './queue.js';
import { retryFailedJob } from './retry.js';

export const jobsRouter = Router();
jobsRouter.use(requireAuth);

const include = { recording: { select: { id: true, title: true, status: true } } } as const;

/** The user's own processing history (newest first), for the "Traitements" page and the dashboard. */
jobsRouter.get(
  '/jobs',
  h(async (req, res) => {
    const { limit, active } = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), active: z.enum(['true']).optional() }), req.query);
    const jobs = await prisma.processingJob.findMany({
      where: { userId: req.user!.id, ...(active ? { status: { in: ['QUEUED', 'RUNNING', 'WAITING_QUOTA'] } } : {}) },
      orderBy: { createdAt: 'desc' }, take: limit, omit: { payload: true }, include,
    });
    res.json({ jobs });
  }),
);

/** Live detail of one job (owner only): status, progress, current step, pause reason/resume time, error, attempts. */
jobsRouter.get(
  '/jobs/:id',
  h(async (req, res) => {
    const job = await prisma.processingJob.findFirst({ where: { id: String(req.params.id), userId: req.user!.id }, omit: { payload: true }, include });
    if (!job) throw notFound();
    res.json({ job });
  }),
);

jobsRouter.post(
  '/jobs/:id/resume',
  h(async (req, res) => {
    const job = await prisma.processingJob.findFirst({ where: { id: String(req.params.id), userId: req.user!.id } });
    if (!job) throw notFound();
    if (job.status !== 'WAITING_QUOTA') throw conflict('Ce traitement n’est pas en pause quota');
    await resumeNow(job.id);
    res.status(202).json({ ok: true });
  }),
);

jobsRouter.post(
  '/jobs/:id/retry',
  h(async (req, res) => {
    const job = await prisma.processingJob.findFirst({ where: { id: String(req.params.id), userId: req.user!.id } });
    if (!job) throw notFound();
    if (job.status !== 'FAILED') throw conflict('Seuls les traitements en échec peuvent être relancés');
    res.status(202).json({ job: await retryFailedJob(req.user!.id, job) });
  }),
);
