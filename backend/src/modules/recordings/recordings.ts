import { appendFile, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import express, { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import {
  ACCEPTED_AUDIO_EXTENSIONS, ACCEPTED_DOCUMENT_EXTENSIONS, createRecordingSchema, finalizeRecordingSchema, folderSchema,
  normalizeForSearch, updateRecordingSchema, mergeRecordingsSchema,
} from '@summyvoc/shared';
import { env } from '../../config/env.js';
import { HttpError, badRequest, conflict, h, logger, notFound, parse, prisma, resolveLimits, usageToday } from '../../shared/core.js';
import { requireAuth } from '../auth/auth.js';
import { assertStorage } from '../storage/storage.js';
import { enqueue, kick, resumeNow } from '../jobs/queue.js';
import { retryFailedJob } from '../jobs/retry.js';
import { audioDownloadUrl, backupChunk, removeRecordingBlobs, restoreSource } from '../storage/blob.js';
import { audioInfo, releaseCloud } from '../storage/cloud.js';
import { probeDuration } from '../transcription/ffmpeg.js';
import { ensureRecordingDir, recordingDir, removeRecordingDir } from '../transcription/handler.js';
import { cleanGlossary } from '../transcription/quality.js';

export const recordingsRouter = Router();
recordingsRouter.use(requireAuth);

export async function ownedRecording(userId: string, id: string) {
  const rec = await prisma.recording.findFirst({ where: { id, userId } });
  if (!rec) throw notFound('Enregistrement introuvable'); // 404 (not 403) so ids of others stay opaque
  return rec;
}

const recSearchText = (title: string, tags: string[]) => normalizeForSearch([title, ...tags].join(' '));

const MAX_BYTES = env.MAX_UPLOAD_SIZE_MB * 1024 * 1024;

/** Extensions importables : audio/vidéo (transcrits) et documents (texte extrait). */
const ACCEPTED_EXTENSIONS: readonly string[] = [...ACCEPTED_AUDIO_EXTENSIONS, ...ACCEPTED_DOCUMENT_EXTENSIONS];
const isDocumentExt = (ext: string) => (ACCEPTED_DOCUMENT_EXTENSIONS as readonly string[]).includes(ext);

/* ----------------------------- list / CRUD ----------------------------- */
recordingsRouter.post('/merge', h(async (req, res) => {
  const d = parse(mergeRecordingsSchema, req.body);
  const userId = req.user!.id;
  await assertStorage(userId);
  const recording = await prisma.$transaction(async (tx) => {
    // Lock in a stable order: two concurrent merges/deletions must not partially consume their sources.
    await tx.$queryRaw`SELECT id FROM "Recording" WHERE "userId" = ${userId}
      AND id IN (${Prisma.join([...d.recordingIds].sort())}) ORDER BY id FOR UPDATE`;
    const sources = await tx.recording.findMany({ where: { userId, id: { in: d.recordingIds } }, include: { segments: { orderBy: { position: 'asc' } } } });
    if (sources.length !== d.recordingIds.length) throw notFound('Transcription introuvable');
    const ordered = d.recordingIds.map((id) => sources.find((r) => r.id === id)!);
    if (ordered.some((r) => r.status !== 'COMPLETED' || r.source === 'DOCUMENT' || r.segments.length === 0)) {
      throw conflict('Choisissez des transcriptions audio terminées et non vides');
    }
    if (await tx.processingJob.count({ where: { recordingId: { in: d.recordingIds }, status: { in: ['QUEUED', 'RUNNING', 'WAITING_QUOTA'] } } })) {
      throw conflict('Attendez la fin des traitements associés avant de fusionner');
    }
    const first = ordered[0]!;
    const tags = [...new Set(ordered.flatMap((r) => r.tags))].slice(0, 20);
    let offset = 0;
    const provenance: { id: string; title: string; offsetSec: number }[] = [];
    const segments: { position: number; startSec: number; endSec: number; text: string; searchText: string; speaker: string | null }[] = [];
    for (const source of ordered) {
      provenance.push({ id: source.id, title: source.title, offsetSec: offset });
      for (const segment of source.segments) segments.push({
        position: segments.length, startSec: offset + segment.startSec, endSec: offset + segment.endSec,
        text: segment.text, searchText: normalizeForSearch(segment.text), speaker: segment.speaker,
      });
      offset += source.segments.reduce((end, s) => Math.max(end, s.endSec), source.durationSec);
    }
    const merged = await tx.recording.create({ data: {
      userId, title: d.title, status: 'COMPLETED', source: 'IMPORT', durationSec: offset,
      folderId: first.folderId, language: ordered.every((r) => r.language === first.language) ? first.language : null,
      tags, searchText: recSearchText(d.title, tags), glossary: cleanGlossary(ordered.map((r) => r.glossary).join(', ')),
      metadata: { kind: 'merged', mergedFrom: provenance },
    } });
    // Batch inserts keep large transcripts below Postgres's bind-parameter limit.
    for (let i = 0; i < segments.length; i += 1000) await tx.transcriptSegment.createMany({
      data: segments.slice(i, i + 1000).map((s) => ({ ...s, recordingId: merged.id })),
    });
    if (d.deleteOriginals) {
      // These use arrays of IDs rather than foreign keys; remove dependents instead of leaving broken citations.
      await tx.quiz.deleteMany({ where: { userId, recordingIds: { hasSome: d.recordingIds } } });
      await tx.chatConversation.deleteMany({ where: { userId, recordingIds: { hasSome: d.recordingIds } } });
      await tx.recording.deleteMany({ where: { userId, id: { in: d.recordingIds } } });
    }
    return merged;
  }, { timeout: 30_000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  // Cloud cleanup follows the commit: a failure here must never roll back or hide a successful merge.
  if (d.deleteOriginals) for (const id of d.recordingIds) await removeRecordingDir(id).catch((e) => logger.warn({ recordingId: id, err: (e as Error).message }, 'merge source cleanup failed'));
  res.status(201).json({ recording });
}));

recordingsRouter.get(
  '/',
  h(async (req, res) => {
    const q = parse(
      z.object({
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(20),
        folderId: z.string().optional(),
        subfolders: z.enum(['true', 'false']).default('true'),
        favorite: z.enum(['true']).optional(),
        status: z.string().optional(),
        search: z.string().max(100).optional(),
        hasDoc: z.enum(['SUMMARY', 'STUDY_SHEET']).optional(),
      }),
      req.query,
    );
    const where = {
      userId: req.user!.id,
      ...(q.folderId ? { folderId: q.subfolders === 'false' ? q.folderId : { in: await folderTreeIds(req.user!.id, q.folderId) } } : {}),
      ...(q.favorite ? { favorite: true } : {}),
      status: (q.status ?? { not: 'DRAFT' }) as never, // DRAFT = import par morceaux en cours : masqué tant qu'il n'est pas terminé
      ...(q.hasDoc ? { documents: { some: { type: q.hasDoc } } } : {}),
      ...(q.search ? { searchText: { contains: normalizeForSearch(q.search).replace(/[\\%_]/g, '\\$&') } } : {}), // « % » et « _ » sont cherchés littéralement (pas comme jokers SQL)
    };
    const [items, total] = await Promise.all([
      prisma.recording.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        include: { documents: { select: { type: true } }, jobs: { where: { status: { in: ['QUEUED', 'RUNNING', 'WAITING_QUOTA'] } }, select: { progress: true, status: true, runAfter: true }, take: 1 } },
      }),
      prisma.recording.count({ where }),
    ]);
    res.json({ items, total, page: q.page, pageSize: q.pageSize });
  }),
);

recordingsRouter.post(
  '/',
  h(async (req, res) => {
    const d = parse(createRecordingSchema, req.body);
    await assertStorage(req.user!.id, { audio: true });
    if (d.folderId) await ownedFolder(req.user!.id, d.folderId);
    const title = d.title ?? `Enregistrement du ${new Date().toLocaleString('fr-FR')}`;
    const rec = await prisma.recording.create({
      data: { userId: req.user!.id, title, source: d.source, language: d.language, folderId: d.folderId, status: 'RECORDING', searchText: recSearchText(title, []), glossary: cleanGlossary(d.glossary), highQuality: d.highQuality ?? false },
    });
    res.status(201).json({ recording: rec });
  }),
);

recordingsRouter.get(
  '/:id',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    const [documents, jobs, exportsList, folder] = await Promise.all([
      prisma.document.findMany({ where: { recordingId: rec.id }, select: { id: true, type: true, kind: true, title: true, version: true, userEdited: true, updatedAt: true } }),
      prisma.processingJob.findMany({ where: { recordingId: rec.id }, orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, type: true, status: true, progress: true, error: true, attempts: true, createdAt: true, runAfter: true } }),
      prisma.externalExport.findMany({ where: { recordingId: rec.id }, select: { provider: true, contentKind: true, url: true, status: true, syncedAt: true } }),
      rec.folderId ? prisma.folder.findUnique({ where: { id: rec.folderId }, select: { id: true, name: true, color: true } }) : null,
    ]);
    // Audio conservé (stockage cloud) : disponible après la transcription, jusqu'à sa suppression automatique ou manuelle.
    const audio = rec.status === 'COMPLETED' ? await audioInfo(rec.id) : null;
    res.json({ recording: rec, documents, jobs, exports: exportsList, folder, audio });
  }),
);

