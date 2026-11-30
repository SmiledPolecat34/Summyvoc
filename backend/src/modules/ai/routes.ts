import { Router } from 'express';
import { env } from '../../config/env.js';
import { h, prisma } from '../../shared/core.js';
import { requireAuth } from '../auth/auth.js';
import { groqKeys } from './keys.js';
import { snapshot } from './limiter.js';

export const aiRouter = Router();
aiRouter.use(requireAuth);

/**
 * Shared quota dashboard. `windows[].source = "estimate"`: computed from Summyvoc's own usage log (it cannot see usage of the
 * same API key elsewhere). `reported`: figures the provider itself returned in its last response (measured).
 */
aiRouter.get(
  '/ai/quotas',
  h(async (_req, res) => {
    const [models, byStatus, nextResume] = await Promise.all([
      snapshot(),
      prisma.processingJob.groupBy({ by: ['status'], where: { status: { in: ['QUEUED', 'RUNNING', 'WAITING_QUOTA'] } }, _count: true }),
      prisma.processingJob.findFirst({ where: { status: 'WAITING_QUOTA' }, orderBy: { runAfter: 'asc' }, select: { runAfter: true } }),
    ]);
    const count = (s: string) => byStatus.find((b) => b.status === s)?._count ?? 0;
    res.json({
      // Nombre de clés : le quota affiché est déjà la SOMME des quotas de chaque clé. Jamais la clé elle-même (ni son empreinte).
      keys: { count: groqKeys().length, labels: groqKeys().map((k) => k.label) },
      margin: env.AI_LIMIT_MARGIN,
      segmentSeconds: env.AUDIO_SEGMENT_SECONDS,
      models,
      queue: { queued: count('QUEUED'), running: count('RUNNING'), waitingQuota: count('WAITING_QUOTA'), nextResumeAt: nextResume?.runAfter ?? null },
    });
  }),
);
