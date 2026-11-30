import { existsSync } from 'node:fs';
import type { Prisma, ProcessingJob } from '@prisma/client';
import { HttpError, prisma } from '../../shared/core.js';
import { blobAvailable } from '../storage/blob.js';
import { enqueue, kick } from './queue.js';

/**
 * Restarts a failed job as a new one. A transcription keeps the pieces already transcribed (their segments are saved)
 * and refuses with FILE_LOST when the temporary audio no longer exists (the user must re-import it).
 */
export async function retryFailedJob(userId: string, job: ProcessingJob): Promise<ProcessingJob> {
  const payload = (job.payload ?? {}) as Prisma.InputJsonObject & { sourcePath?: string; dedupKey?: string };
  if (job.type === 'TRANSCRIBE') {
    if (!job.recordingId) throw new HttpError(409, 'Enregistrement introuvable', 'CONFLICT');
    // Le fichier local peut avoir disparu tout en restant récupérable dans le stockage durable (R2).
    if (!payload.sourcePath || !(existsSync(payload.sourcePath) || (await blobAvailable(job.recordingId, payload.sourcePath)))) {
      throw new HttpError(409, 'Le fichier audio temporaire n’existe plus : réimportez-le pour relancer la transcription.', 'FILE_LOST');
    }
    const donePieces = Number((job.result as { donePieces?: number } | null)?.donePieces ?? 0);
    await prisma.recording.update({ where: { id: job.recordingId }, data: { status: 'UPLOADED', metadata: {} } });
    const created = await prisma.processingJob.create({ data: { userId, recordingId: job.recordingId, type: 'TRANSCRIBE', payload, result: { donePieces } } });
    kick();
    return created;
  }
  if (job.type === 'NOTION_IMPORT' && job.recordingId) {
    await prisma.recording.update({ where: { id: job.recordingId }, data: { status: 'UPLOADED', metadata: { origin: 'notion', kind: 'document' } } });
  }
  const { dedupKey, ...rest } = payload;
  return enqueue({ userId, type: job.type, recordingId: job.recordingId ?? undefined, payload: rest as Prisma.InputJsonObject, dedupKey });
}