/** Télécharge l'audio conservé : redirection vers une adresse R2 directe valable 2 minutes (le transfert sortant de R2 est gratuit). */
recordingsRouter.get(
  '/:id/audio',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    const url = await audioDownloadUrl(rec.id, rec.title);
    if (!url) throw notFound('Audio non conservé : supprimé ou expiré');
    res.redirect(302, url);
  }),
);

/** Supprime l'audio conservé, sans toucher à l'enregistrement ni à sa transcription. */
recordingsRouter.delete(
  '/:id/audio',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    const { released, skipped } = await releaseCloud(req.user!.id, [rec.id]);
    if (skipped) throw conflict('Traitement en cours : l’audio sera supprimable une fois la transcription terminée');
    if (!released) throw notFound('Aucun audio conservé pour cet enregistrement');
    res.status(204).end();
  }),
);

recordingsRouter.patch(
  '/:id',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    const d = parse(updateRecordingSchema, req.body);
    if (d.folderId) await ownedFolder(req.user!.id, d.folderId);
    const title = d.title ?? rec.title;
    const tags = d.tags ?? rec.tags;
    const updated = await prisma.recording.update({ where: { id: rec.id }, data: { ...d, searchText: recSearchText(title, tags) } });
    res.json({ recording: updated });
  }),
);

