import { env, isTest } from '../../config/env.js';
import { logger, prisma } from '../../shared/core.js';

/** Render Free met l'instance en veille après 15 min sans requête entrante, et efface alors le disque temporaire. */
const INTERVAL_MS = 10 * 60_000;

/**
 * Tant qu'un traitement est en file, en cours ou en pause quota, l'instance s'appelle elle-même par son URL publique
 * (une requête qui repasse par le proxy de Render compte comme du trafic) : sans cela, une pause quota d'une heure
 * laisse le service s'endormir et l'audio temporaire disparaît. Rien n'est envoyé quand l'application est inactive.
 */
export async function keepAliveTick(): Promise<boolean> {
  const url = env.RENDER_EXTERNAL_URL;
  if (!url) return false;
  const busy = await prisma.processingJob.count({ where: { status: { in: ['QUEUED', 'RUNNING', 'WAITING_QUOTA'] } } });
  if (!busy) return false;
  try {
    await fetch(new URL('/health', url), { signal: AbortSignal.timeout(15_000) });
    return true;
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'keep-alive ping failed');
    return false;
  }
}

export function startKeepAlive(): () => void {
  if (isTest || !env.RENDER_EXTERNAL_URL) return () => undefined;
  const timer = setInterval(() => void keepAliveTick().catch(() => undefined), INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
