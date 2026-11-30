import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { normalizeForSearch } from '@summyvoc/shared';
import { env } from '../../config/env.js';
import { assertQuota, logger, prisma } from '../../shared/core.js';
import { PermanentError, registerHandler, type JobContext } from '../jobs/queue.js';
import { backupSource, blobEnabled, finishAudio, removeRecordingBlobs, restoreSource } from '../storage/blob.js';
import { extractAndSplit, probeDuration } from './ffmpeg.js';
import { extractPdf, NoTextError, saveDocumentPassages, TooLargeError } from './document.js';
import { transcribeFile } from './groq.js';
import { buildPrompt } from './quality.js';

/**
 * Dossier de travail temporaire : TMP_DIR s'il est utilisable (chemin résolu, créable et inscriptible), sinon le dossier
 * temporaire du système. Un TMP_DIR relatif ou interdit d'écriture (ex. `.tmp` copié d'un .env local) ne doit jamais
 * faire échouer les envois : on retombe sur /tmp.
 */
export function pickTmpRoot(tmpDir: string | undefined): string {
  const bases = [tmpDir ? resolve(tmpDir) : undefined, tmpdir()].filter((b): b is string => Boolean(b));
  for (const [i, base] of bases.entries()) {
    const dir = join(base, 'summyvoc');
    try {
      mkdirSync(dir, { recursive: true });
      accessSync(dir, constants.W_OK);
      if (tmpDir && i > 0) logger.warn({ tmpDir }, 'TMP_DIR inutilisable : repli sur le dossier temporaire du système');
      return dir;
    } catch { /* base suivante */ }
  }
  return join(tmpdir(), 'summyvoc');
}
const ROOT = pickTmpRoot(env.TMP_DIR);

/** Per-recording scratch directory. Ephemeral by design (Render free has no persistent disk). */
export const recordingDir = (recordingId: string) => join(ROOT, recordingId.replace(/[^a-zA-Z0-9_-]/g, ''));
export async function ensureRecordingDir(recordingId: string) {
  const d = recordingDir(recordingId);
  await mkdir(d, { recursive: true });
  return d;
}
/** Supprime le dossier temporaire local seul (la copie durable de l'audio est conservée). */
export const removeLocalDir = (recordingId: string) => rm(recordingDir(recordingId), { recursive: true, force: true });
/** Supprime le dossier temporaire et la copie durable de l'audio (suppression de l'enregistrement, document sans audio). */
export const removeRecordingDir = async (recordingId: string) => {
  await removeLocalDir(recordingId);
  await removeRecordingBlobs(recordingId);
};

interface TranscribePayload {
  sourcePath: string;
  language?: string | null;
}

/** Document (PDF) : le texte est extrait et stocké comme segments (repère = numéro de page). Aucune IA, aucun quota audio. */
async function importPdf(ctx: JobContext, recordingId: string, sourcePath: string) {
  await prisma.recording.update({ where: { id: recordingId }, data: { status: 'PROCESSING', metadata: {} } });
  await ctx.progress(5, { step: 'Lecture du document PDF' });
  let doc;
  try {
    doc = await extractPdf(sourcePath);
  } catch (e) {
    if (e instanceof NoTextError) throw new PermanentError(e.message, 'NO_TEXT');
    if (e instanceof TooLargeError) throw new PermanentError(e.message, 'TOO_LARGE');
    logger.warn({ recordingId, err: (e as Error).message.slice(0, 200) }, 'pdf extraction failed');
    throw new PermanentError('Ce PDF est illisible, protégé par un mot de passe ou corrompu.', 'BAD_MEDIA');
  }
  await ctx.progress(50, { step: `Enregistrement du texte (${doc.pages} page${doc.pages > 1 ? 's' : ''})` });
  await saveDocumentPassages(recordingId, doc.passages);
  await prisma.recording.update({ where: { id: recordingId }, data: { status: 'COMPLETED', durationSec: 0, metadata: { kind: 'document', pages: doc.pages, passages: doc.passages.length } } });
  await removeRecordingDir(recordingId); // le PDF n'est pas conservé
  return { segments: doc.passages.length };
}