recordingsRouter.delete(
  '/:id',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    await prisma.recording.delete({ where: { id: rec.id } }); // cascade: segments, documents, flashcards, jobs, exports
    await removeRecordingDir(rec.id);
    res.status(204).end();
  }),
);

/* ----------------------------- transcript ----------------------------- */
recordingsRouter.get(
  '/:id/transcript',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    const segments = await prisma.transcriptSegment.findMany({
      where: { recordingId: rec.id }, orderBy: { position: 'asc' },
      select: { id: true, position: true, startSec: true, endSec: true, text: true, speaker: true },
    });
    res.json({ segments });
  }),
);

recordingsRouter.patch(
  '/:id/segments/:segmentId',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    const { text } = parse(z.object({ text: z.string().min(1).max(5000) }), req.body);
    const seg = await prisma.transcriptSegment.findFirst({ where: { id: String(req.params.segmentId), recordingId: rec.id } });
    if (!seg) throw notFound();
    const updated = await prisma.transcriptSegment.update({ where: { id: seg.id }, data: { text, searchText: normalizeForSearch(text) } });
    res.json({ segment: updated });
  }),
);

/* ----------------------------- live recording: progressive chunks ----------------------------- */
recordingsRouter.post(
  '/:id/chunks',
  express.raw({ type: 'application/octet-stream', limit: '16mb' }),
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    if (rec.status !== 'RECORDING') throw conflict('Cet enregistrement n’accepte plus de données');
    const index = parse(z.coerce.number().int().min(0), req.query.index);
    const meta = rec.metadata as { chunks?: number; bytes?: number; ext?: string };
    const expected = meta.chunks ?? 0;
    if (index < expected) return void res.json({ received: expected }); // idempotent retry of an already stored chunk
    if (index > expected) throw conflict(`Segment manquant (attendu ${expected})`, 'CHUNK_GAP');
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) throw badRequest('Segment vide');
    const bytes = (meta.bytes ?? 0) + body.length;
    if (bytes > MAX_BYTES) throw badRequest(`Enregistrement trop volumineux (max ${env.MAX_UPLOAD_SIZE_MB} Mo)`);
    const dir = await ensureRecordingDir(rec.id);
    const livePath = join(dir, 'live.webm');
    // Le fichier a disparu en cours de séance (redémarrage) : on le reconstitue depuis les segments sauvegardés, au lieu d'en recommencer un tronqué.
    if (expected > 0 && !(await stat(livePath).catch(() => null))) await restoreSource(rec.id, livePath);
    await appendFile(livePath, body);
    await backupChunk(rec.id, index, body);
    await prisma.recording.update({ where: { id: rec.id }, data: { metadata: { ...meta, chunks: expected + 1, bytes, ext: 'webm' } } });
    res.json({ received: expected + 1 });
  }),
);

