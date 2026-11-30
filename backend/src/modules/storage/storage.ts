import { Router } from 'express';
import { z } from 'zod';
import { HttpError, h, parse, prisma, resolveLimits } from '../../shared/core.js';
import { requireAuth } from '../auth/auth.js';
import { removeRecordingDir } from '../transcription/handler.js';
import { assertCloud, cloudSummaryFor, releaseCloud } from './cloud.js';

/**
 * Stockage = taille des données textuelles de l'utilisateur dans la base (transcriptions, documents, versions,
 * flashcards, quiz, chats). L'audio n'est jamais conservé : il est supprimé après la transcription.
 * Les tailles sont calculées avec octet_length() : une estimation fidèle du contenu, hors index et surcoût interne de Postgres.
 */
export const storageRouter = Router();
storageRouter.use(requireAuth);

const MB = 1024 * 1024;

interface Breakdown { transcripts: number; documents: number; flashcards: number; quizzes: number; chats: number; other: number }

async function breakdownFor(userId: string): Promise<Breakdown> {
  const rows = await prisma.$queryRaw<{ transcripts: bigint; documents: bigint; flashcards: bigint; quizzes: bigint; chats: bigint; other: bigint }[]>`
    SELECT
      (SELECT COALESCE(SUM(octet_length(s."text") + octet_length(s."searchText") + 40), 0) FROM "TranscriptSegment" s JOIN "Recording" r ON r.id = s."recordingId" WHERE r."userId" = ${userId})::bigint AS transcripts,
      ((SELECT COALESCE(SUM(octet_length(d."contentMd") + octet_length(d."searchText") + octet_length(d."params"::text) + 100), 0) FROM "Document" d WHERE d."userId" = ${userId})
        + (SELECT COALESCE(SUM(octet_length(v."contentMd") + 60), 0) FROM "DocumentVersion" v JOIN "Document" d ON d.id = v."documentId" WHERE d."userId" = ${userId}))::bigint AS documents,
      (SELECT COALESCE(SUM(octet_length(f."front") + octet_length(f."back") + 80), 0) FROM "Flashcard" f WHERE f."userId" = ${userId})::bigint AS flashcards,
      ((SELECT COALESCE(SUM(octet_length(q."questions"::text) + octet_length(q."params"::text) + octet_length(q."title") + 80), 0) FROM "Quiz" q WHERE q."userId" = ${userId})
        + (SELECT COALESCE(SUM(octet_length(a."answers"::text) + octet_length(a."results"::text) + 60), 0) FROM "QuizAttempt" a WHERE a."userId" = ${userId}))::bigint AS quizzes,
      ((SELECT COALESCE(SUM(octet_length(m."content") + octet_length(m."sources"::text) + 60), 0) FROM "ChatMessage" m JOIN "ChatConversation" c ON c.id = m."conversationId" WHERE c."userId" = ${userId})
        + (SELECT COALESCE(SUM(octet_length(c."title") + 60), 0) FROM "ChatConversation" c WHERE c."userId" = ${userId}))::bigint AS chats,
      (SELECT COALESCE(SUM(octet_length(r."title") + octet_length(r."searchText") + octet_length(r."metadata"::text) + 120), 0) FROM "Recording" r WHERE r."userId" = ${userId})::bigint AS other
  `;
  const r = rows[0]!;
  return { transcripts: Number(r.transcripts), documents: Number(r.documents), flashcards: Number(r.flashcards), quizzes: Number(r.quizzes), chats: Number(r.chats), other: Number(r.other) };
}

const sum = (b: Breakdown) => b.transcripts + b.documents + b.flashcards + b.quizzes + b.chats + b.other;

async function summaryFor(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { limits: true } });
  const quotaBytes = resolveLimits(user.limits).storageMb * MB;
  const breakdown = await breakdownFor(userId);
  const usedBytes = sum(breakdown);
  return { quotaBytes, usedBytes, remainingBytes: Math.max(0, quotaBytes - usedBytes), breakdown };
}

/**
 * Bloque la création de nouveaux contenus quand le quota de stockage est atteint (supprimer libère de la place).
 * `audio: true` (import, envoi, enregistrement) vérifie aussi le stockage cloud où l'audio attend son traitement.
 */
export async function assertStorage(userId: string, opts: { audio?: boolean } = {}) {
  const s = await summaryFor(userId);
  if (s.usedBytes >= s.quotaBytes) {
    throw new HttpError(413, 'Stockage plein : supprimez des enregistrements ou videz des éléments dans « Stockage » pour libérer de la place.', 'STORAGE_FULL');
  }
  if (opts.audio) await assertCloud(userId);
}