registerHandler('TRANSCRIBE', async (job, ctx) => {
  const recordingId = job.recordingId;
  if (!recordingId) throw new PermanentError('Enregistrement manquant');
  const payload = job.payload as unknown as TranscribePayload;
  const rec = await prisma.recording.findUnique({ where: { id: recordingId } });
  if (!rec) throw new PermanentError('Enregistrement supprimé');

  if (!payload.sourcePath || !existsSync(payload.sourcePath)) {
    // Le disque de Render est éphémère : après un redémarrage l'audio peut avoir disparu. On le récupère d'abord dans le
    // stockage durable (R2) ; sinon on le dit honnêtement, sans prétendre reprendre.
    if (!payload.sourcePath || !(await restoreSource(recordingId, payload.sourcePath))) {
      throw new PermanentError('Le fichier audio temporaire n’existe plus (redémarrage du serveur). Réimportez le fichier pour relancer la transcription.', 'FILE_LOST');
    }
    logger.info({ recordingId }, 'audio restauré depuis le stockage durable');
  }
  if (blobEnabled()) {
    // On met l'audio complet à l'abri avant tout traitement long (une pause quota peut durer des heures). Sans effet s'il y est
    // déjà ; après une restauration depuis les segments d'un direct, cela enregistre le fichier reconstitué.
    // À la reprise après une pause quota, la barre ne doit pas retomber à 1 % : on n'annonce l'étape qu'au tout premier passage.
    if (job.progress < 2) await ctx.progress(1, { step: 'Sauvegarde de l’audio' });
    await backupSource(recordingId, payload.sourcePath);
  }

  if (/\.pdf$/i.test(payload.sourcePath)) return importPdf(ctx, recordingId, payload.sourcePath);

  await prisma.recording.update({ where: { id: recordingId }, data: { status: 'PROCESSING', metadata: {} } });
  const total = await probeDuration(payload.sourcePath);
  const alreadyDone = Number((job.result as { donePieces?: number } | null)?.donePieces ?? 0);
  if (alreadyDone === 0) {
    // The per-user daily allowance is checked once, when the work starts (not again on every resume).
    await assertQuota(job.userId, 'audio', total / 60).catch((e) => {
      throw new PermanentError((e as Error).message, 'QUOTA');
    });
  }

  // Empreinte de la source (durée + taille) : permet de reconnaître le même fichier réimporté après une perte, et d'en garder les morceaux déjà transcrits.
  const srcBytes = (await stat(payload.sourcePath).catch(() => null))?.size ?? 0;
  // Reprise : on repart de l'avancement déjà atteint (les morceaux transcrits sont conservés), pas de 2 %.
  await ctx.progress(Math.max(2, job.progress), { step: 'Préparation de l’audio : extraction du son et découpage', totalSec: total, srcBytes });
  const partsDir = join(recordingDir(recordingId), 'parts');
  let parts;
  try {
    const started = Date.now();
    parts = await extractAndSplit(payload.sourcePath, partsDir, async (step) => {
      await ctx.progress(Math.max(2, job.progress), { step });
      logger.info({ jobId: job.id, recordingId, step, elapsedMs: Date.now() - started }, 'audio preparation step');
    });
    logger.info({ jobId: job.id, recordingId, pieces: parts.length, elapsedMs: Date.now() - started }, 'audio preparation completed');
  } catch (e) {
    logger.warn({ recordingId, err: (e as Error).message.slice(0, 200) }, 'ffmpeg failed');
    throw new PermanentError('Fichier audio illisible ou format non pris en charge.', 'BAD_MEDIA');
  }
  if (parts.length === 0) throw new PermanentError('Aucune piste audio détectée dans ce fichier.', 'NO_AUDIO');

  // Resume support: pieces already persisted (from a previous attempt) are skipped.
  const prevDone = Number((job.result as { donePieces?: number } | null)?.donePieces ?? 0);
  let language = rec.language ?? payload.language ?? null;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (i < prevDone) continue;
    await ctx.progress((i / parts.length) * 95, { donePieces: i, totalPieces: parts.length, step: `Transcription du morceau ${i + 1} sur ${parts.length}` });
    const dur = await probeDuration(part.path);
    // Fin du morceau précédent : donne à Whisper le contexte (noms, ponctuation) pour une transcription continue.
    const before = i === 0 ? [] : await prisma.transcriptSegment.findMany({ where: { recordingId, startSec: { lt: part.offsetSec } }, orderBy: { position: 'desc' }, take: 3, select: { text: true } });
    const prompt = buildPrompt(rec.glossary, before.reverse().map((b) => b.text).join(' '));
    const { segments, language: detected } = await transcribeFile({ userId: job.userId, path: part.path, language, durationSec: dur, prompt, highQuality: rec.highQuality });
    if (!language && detected) language = detected;

    // Idempotent write for this piece: wipe anything at/after its offset, then re-insert.
    await prisma.$transaction(async (tx) => {
      await tx.transcriptSegment.deleteMany({ where: { recordingId, startSec: { gte: part.offsetSec - 0.001 } } });
      const base = await tx.transcriptSegment.count({ where: { recordingId } });
      await tx.transcriptSegment.createMany({
        data: segments.map((s, k) => ({
          recordingId,
          position: base + k,
          startSec: part.offsetSec + s.start,
          endSec: part.offsetSec + s.end,
          text: s.text,
          searchText: normalizeForSearch(s.text),
        })),
      });
    });
    await ctx.progress(((i + 1) / parts.length) * 95, { donePieces: i + 1, totalPieces: parts.length, step: `Morceau ${i + 1} sur ${parts.length} transcrit` });
  }

  const last = await prisma.transcriptSegment.findFirst({ where: { recordingId }, orderBy: { endSec: 'desc' } });
  await prisma.recording.update({
    where: { id: recordingId },
    data: { status: 'COMPLETED', language: language || null, durationSec: Math.max(total, last?.endSec ?? 0), metadata: {} },
  });
  // Le disque local est libéré tout de suite ; l'audio complet reste dans le stockage durable (7 jours au plus, supprimable à tout
  // moment par l'utilisateur). Sans stockage durable configuré, il n'en reste rien, comme avant.
  await removeLocalDir(recordingId);
  await finishAudio(recordingId);
  return { segments: await prisma.transcriptSegment.count({ where: { recordingId } }) };
});
