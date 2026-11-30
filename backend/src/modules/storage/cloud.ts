import { env, isTest } from '../../config/env.js';
import { HttpError, logger, prisma, resolveLimits } from '../../shared/core.js';
import { blobEnabled, cloudUsage, removeRecordingBlobs, type AudioUsage } from './blob.js';

/**
 * Stockage cloud (R2) : l'audio y est conservé après la transcription pour l'écouter ou le télécharger, pendant
 * `AUDIO_RETENTION_DAYS` jours au plus (7), puis supprimé. L'utilisateur le voit dans « Stockage » et peut le supprimer à tout
 * moment ; au-delà de sa limite, ses nouveaux imports sont bloqués tant qu'il n'a pas libéré de la place. Cela évite tout surcoût.
 */
const MB = 1024 * 1024;
const DAY_MS = 24 * 3600e3;
const ACTIVE = ['QUEUED', 'RUNNING', 'WAITING_QUOTA'] as const;
const retentionMs = () => env.AUDIO_RETENTION_DAYS * DAY_MS;
const sumOf = (m: Map<string, AudioUsage>) => [...m.values()].reduce((a, b) => a + b.bytes, 0);
const expiryOf = (u: AudioUsage) => new Date(u.modified + retentionMs()).toISOString();

export interface CloudItem {
  recordingId: string; title: string; status: string; bytes: number; awaitingFile: boolean; busy: boolean;
  /** Date de suppression automatique de l'audio. */
  expiresAt: string;
  /** Transcription terminée : l'audio peut être écouté ou téléchargé. */
  downloadable: boolean;
}
export type CloudSummary =
  | { enabled: false }
  | { enabled: true; usedBytes: number; limitBytes: number; serviceUsedPct: number; retentionDays: number; items: CloudItem[] };

/** Limite cloud de l'utilisateur : celle fixée par l'administrateur pour lui, sinon `R2_USER_LIMIT_MB`. */
async function userLimitBytes(userId: string): Promise<number> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { limits: true } });
  return resolveLimits(user.limits).cloudMb * MB;
}

/** Enregistrements de l'utilisateur qui ont une copie dans R2, avec leur taille. */
async function ownedItems(userId: string, usage: Map<string, AudioUsage>): Promise<CloudItem[]> {
  if (!usage.size) return [];
  const recs = await prisma.recording.findMany({
    where: { userId, id: { in: [...usage.keys()] } },
    select: { id: true, title: true, status: true, metadata: true, jobs: { where: { status: { in: [...ACTIVE] } }, select: { id: true }, take: 1 } },
  });
  return recs
    .map((r) => {
      const u = usage.get(r.id)!;
      // En cours d'écriture ou de traitement : sa copie ne peut pas être libérée sans casser la reprise.
      const busy = r.jobs.length > 0 || r.status === 'RECORDING' || r.status === 'DRAFT';
      return {
        recordingId: r.id, title: r.title, status: r.status, bytes: u.bytes, busy, expiresAt: expiryOf(u),
        awaitingFile: Boolean((r.metadata as { needsReimport?: boolean } | null)?.needsReimport),
        downloadable: r.status === 'COMPLETED' && !busy,
      };
    })
    .sort((a, b) => b.bytes - a.bytes);
}

export async function cloudSummaryFor(userId: string): Promise<CloudSummary> {
  const usage = await cloudUsage();
  if (!usage) return { enabled: false };
  const items = await ownedItems(userId, usage);
  return {
    enabled: true,
    usedBytes: items.reduce((a, i) => a + i.bytes, 0),
    limitBytes: await userLimitBytes(userId),
    serviceUsedPct: Math.min(100, Math.round((sumOf(usage) / (env.R2_TOTAL_LIMIT_MB * MB)) * 100)),
    retentionDays: env.AUDIO_RETENTION_DAYS,
    items,
  };
}

