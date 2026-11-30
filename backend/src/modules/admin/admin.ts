import { Router } from 'express';
import { z } from 'zod';
import { createUserSchema, passwordSchema, userLimitsSchema } from '@summyvoc/shared';
import type { Request } from 'express';
import { conflict, forbidden, h, logger, notFound, parse, prisma, resolveLimits, usageToday } from '../../shared/core.js';
import { hashPassword, requireAdmin, requireAuth } from '../auth/auth.js';
import { deliverReport } from '../reports/reports.js';
import { mailStatus, sendReportMail } from '../../shared/mailer.js';

export const adminRouter = Router();
/** Journal d'audit : qui (administrateur) a fait quoi sur quel compte. Jamais de mot de passe ni de contenu. */
const audit = (req: Request, action: string, target?: string) => logger.info({ admin: req.user!.id, action, target }, 'admin action');
adminRouter.use(requireAuth, requireAdmin);

const userSelect = {
  id: true, name: true, email: true, role: true, active: true, mustChangePassword: true, limits: true, createdAt: true,
} as const;

// NOTE: the admin only ever sees counts and metadata, never recordings/transcripts/documents.
adminRouter.get(
  '/users',
  h(async (_req, res) => {
    const users = await prisma.user.findMany({ select: { ...userSelect, _count: { select: { recordings: true } } }, orderBy: { createdAt: 'asc' } });
    const withUsage = await Promise.all(
      users.map(async (u) => ({ ...u, effectiveLimits: resolveLimits(u.limits), usageToday: await usageToday(u.id) })),
    );
    res.json({ users: withUsage });
  }),
);

adminRouter.post(
  '/users',
  h(async (req, res) => {
    const d = parse(createUserSchema, req.body);
    if (await prisma.user.findUnique({ where: { email: d.email } })) throw conflict('Cet e-mail existe déjà');
    const u = await prisma.user.create({
      data: { name: d.name, email: d.email, role: d.role, passwordHash: await hashPassword(d.password), mustChangePassword: true },
      select: userSelect,
    });
    audit(req, 'user.create', u.id);
    res.status(201).json({ user: u });
  }),
);

const patchSchema = z.object({
  active: z.boolean().optional(),
  role: z.enum(['ADMIN', 'USER']).optional(),
  limits: userLimitsSchema.optional(),
  name: z.string().min(1).max(100).optional(),
});

async function guardLastAdmin(targetId: string, wouldRemoveAdmin: boolean) {
  if (!wouldRemoveAdmin) return;
  const others = await prisma.user.count({ where: { role: 'ADMIN', active: true, NOT: { id: targetId } } });
  if (others === 0) throw forbidden('Impossible : il doit rester au moins un administrateur actif');
}

adminRouter.patch(
  '/users/:id',
  h(async (req, res) => {
    const id = String(req.params.id);
    const d = parse(patchSchema, req.body);
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) throw notFound();
    await guardLastAdmin(id, target.role === 'ADMIN' && (d.active === false || d.role === 'USER'));
    const u = await prisma.user.update({ where: { id }, data: d, select: userSelect });
    if (d.active === false) await prisma.session.deleteMany({ where: { userId: id } });
    audit(req, 'user.update', id);
    res.json({ user: u });
  }),
);

adminRouter.post(
  '/users/:id/reset-password',
  h(async (req, res) => {
    const id = String(req.params.id);
    const { password } = parse(z.object({ password: passwordSchema }), req.body);
    if (!(await prisma.user.findUnique({ where: { id } }))) throw notFound();
    await prisma.user.update({ where: { id }, data: { passwordHash: await hashPassword(password), mustChangePassword: true, failedLogins: 0, lockedUntil: null } });
    await prisma.session.deleteMany({ where: { userId: id } });
    audit(req, 'user.reset-password', id);
    res.status(204).end();
  }),
);

adminRouter.delete(
  '/users/:id',
  h(async (req, res) => {
    const id = String(req.params.id);
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) throw notFound();
    if (id === req.user!.id) throw forbidden('Vous ne pouvez pas supprimer votre propre compte ici');
    await guardLastAdmin(id, target.role === 'ADMIN');
    await prisma.user.delete({ where: { id } }); // cascades to every owned row
    audit(req, 'user.delete', id);
    res.status(204).end();
  }),
);

adminRouter.get(
  '/stats',
  h(async (_req, res) => {
    const since = new Date(Date.now() - 30 * 864e5);
    const [users, recordings, documents, jobsByStatus, usage] = await Promise.all([
      prisma.user.count(),
      prisma.recording.count(),
      prisma.document.count(),
      prisma.processingJob.groupBy({ by: ['status'], _count: true }),
      prisma.usageLog.groupBy({
        by: ['userId', 'kind', 'model'],
        where: { createdAt: { gte: since } },
        _count: true,
        _sum: { audioSeconds: true, inputTokens: true, outputTokens: true },
      }),
    ]);
    const names = new Map((await prisma.user.findMany({ select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    res.json({
      totals: { users, recordings, documents },
      jobs: Object.fromEntries(jobsByStatus.map((j) => [j.status, j._count])),
      usage30d: usage.map((u) => ({
        user: names.get(u.userId) ?? u.userId, kind: u.kind, model: u.model, requests: u._count,
        audioMinutes: Math.round(((u._sum.audioSeconds ?? 0) / 60) * 10) / 10,
        inputTokens: u._sum.inputTokens ?? 0, outputTokens: u._sum.outputTokens ?? 0,
      })),
    });
  }),
);

/* ----------------------------- signalements ----------------------------- */
adminRouter.get(
  '/reports',
  h(async (_req, res) => {
    const reports = await prisma.report.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { user: { select: { name: true, email: true } } } });
    res.json({ reports });
  }),
);

/** État de l'envoi d'e-mails (jamais la clé API) : sert à guider la configuration. */
adminRouter.get('/email', h(async (_req, res) => { res.json(mailStatus()); }));

/** Envoie un e-mail de test vers l'adresse configurée pour vérifier de bout en bout. */
adminRouter.post(
  '/email/test',
  h(async (req, res) => {
    const when = new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' });
    const r = await sendReportMail({
      subject: '[Summyvoc] E-mail de test',
      text: `Si vous lisez ce message, l'envoi d'e-mails de Summyvoc fonctionne.
Envoyé le ${when} (Paris).`,
      html: `<p style="font-family:system-ui,sans-serif">Si vous lisez ce message, l’envoi d’e-mails de <b>Summyvoc</b> fonctionne.</p><p style="color:#6b6560">Envoyé le ${when} (Paris).</p>`,
    });
    audit(req, 'email.test', r.ok ? 'ok' : 'failed');
    res.json(r.ok ? { ok: true } : { ok: false, error: r.error, notConfigured: Boolean(r.notConfigured) });
  }),
);

/** Renvoie l'e-mail d'un signalement (ex. après avoir configuré l'envoi, ou si l'envoi avait échoué). */
adminRouter.post(
  '/reports/:id/resend',
  h(async (req, res) => {
    const status = await deliverReport(String(req.params.id));
    res.json({ status });
  }),
);
