import { Router } from 'express';
import { REPORT_TYPE_LABELS, createReportSchema } from '@summyvoc/shared';
import { h, notFound, parse, prisma, tooMany } from '../../shared/core.js';
import { sendReportMail } from '../../shared/mailer.js';
import { requireAuth } from '../auth/auth.js';

export const reportsRouter = Router();
reportsRouter.use(requireAuth);

const MAX_PER_HOUR = 5;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Envoie (ou renvoie) l'e-mail d'un signalement et mémorise le résultat. Ne lève jamais : le signalement est déjà enregistré. */
export async function deliverReport(id: string): Promise<'SENT' | 'FAILED' | 'NOT_CONFIGURED'> {
  const r = await prisma.report.findUnique({ where: { id }, include: { user: { select: { name: true, email: true } } } });
  if (!r) throw notFound('Signalement introuvable');
  const label = REPORT_TYPE_LABELS[r.type];
  const when = r.createdAt.toLocaleString('fr-FR', { timeZone: 'Europe/Paris' });
  const text = [`Type : ${label}`, `De : ${r.user.name} <${r.user.email}>`, `Date : ${when} (Paris)`, r.userAgent ? `Navigateur : ${r.userAgent}` : '', '', r.message].filter((l, i) => l || i > 3).join('\n');
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.55;color:#1c1917">`
    + `<p style="margin:0 0 4px"><strong>${esc(label)}</strong></p>`
    + `<p style="margin:0 0 14px;color:#6b6560">De ${esc(r.user.name)} &lt;${esc(r.user.email)}&gt; · ${esc(when)}</p>`
    + `<div style="white-space:pre-wrap;border-left:3px solid #0f766e;padding-left:12px">${esc(r.message)}</div>`
    + `<p style="margin:18px 0 0;font-size:12px;color:#6b6560">${esc(r.userAgent)}<br>Répondre à ce message écrit directement à l’utilisateur.</p></div>`;
  const res = await sendReportMail({ subject: `[Summyvoc] ${label} — ${r.user.name}`.slice(0, 200), text, html, replyTo: r.user.email });
  const status = res.ok ? 'SENT' : res.notConfigured ? 'NOT_CONFIGURED' : 'FAILED';
  await prisma.report.update({ where: { id }, data: { emailStatus: status, emailError: res.ok ? null : res.error } });
  return status;
}

reportsRouter.post(
  '/reports',
  h(async (req, res) => {
    const d = parse(createReportSchema, req.body);
    const recent = await prisma.report.count({ where: { userId: req.user!.id, createdAt: { gt: new Date(Date.now() - 3600_000) } } });
    if (recent >= MAX_PER_HOUR) throw tooMany(`Vous avez déjà envoyé ${MAX_PER_HOUR} signalements cette heure. Réessayez un peu plus tard.`);
    const report = await prisma.report.create({
      data: { userId: req.user!.id, type: d.type, message: d.message, userAgent: String(req.get('user-agent') ?? '').slice(0, 300) },
    });
    const status = await deliverReport(report.id);
    // Le destinataire n'est jamais révélé à l'utilisateur ; on lui dit seulement que le message est bien enregistré.
    res.status(201).json({ id: report.id, delivered: status === 'SENT' });
  }),
);