recordingsRouter.post(
  '/:id/finalize',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    const d = parse(finalizeRecordingSchema, req.body ?? {});
    const meta = rec.metadata as { chunks?: number };
    if (rec.status !== 'RECORDING') throw conflict('Déjà finalisé');
    if (!meta.chunks) throw badRequest('Aucun contenu audio reçu');
    const sourcePath = join(recordingDir(rec.id), 'live.webm');
    await prisma.recording.update({ where: { id: rec.id }, data: { status: 'UPLOADED', durationSec: d.durationSec ?? 0, language: d.language ?? rec.language } });
    const job = await enqueue({ userId: req.user!.id, type: 'TRANSCRIBE', recordingId: rec.id, payload: { sourcePath, language: d.language ?? rec.language ?? null } });
    res.status(202).json({ job });
  }),
);

recordingsRouter.post(
  '/:id/cancel',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    await prisma.recording.delete({ where: { id: rec.id } });
    await removeRecordingDir(rec.id);
    res.status(204).end();
  }),
);

/* ----------------------------- import ----------------------------- */
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      // Staging directory, moved under the recording id once the row exists.
      const dir = join(recordingDir('_incoming'), String(Date.now()) + Math.random().toString(36).slice(2, 8));
      mkdir(dir, { recursive: true }).then(() => {
        (req as unknown as { _dir: string })._dir = dir;
        cb(null, dir);
      }, (e: unknown) => cb(e as Error, dir));
    },
    filename: (_req, file, cb) => {
      const ext = extname(file.originalname).slice(1).toLowerCase();
      cb(null, `source.${/^[a-z0-9]{2,5}$/.test(ext) ? ext : 'bin'}`); // never trust the client file name for paths
    },
  }),
  limits: { fileSize: MAX_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = extname(file.originalname).slice(1).toLowerCase();
    if (!ACCEPTED_EXTENSIONS.includes(ext)) return cb(badRequest(`Format non pris en charge (.${ext}). Formats : ${ACCEPTED_EXTENSIONS.join(', ')}`));
    cb(null, true);
  },
});

async function adoptFile(recordingId: string, file: Express.Multer.File) {
  const dir = await ensureRecordingDir(recordingId);
  await rm(join(dir, 'parts'), { recursive: true, force: true }); // pieces of an older source must never be reused
  const dest = join(dir, `source${extname(file.filename)}`);
  await rename(file.path, dest);
  await rm(file.destination, { recursive: true, force: true });
  return dest;
}

