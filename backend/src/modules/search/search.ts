import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { normalizeForSearch } from '@summyvoc/shared';
import { h, parse, prisma } from '../../shared/core.js';
import { requireAuth } from '../auth/auth.js';

/** Dates as UTC `timestamp` (see jobs/queue.ts: avoids session-time-zone reinterpretation). */
const utc = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

export const searchRouter = Router();
searchRouter.use(requireAuth);

export interface SnippetPart { text: string; match: boolean }

/** Words (>=2 chars) of the query, normalised (no accents/case). */
export function queryWords(q: string): string[] {
  return [...new Set(normalizeForSearch(q).match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 8);
}

/** Builds a highlighted excerpt. `original` and `normalised` have identical lengths by construction. */
export function makeSnippet(original: string, normalised: string, words: string[], radius = 90): SnippetPart[] {
  let first = -1;
  for (const w of words) {
    const i = normalised.indexOf(w);
    if (i !== -1 && (first === -1 || i < first)) first = i;
  }
  const start = Math.max(0, (first === -1 ? 0 : first) - radius);
  const end = Math.min(original.length, (first === -1 ? 0 : first) + radius * 2);
  const slice = original.slice(start, end);
  const nslice = normalised.slice(start, end);
  const marks: [number, number][] = [];
  for (const w of words) {
    let from = 0;
    for (;;) {
      const i = nslice.indexOf(w, from);
      if (i === -1) break;
      marks.push([i, i + w.length]);
      from = i + w.length;
    }
  }
  marks.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const m of marks) {
    const last = merged[merged.length - 1];
    if (last && m[0] <= last[1]) last[1] = Math.max(last[1], m[1]);
    else merged.push([...m]);
  }
  const parts: SnippetPart[] = [];
  let pos = 0;
  if (start > 0) parts.push({ text: '…', match: false });
  for (const [a, b] of merged) {
    if (a > pos) parts.push({ text: slice.slice(pos, a), match: false });
    parts.push({ text: slice.slice(a, b), match: true });
    pos = b;
  }
  if (pos < slice.length) parts.push({ text: slice.slice(pos), match: false });
  if (end < original.length) parts.push({ text: '…', match: false });
  return parts;
}

const querySchema = z.object({
  q: z.string().min(2).max(120),
  types: z.string().optional(), // comma list: recording,transcript,summary,study,folder
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  language: z.string().max(10).optional(),
  folderId: z.string().optional(),
  sort: z.enum(['relevance', 'date']).default('relevance'),
  limit: z.coerce.number().int().min(1).max(60).default(30),
});

type Row = { id: string; recordingId: string; title: string; text: string; searchText: string; startSec: number | null; createdAt: Date; language: string | null; rank: number; docType?: string; isDoc?: boolean };

searchRouter.get(
  '/search',
  h(async (req, res) => {
    const f = parse(querySchema, req.query);
    const userId = req.user!.id;
    const words = queryWords(f.q);
    if (words.length === 0) return void res.json({ results: [] });
    const tsq = words.map((w) => `${w}:*`).join(' & ');
    const types = new Set((f.types ?? 'recording,transcript,summary,study,folder').split(','));

    const recFilter = Prisma.sql`
      ${f.from ? Prisma.sql`AND r."createdAt" >= ${utc(f.from)}` : Prisma.empty}
      ${f.to ? Prisma.sql`AND r."createdAt" <= ${utc(f.to)}` : Prisma.empty}
      ${f.language ? Prisma.sql`AND r.language = ${f.language}` : Prisma.empty}
      ${f.folderId ? Prisma.sql`AND r."folderId" = ${f.folderId}` : Prisma.empty}`;
    const order = f.sort === 'date' ? Prisma.sql`r."createdAt" DESC` : Prisma.sql`rank DESC, r."createdAt" DESC`;
    const results: unknown[] = [];

    if (types.has('recording')) {
      const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
        SELECT r.id, r.id AS "recordingId", r.title, r.title AS text, r."searchText", NULL::float AS "startSec", r."createdAt", r.language,
               ts_rank(to_tsvector('simple', r."searchText"), to_tsquery('simple', ${tsq})) AS rank
        FROM "Recording" r WHERE r."userId" = ${userId} AND to_tsvector('simple', r."searchText") @@ to_tsquery('simple', ${tsq}) ${recFilter}
        ORDER BY ${order} LIMIT ${f.limit}`);
      for (const r of rows) results.push({ kind: 'recording', recordingId: r.recordingId, title: r.title, snippet: makeSnippet(r.title, normalizeForSearch(r.title), words), date: r.createdAt, language: r.language, rank: r.rank });
    }
    if (types.has('transcript')) {
      const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
        SELECT s.id, s."recordingId", r.title, s.text, s."searchText", s."startSec", r."createdAt", r.language, (r.source = 'DOCUMENT') AS "isDoc",
               ts_rank(to_tsvector('simple', s."searchText"), to_tsquery('simple', ${tsq})) AS rank
        FROM "TranscriptSegment" s JOIN "Recording" r ON r.id = s."recordingId"
        WHERE r."userId" = ${userId} AND to_tsvector('simple', s."searchText") @@ to_tsquery('simple', ${tsq}) ${recFilter}
        ORDER BY ${order} LIMIT ${f.limit}`);
      for (const r of rows) results.push({ kind: 'transcript', recordingId: r.recordingId, title: r.title, startSec: r.startSec, isDoc: Boolean(r.isDoc), snippet: makeSnippet(r.text, r.searchText, words), date: r.createdAt, language: r.language, rank: r.rank });
    }
    const docTypes = [types.has('summary') ? 'SUMMARY' : null, types.has('study') ? 'STUDY_SHEET' : null].filter((x): x is string => x !== null);
    if (docTypes.length) {
      const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
        SELECT d.id, d."recordingId", r.title, d."contentMd" AS text, d."searchText", NULL::float AS "startSec", r."createdAt", r.language, d.type::text AS "docType",
               ts_rank(to_tsvector('simple', d."searchText"), to_tsquery('simple', ${tsq})) AS rank
        FROM "Document" d JOIN "Recording" r ON r.id = d."recordingId"
        WHERE d."userId" = ${userId} AND d.type::text IN (${Prisma.join(docTypes)}) AND to_tsvector('simple', d."searchText") @@ to_tsquery('simple', ${tsq}) ${recFilter}
        ORDER BY ${order} LIMIT ${f.limit}`);
      for (const r of rows) results.push({ kind: r.docType === 'SUMMARY' ? 'summary' : 'study', recordingId: r.recordingId, documentId: r.id, title: r.title, snippet: makeSnippet(r.text, r.searchText, words), date: r.createdAt, language: r.language, rank: r.rank });
    }
    if (types.has('folder') && !f.from && !f.to && !f.language) {
      const folders = await prisma.folder.findMany({ where: { userId } });
      for (const fo of folders) {
        const n = normalizeForSearch(fo.name);
        if (words.every((w) => n.includes(w))) results.push({ kind: 'folder', folderId: fo.id, title: fo.name, snippet: makeSnippet(fo.name, n, words), date: fo.createdAt, rank: 1 });
      }
    }

    const sorted = (results as { rank: number; date: Date }[]).sort((a, b) => (f.sort === 'date' ? +new Date(b.date) - +new Date(a.date) : b.rank - a.rank));
    res.json({ results: sorted.slice(0, f.limit) });
  }),
);