storageRouter.get('/summary', h(async (req, res) => void res.json(await summaryFor(req.user!.id))));

storageRouter.get(
  '/',
  h(async (req, res) => {
    const userId = req.user!.id;
    const [summary, cloud, rows] = await Promise.all([
      summaryFor(userId),
      cloudSummaryFor(userId),
      prisma.$queryRaw<{ id: string; title: string; source: string; status: string; durationSec: number; createdAt: Date; folderName: string | null; transcripts: bigint; documents: bigint; flashcards: bigint; other: bigint }[]>`
        SELECT r.id, r.title, r.source::text AS source, r.status::text AS status, r."durationSec", r."createdAt", fo.name AS "folderName",
          COALESCE((SELECT SUM(octet_length(s."text") + octet_length(s."searchText") + 40) FROM "TranscriptSegment" s WHERE s."recordingId" = r.id), 0)::bigint AS transcripts,
          (COALESCE((SELECT SUM(octet_length(d."contentMd") + octet_length(d."searchText") + octet_length(d."params"::text) + 100) FROM "Document" d WHERE d."recordingId" = r.id), 0)
            + COALESCE((SELECT SUM(octet_length(v."contentMd") + 60) FROM "DocumentVersion" v JOIN "Document" d ON d.id = v."documentId" WHERE d."recordingId" = r.id), 0))::bigint AS documents,
          COALESCE((SELECT SUM(octet_length(f."front") + octet_length(f."back") + 80) FROM "Flashcard" f WHERE f."recordingId" = r.id), 0)::bigint AS flashcards,
          (octet_length(r."title") + octet_length(r."searchText") + octet_length(r."metadata"::text) + 120)::bigint AS other
        FROM "Recording" r LEFT JOIN "Folder" fo ON fo.id = r."folderId"
        WHERE r."userId" = ${userId}
      `,
    ]);
    const recordings = rows
      .map((r) => {
        const t = Number(r.transcripts), d = Number(r.documents), f = Number(r.flashcards), o = Number(r.other);
        return { id: r.id, title: r.title, source: r.source, status: r.status, durationSec: r.durationSec, createdAt: r.createdAt, folderName: r.folderName, transcriptBytes: t, documentBytes: d, flashcardBytes: f, totalBytes: t + d + f + o };
      })
      .sort((a, b) => b.totalBytes - a.totalBytes);
    res.json({ ...summary, cloud, recordings });
  }),
);

/** Fichiers audio de l'utilisateur conservés dans le stockage cloud (en attente de traitement). */
storageRouter.get('/cloud', h(async (req, res) => void res.json(await cloudSummaryFor(req.user!.id))));

/** Libère les copies cloud (toutes, ou celles indiquées) sans supprimer les enregistrements ni leurs transcriptions. */
storageRouter.post(
  '/cloud/release',
  h(async (req, res) => {
    const { ids } = parse(z.object({ ids: z.array(z.string()).min(1).max(500).optional() }), req.body ?? {});
    const result = await releaseCloud(req.user!.id, ids);
    res.json({ ...result, cloud: await cloudSummaryFor(req.user!.id) });
  }),
);

/** Supprime plusieurs enregistrements d'un coup (cascade : transcription, documents, flashcards, traitements, exports). */
storageRouter.post(
  '/recordings/delete',
  h(async (req, res) => {
    const { ids } = parse(z.object({ ids: z.array(z.string()).min(1).max(500) }), req.body);
    const owned = await prisma.recording.findMany({ where: { userId: req.user!.id, id: { in: ids } }, select: { id: true } });
    const okIds = owned.map((r) => r.id);
    await prisma.recording.deleteMany({ where: { id: { in: okIds }, userId: req.user!.id } });
    await Promise.all(okIds.map((id) => removeRecordingDir(id).catch(() => undefined)));
    res.json({ deleted: okIds.length, ...(await summaryFor(req.user!.id)) });
  }),
);

/** Libère de la place sans toucher aux enregistrements : quiz, conversations de chat, anciennes versions de documents. */
storageRouter.post(
  '/purge',
  h(async (req, res) => {
    const userId = req.user!.id;
    const { what } = parse(z.object({ what: z.enum(['quizzes', 'chats', 'versions']) }), req.body);
    if (what === 'quizzes') await prisma.quiz.deleteMany({ where: { userId } }); // cascade : tentatives
    else if (what === 'chats') await prisma.chatConversation.deleteMany({ where: { userId } }); // cascade : messages
    else await prisma.$executeRaw`DELETE FROM "DocumentVersion" v USING "Document" d WHERE v."documentId" = d.id AND d."userId" = ${userId} AND v."version" < d."version"`;
    res.json(await summaryFor(userId));
  }),
);