recordingsRouter.post(
  '/import',
  upload.single('file'),
  h(async (req, res) => {
    const file = req.file;
    if (!file) throw badRequest('Fichier manquant');
    try {
      const body = parse(z.object({ title: z.string().max(200).optional(), language: z.string().min(2).max(10).optional(), folderId: z.string().optional(), glossary: z.string().max(2000).optional(), highQuality: z.enum(['true', 'false']).optional() }), req.body);
      await assertStorage(req.user!.id, { audio: true });
      if (body.folderId) await ownedFolder(req.user!.id, body.folderId);
      const title = (body.title ?? file.originalname.replace(/\.[^.]+$/, '')).slice(0, 200) || 'Import';
      const rec = await prisma.recording.create({
        data: { userId: req.user!.id, title, source: isDocumentExt(extname(file.originalname).slice(1).toLowerCase()) ? 'DOCUMENT' : 'IMPORT', language: body.language, folderId: body.folderId, status: 'UPLOADED', searchText: recSearchText(title, []), glossary: cleanGlossary(body.glossary), highQuality: body.highQuality === 'true', metadata: { originalName: file.originalname, bytes: file.size } },
      });
      const sourcePath = await adoptFile(rec.id, file);
      const job = await enqueue({ userId: req.user!.id, type: 'TRANSCRIBE', recordingId: rec.id, payload: { sourcePath, language: body.language ?? null } });
      res.status(202).json({ recording: rec, job });
    } catch (e) {
      await rm(file.destination, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
  }),
);

/* ----------------------------- resumable chunked import -----------------------------
 * Gros fichiers : envoi par morceaux de 8 Mo, reprenable après coupure (le serveur est la source de vérité :
 * la taille du fichier partiel sur disque = nombre d'octets reçus). Chaque morceau est idempotent. */
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const partPath = (id: string) => join(recordingDir(id), 'upload.part');

type UploadMeta = { name: string; size: number; ext: string };

async function ownedUpload(userId: string, id: string) {
  const rec = await ownedRecording(userId, id);
  const up = (rec.metadata as { upload?: UploadMeta }).upload;
  if (rec.status !== 'DRAFT' || !up) throw conflict('Cet envoi n’est plus en cours', 'UPLOAD_CLOSED');
  return { rec, up };
}
const receivedBytes = async (id: string) => (await stat(partPath(id)).catch(() => null))?.size ?? 0;

recordingsRouter.get('/uploads/config', h(async (_req, res) => void res.json({ maxBytes: MAX_BYTES, chunkBytes: UPLOAD_CHUNK_BYTES })));

recordingsRouter.post(
  '/uploads',
  h(async (req, res) => {
    const d = parse(z.object({ name: z.string().min(1).max(300), size: z.number().int().positive(), title: z.string().max(200).optional(), language: z.string().min(2).max(10).optional(), folderId: z.string().optional(), glossary: z.string().max(2000).optional(), highQuality: z.boolean().optional() }), req.body);
    const ext = extname(d.name).slice(1).toLowerCase();
    if (!ACCEPTED_EXTENSIONS.includes(ext)) throw badRequest(`Format non pris en charge (.${ext}). Formats : ${ACCEPTED_EXTENSIONS.join(', ')}`);
    if (d.size > MAX_BYTES) throw new HttpError(413, `Fichier trop volumineux (max ${env.MAX_UPLOAD_SIZE_MB} Mo)`, 'TOO_LARGE');
    await assertStorage(req.user!.id, { audio: true });
    if (d.folderId) await ownedFolder(req.user!.id, d.folderId);
    const title = (d.title ?? d.name.replace(/\.[^.]+$/, '')).slice(0, 200) || 'Import';
    const meta: UploadMeta = { name: d.name.slice(0, 300), size: d.size, ext };
    const rec = await prisma.recording.create({
      data: { userId: req.user!.id, title, source: isDocumentExt(ext) ? 'DOCUMENT' : 'IMPORT', language: d.language, folderId: d.folderId, status: 'DRAFT', searchText: recSearchText(title, []), glossary: cleanGlossary(d.glossary), highQuality: d.highQuality ?? false, metadata: { upload: meta } },
    });
    await ensureRecordingDir(rec.id);
    await writeFile(partPath(rec.id), '');
    res.status(201).json({ id: rec.id, received: 0, size: d.size, chunkBytes: UPLOAD_CHUNK_BYTES });
  }),
);

/** Where to resume from (after a dropped connection, a reload, or a server restart that wiped the partial file). */
recordingsRouter.get(
  '/uploads/:id',
  h(async (req, res) => {
    const { rec, up } = await ownedUpload(req.user!.id, String(req.params.id));
    await ensureRecordingDir(rec.id);
    if (!(await stat(partPath(rec.id)).catch(() => null))) await writeFile(partPath(rec.id), '');
    res.json({ id: rec.id, received: await receivedBytes(rec.id), size: up.size, chunkBytes: UPLOAD_CHUNK_BYTES });
  }),
);

recordingsRouter.put(
  '/uploads/:id',
  express.raw({ type: 'application/octet-stream', limit: UPLOAD_CHUNK_BYTES + 1024 * 1024 }),
  h(async (req, res) => {
    const { rec, up } = await ownedUpload(req.user!.id, String(req.params.id));
    const offset = parse(z.coerce.number().int().min(0), req.query.offset);
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) throw badRequest('Morceau vide');
    await ensureRecordingDir(rec.id);
    const have = await receivedBytes(rec.id);
    // Retry of a chunk that already arrived (or a client that lost track): tell the client where we really are.
    if (offset !== have) throw new HttpError(409, 'Décalage de l’envoi', 'OFFSET_MISMATCH', { received: have });
    if (have + body.length > up.size) throw badRequest('Plus de données que la taille annoncée');
    await appendFile(partPath(rec.id), body);
    res.json({ received: have + body.length });
  }),
);

recordingsRouter.post(
  '/uploads/:id/complete',
  h(async (req, res) => {
    const { rec, up } = await ownedUpload(req.user!.id, String(req.params.id));
    const have = await receivedBytes(rec.id);
    if (have !== up.size) throw new HttpError(409, 'Envoi incomplet', 'OFFSET_MISMATCH', { received: have });
    const dir = recordingDir(rec.id);
    await rm(join(dir, 'parts'), { recursive: true, force: true });
    const sourcePath = join(dir, `source.${up.ext}`);
    await rename(partPath(rec.id), sourcePath);
    const updated = await prisma.recording.update({ where: { id: rec.id }, data: { status: 'UPLOADED', metadata: { originalName: up.name, bytes: up.size } } });
    const job = await enqueue({ userId: req.user!.id, type: 'TRANSCRIBE', recordingId: rec.id, payload: { sourcePath, language: rec.language ?? null } });
    res.status(202).json({ recording: updated, job });
  }),
);

/** Re-attach audio to a failed recording whose temporary file was lost, then retry. */
recordingsRouter.post(
  '/:id/reimport',
  upload.single('file'),
  h(async (req, res) => {
    const file = req.file;
    if (!file) throw badRequest('Fichier manquant');
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    if (rec.status !== 'FAILED') {
      await rm(file.destination, { recursive: true, force: true }).catch(() => undefined);
      throw conflict('Seuls les enregistrements en échec peuvent être réimportés');
    }
    const last = await prisma.processingJob.findFirst({ where: { recordingId: rec.id, type: 'TRANSCRIBE' }, orderBy: { createdAt: 'desc' } });
    const prev = (last?.result ?? {}) as { donePieces?: number; totalSec?: number; srcBytes?: number };
    await removeRecordingBlobs(rec.id); // l'ancienne copie durable ne doit jamais masquer le nouveau fichier
    const sourcePath = await adoptFile(rec.id, file);
    // Même fichier que celui perdu (même durée et même taille) : on garde les morceaux déjà transcrits et on reprend à la suite.
    // Sinon (autre fichier, ou aucune empreinte connue), on repart de zéro pour ne jamais mélanger deux sources.
    let keep = 0;
    if (prev.donePieces && prev.totalSec && prev.srcBytes && file.size === prev.srcBytes) {
      const dur = await probeDuration(sourcePath).catch(() => 0);
      if (Math.abs(dur - prev.totalSec) <= 1) keep = prev.donePieces;
    }
    if (!keep) await prisma.transcriptSegment.deleteMany({ where: { recordingId: rec.id } });
    await prisma.recording.update({ where: { id: rec.id }, data: { status: 'UPLOADED', metadata: {} } });
    const job = await prisma.processingJob.create({
      data: { userId: req.user!.id, recordingId: rec.id, type: 'TRANSCRIBE', payload: { sourcePath, language: rec.language }, ...(keep ? { result: { donePieces: keep } } : {}) },
    });
    kick(); // la transcription repart d'elle-même, sans autre action de l'utilisateur
    res.status(202).json({ job, resumed: keep > 0 });
  }),
);

/**
 * "Relancer": a paused (quota) transcription resumes immediately; a failed one restarts from the first piece that was not
 * transcribed yet (already saved segments are kept). If the temporary audio is gone, the user must re-import it.
 */
recordingsRouter.post(
  '/:id/retry',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    if (rec.status === 'QUOTA_WAIT') {
      const waiting = await prisma.processingJob.findFirst({ where: { recordingId: rec.id, status: 'WAITING_QUOTA' }, orderBy: { createdAt: 'desc' } });
      if (waiting) await resumeNow(waiting.id);
      return void res.status(202).json({ job: waiting });
    }
    if (rec.status !== 'FAILED') throw conflict('Seules les transcriptions en échec ou en pause peuvent être relancées');
    const last = await prisma.processingJob.findFirst({ where: { recordingId: rec.id, type: 'TRANSCRIBE' }, orderBy: { createdAt: 'desc' } });
    if (!last) throw new HttpError(409, 'Aucun traitement à relancer : réimportez le fichier.', 'FILE_LOST');
    const job = await retryFailedJob(req.user!.id, last);
    res.status(202).json({ job });
  }),
);

