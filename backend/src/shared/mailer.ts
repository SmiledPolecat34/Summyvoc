import { env } from '../config/env.js';
import { logger } from './core.js';

/**
 * Envoi d'e-mails via l'API HTTPS de Resend (pas de SMTP : les ports SMTP sont bloqués sur Render gratuit).
 * Le destinataire (REPORT_TO_EMAIL) n'est jamais exposé aux utilisateurs.
 */
export const mailConfigured = () => Boolean(env.RESEND_API_KEY && env.REPORT_TO_EMAIL);

/** « versayo03@gmail.com » → « v•••••@gmail.com » : l'administrateur voit où part le courrier sans que l'adresse soit recopiée partout. */
export const maskEmail = (e: string) => e.replace(/^(.)(.*)(@.*)$/, (_m, a: string, rest: string, domain: string) => `${a}${'•'.repeat(Math.min(rest.length, 6))}${domain}`);

/** État du service d'e-mail, sans jamais renvoyer la clé API. */
export function mailStatus() {
  const hasKey = Boolean(env.RESEND_API_KEY);
  const hasRecipient = Boolean(env.REPORT_TO_EMAIL);
  return {
    configured: hasKey && hasRecipient,
    hasKey,
    hasRecipient,
    to: hasRecipient ? maskEmail(env.REPORT_TO_EMAIL!) : null,
    from: env.REPORT_FROM_EMAIL,
    // Sans domaine vérifié, Resend n'autorise que l'expéditeur de test, et seulement vers l'adresse du compte Resend.
    usesTestSender: /@resend\.dev>?\s*$/i.test(env.REPORT_FROM_EMAIL),
  };
}

export type MailResult = { ok: true } | { ok: false; error: string; notConfigured?: boolean };

export async function sendReportMail(m: { subject: string; text: string; html: string; replyTo?: string }): Promise<MailResult> {
  if (!mailConfigured()) return { ok: false, error: 'E-mail non configuré sur le serveur (RESEND_API_KEY / REPORT_TO_EMAIL).', notConfigured: true };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.REPORT_FROM_EMAIL, to: [env.REPORT_TO_EMAIL], subject: m.subject, text: m.text, html: m.html, ...(m.replyTo ? { reply_to: m.replyTo } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    const error = `Resend ${res.status}${body.message ? ` : ${body.message}` : ''}`.slice(0, 300);
    logger.warn({ status: res.status }, 'report mail refused');
    return { ok: false, error };
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'report mail failed');
    return { ok: false, error: `Envoi impossible : ${(e as Error).message}`.slice(0, 300) };
  }
}