/** Audio conservé d'un enregistrement terminé (taille et date de suppression automatique), ou `null`. */
export async function audioInfo(recordingId: string): Promise<{ bytes: number; expiresAt: string } | null> {
  const u = (await cloudUsage())?.get(recordingId);
  return u && u.bytes > 0 ? { bytes: u.bytes, expiresAt: expiryOf(u) } : null;
}

/** Refuse un nouvel audio quand l'utilisateur (ou le service entier) a atteint sa limite de stockage cloud. */
export async function assertCloud(userId: string): Promise<void> {
  const usage = await cloudUsage();
  if (!usage) return;
  if (sumOf(usage) >= env.R2_TOTAL_LIMIT_MB * MB) {
    throw new HttpError(503, 'La capacité de stockage audio du service est atteinte pour le moment : réessayez un peu plus tard.', 'CLOUD_SERVICE_FULL');
  }
  const used = (await ownedItems(userId, usage)).reduce((a, i) => a + i.bytes, 0);
  if (used >= (await userLimitBytes(userId))) {
    throw new HttpError(413, 'Stockage cloud plein : supprimez des fichiers audio dans « Stockage » (section Stockage cloud). Tant que ce n’est pas fait, vos nouveaux imports sont bloqués.', 'CLOUD_FULL');
  }
}

/** Supprime les copies cloud de l'utilisateur (toutes, ou celles demandées). Les enregistrements eux-mêmes sont conservés. */
export async function releaseCloud(userId: string, ids?: string[]): Promise<{ released: number; skipped: number }> {
  const usage = await cloudUsage(true);
  if (!usage) return { released: 0, skipped: 0 };
  let items = await ownedItems(userId, usage);
  if (ids) items = items.filter((i) => ids.includes(i.recordingId));
  let released = 0;
  let skipped = 0;
  for (const i of items) {
    if (i.busy) { skipped++; continue; }
    await removeRecordingBlobs(i.recordingId);
    released++;
  }
  return { released, skipped };
}

const STALE_FAILED_MS = 3 * DAY_MS;
const STALE_UNFINISHED_MS = DAY_MS;

/**
 * Ménage des copies qui ne servent plus : enregistrement supprimé, audio d'une transcription terminée conservé depuis plus de
 * `AUDIO_RETENTION_DAYS` jours, échec abandonné depuis 3 jours, enregistrement ou envoi jamais finalisé depuis 24 h.
 * Ne touche jamais à un traitement en cours. Filet de sécurité en plus de la règle de cycle de vie du bucket (7 jours).
 */
export async function sweepCloud(now = new Date()): Promise<number> {
  const usage = await cloudUsage(true);
  if (!usage?.size) return 0;
  const recs = await prisma.recording.findMany({
    where: { id: { in: [...usage.keys()] } },
    select: { id: true, status: true, updatedAt: true, jobs: { where: { status: { in: [...ACTIVE] } }, select: { id: true }, take: 1 } },
  });
  const byId = new Map(recs.map((r) => [r.id, r]));
  let removed = 0;
  for (const [id, u] of usage) {
    const r = byId.get(id);
    const age = r ? now.getTime() - r.updatedAt.getTime() : Infinity;
    const stale = !r || (r.jobs.length === 0 && (
      (r.status === 'COMPLETED' && now.getTime() - u.modified > retentionMs())
      || (r.status === 'FAILED' && age > STALE_FAILED_MS)
      || ((r.status === 'RECORDING' || r.status === 'DRAFT') && age > STALE_UNFINISHED_MS)
    ));
    if (!stale) continue;
    await removeRecordingBlobs(id);
    removed++;
  }
  if (removed) logger.info({ removed }, 'stockage cloud : copies obsolètes supprimées');
  return removed;
}

/** Ménage au démarrage (après 30 s) puis toutes les heures. */
export function startCloudSweep(): () => void {
  if (isTest || !blobEnabled()) return () => undefined;
  const run = () => void sweepCloud().catch((e) => logger.warn({ err: (e as Error).message }, 'stockage cloud : ménage impossible'));
  const first = setTimeout(run, 30_000);
  const timer = setInterval(run, 3600e3);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