recordingsRouter.get(
  '/:id/jobs',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    res.json({ jobs: await prisma.processingJob.findMany({ where: { recordingId: rec.id }, orderBy: { createdAt: 'desc' }, take: 10 }) });
  }),
);

/* ----------------------------- folders ----------------------------- */
export async function ownedFolder(userId: string, id: string) {
  const f = await prisma.folder.findFirst({ where: { id, userId } });
  if (!f) throw notFound('Dossier introuvable');
  return f;
}

/** Profondeur maximale de l'arborescence (dossier racine = 1). */
export const FOLDER_MAX_DEPTH = 8;

/** Identifiants d'un dossier et de tous ses sous-dossiers (à n'importe quelle profondeur), limités à l'utilisateur. */
export async function folderTreeIds(userId: string, rootId: string): Promise<string[]> {
  const all = await prisma.folder.findMany({ where: { userId }, select: { id: true, parentId: true } });
  const kids = new Map<string, string[]>();
  for (const f of all) if (f.parentId) kids.set(f.parentId, [...(kids.get(f.parentId) ?? []), f.id]);
  const out: string[] = [];
  const queue = [rootId];
  while (queue.length) {
    const id = queue.shift()!;
    if (out.includes(id)) continue; // garde-fou contre un cycle accidentel
    out.push(id);
    queue.push(...(kids.get(id) ?? []));
  }
  return out;
}

/** Nombre de niveaux au-dessus d'un dossier (lui compris) : détecte aussi les cycles. */
async function depthOf(userId: string, id: string | null): Promise<number> {
  const all = new Map((await prisma.folder.findMany({ where: { userId }, select: { id: true, parentId: true } })).map((f) => [f.id, f.parentId]));
  let depth = 0;
  const seen = new Set<string>();
  for (let cur = id; cur; cur = all.get(cur) ?? null) {
    if (seen.has(cur)) throw badRequest('Arborescence invalide (boucle détectée)');
    seen.add(cur);
    depth++;
  }
  return depth;
}

/** Hauteur du sous-arbre d'un dossier (lui compris). */
async function heightOf(userId: string, id: string): Promise<number> {
  const all = await prisma.folder.findMany({ where: { userId }, select: { id: true, parentId: true } });
  const kids = new Map<string, string[]>();
  for (const f of all) if (f.parentId) kids.set(f.parentId, [...(kids.get(f.parentId) ?? []), f.id]);
  const walk = (x: string, seen: Set<string>): number => (seen.has(x) ? 0 : 1 + Math.max(0, ...(kids.get(x) ?? []).map((k) => walk(k, new Set([...seen, x])))));
  return walk(id, new Set());
}

export const foldersRouter = Router();
foldersRouter.use(requireAuth);
foldersRouter.get('/', h(async (req, res) => {
  const folders = await prisma.folder.findMany({ where: { userId: req.user!.id }, orderBy: { name: 'asc' }, include: { _count: { select: { recordings: true } } } });
  res.json({ folders });
}));
foldersRouter.post('/', h(async (req, res) => {
  const d = parse(folderSchema, req.body);
  if (d.parentId) {
    await ownedFolder(req.user!.id, d.parentId);
    if ((await depthOf(req.user!.id, d.parentId)) >= FOLDER_MAX_DEPTH) throw badRequest(`Un dossier ne peut pas être imbriqué sur plus de ${FOLDER_MAX_DEPTH} niveaux`);
  }
  res.status(201).json({ folder: await prisma.folder.create({ data: { userId: req.user!.id, name: d.name.trim(), color: d.color, parentId: d.parentId ?? null } }) });
}));
foldersRouter.patch('/:id', h(async (req, res) => {
  const f = await ownedFolder(req.user!.id, String(req.params.id));
  const d = parse(folderSchema.partial(), req.body);
  if (d.parentId) {
    if (d.parentId === f.id) throw badRequest('Un dossier ne peut pas être son propre parent');
    await ownedFolder(req.user!.id, d.parentId);
    if ((await folderTreeIds(req.user!.id, f.id)).includes(d.parentId)) throw badRequest('Un dossier ne peut pas être déplacé dans l’un de ses sous-dossiers');
    if ((await depthOf(req.user!.id, d.parentId)) + (await heightOf(req.user!.id, f.id)) > FOLDER_MAX_DEPTH) throw badRequest(`Un dossier ne peut pas être imbriqué sur plus de ${FOLDER_MAX_DEPTH} niveaux`);
  }
  res.json({ folder: await prisma.folder.update({ where: { id: f.id }, data: { ...d, ...(d.name !== undefined ? { name: d.name.trim() } : {}) } }) });
}));
foldersRouter.delete('/:id', h(async (req, res) => {
  const f = await ownedFolder(req.user!.id, String(req.params.id));
  // Rien n'est supprimé avec le dossier : sous-dossiers et enregistrements remontent d'un niveau (ou sortent des dossiers si c'était un dossier racine).
  await prisma.$transaction([
    prisma.folder.updateMany({ where: { parentId: f.id, userId: req.user!.id }, data: { parentId: f.parentId } }),
    prisma.recording.updateMany({ where: { folderId: f.id, userId: req.user!.id }, data: { folderId: f.parentId } }),
    prisma.folder.delete({ where: { id: f.id } }),
  ]);
  res.status(204).end();
}));

/* ----------------------------- dashboard ----------------------------- */
export const dashboardRouter = Router();
dashboardRouter.use(requireAuth);
dashboardRouter.get(
  '/',
  h(async (req, res) => {
    const userId = req.user!.id;
    const [rec, dur, summaries, sheets, quizzes, attempts, cards, due, recent, favorites, jobs, integrations, user, usage] = await Promise.all([
      prisma.recording.count({ where: { userId } }),
      prisma.recording.aggregate({ where: { userId, status: 'COMPLETED' }, _sum: { durationSec: true } }),
      prisma.document.count({ where: { userId, type: 'SUMMARY' } }),
      prisma.document.count({ where: { userId, type: 'STUDY_SHEET' } }),
      prisma.quiz.count({ where: { userId } }),
      prisma.quizAttempt.findMany({ where: { userId }, select: { score: true, total: true }, take: 200, orderBy: { createdAt: 'desc' } }),
      prisma.flashcard.count({ where: { userId } }),
      prisma.flashcard.count({ where: { userId, nextReviewAt: { lte: new Date() } } }),
      prisma.recording.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 6, select: { id: true, title: true, status: true, durationSec: true, createdAt: true, favorite: true, source: true } }),
      prisma.recording.findMany({ where: { userId, favorite: true }, orderBy: { updatedAt: 'desc' }, take: 6, select: { id: true, title: true, status: true, durationSec: true } }),
      prisma.processingJob.findMany({ where: { userId, status: { in: ['QUEUED', 'RUNNING', 'WAITING_QUOTA', 'FAILED'] } }, orderBy: { createdAt: 'desc' }, take: 8, select: { id: true, type: true, status: true, progress: true, error: true, recordingId: true, runAfter: true } }),
      prisma.integration.findMany({ where: { userId }, select: { provider: true, workspaceName: true, status: true } }),
      prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { limits: true } }),
      usageToday(userId),
    ]);
    const answered = attempts.reduce((a, b) => a + b.total, 0);
    const correct = attempts.reduce((a, b) => a + b.score, 0);
    res.json({
      counts: { recordings: rec, totalSeconds: dur._sum.durationSec ?? 0, summaries, studySheets: sheets, quizzes, flashcards: cards },
      learning: { attempts: attempts.length, accuracy: answered ? correct / answered : null, flashcardsDue: due },
      recent, favorites, jobs, integrations,
      quota: { limits: resolveLimits(user.limits), used: usage },
    });
  }),
);

/** Remove stale scratch folders at boot (e.g. leftovers after a crash). */
export async function cleanupTmp() {
  // Envois par morceaux abandonnés depuis plus de 24 h : on supprime la ligne (le dossier est nettoyé ci-dessous).
  const stale = await prisma.recording.findMany({ where: { status: 'DRAFT', updatedAt: { lt: new Date(Date.now() - 24 * 3600e3) } }, select: { id: true, metadata: true } });
  for (const r of stale) if ((r.metadata as { upload?: unknown }).upload) { await prisma.recording.delete({ where: { id: r.id } }).catch(() => undefined); await removeRecordingDir(r.id).catch(() => undefined); }
  const root = recordingDir('x').replace(/[\\/]x$/, '');
  const { readdir } = await import('node:fs/promises');
  const entries = await readdir(root).catch(() => [] as string[]);
  for (const e of entries) {
    const p = join(root, e);
    const s = await stat(p).catch(() => null);
    if (s && Date.now() - s.mtimeMs > 24 * 3600e3) await rm(p, { recursive: true, force: true });
  }
}
