import { Prisma } from '@prisma/client';
import { formatPosition, normalizeForSearch } from '@summyvoc/shared';
import { env } from '../../config/env.js';
import { notFound, prisma } from '../../shared/core.js';

export interface Seg {
  recordingId: string;
  position: number;
  startSec: number;
  endSec: number;
  text: string;
}

/** Loads segments for recordings owned by the user. Unknown/foreign ids => 404 (no IDOR leak). */
export async function loadOwnedTranscripts(userId: string, recordingIds: string[]) {
  const recs = await prisma.recording.findMany({ where: { userId, id: { in: recordingIds } }, select: { id: true, title: true, source: true } });
  if (recs.length !== new Set(recordingIds).size) throw notFound('Enregistrement introuvable');
  const segments = await prisma.transcriptSegment.findMany({
    where: { recordingId: { in: recs.map((r) => r.id) } },
    orderBy: [{ recordingId: 'asc' }, { position: 'asc' }],
    select: { recordingId: true, position: true, startSec: true, endSec: true, text: true },
  });
  // Documents : le « temps » d'un segment est son numéro de page (repère « p. N » au lieu d'un horodatage).
  const docIds = new Set(recs.filter((r) => r.source === 'DOCUMENT').map((r) => r.id));
  return { recs, segments, docIds };
}

export const line = (s: Seg, multi: boolean, titles?: Map<string, string>, docIds?: Set<string>) =>
  `[${multi ? `${titles?.get(s.recordingId) ?? s.recordingId} @ ` : ''}${formatPosition(s.startSec, docIds?.has(s.recordingId) ?? false)}] ${s.text}`;

export function segmentsToPrompt(segments: Seg[], titles?: Map<string, string>, docIds?: Set<string>): string {
  const multi = new Set(segments.map((s) => s.recordingId)).size > 1;
  return segments.map((s) => line(s, multi, titles, docIds)).join('\n');
}

/** Splits transcript text into chunks of at most maxChars, on line boundaries. */
export function chunkLines(lines: string[], maxChars: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const l of lines) {
    if (cur.length + l.length + 1 > maxChars && cur) {
      out.push(cur);
      cur = '';
    }
    cur += (cur ? '\n' : '') + l;
  }
  if (cur) out.push(cur);
  return out;
}

export interface Retrieved {
  text: string;
  sources: { recordingId: string; title: string; startSec: number; endSec: number; text: string; isDoc: boolean }[];
  mode: 'full' | 'fts' | 'overview';
}

export const FULL_CONTEXT_CHARS = env.AI_MAX_INPUT_CHARS;

function toTsQuery(q: string): string | null {
  const words = normalizeForSearch(q).match(/[\p{L}\p{N}]{3,}/gu);
  if (!words?.length) return null;
  // OR semantics + prefix matching: recall matters more than precision for RAG.
  return [...new Set(words)].slice(0, 12).map((w) => `${w}:*`).join(' | ');
}

/**
 * Light RAG: short material goes in whole; otherwise PostgreSQL full-text search picks the best
 * segments (plus neighbours for continuity). Falls back to an evenly spread overview.
 */
export async function retrieveContext(userId: string, recordingIds: string[], query: string, budget = env.AI_MAX_INPUT_CHARS): Promise<Retrieved> {
  const { recs, segments, docIds } = await loadOwnedTranscripts(userId, recordingIds);
  const titles = new Map(recs.map((r) => [r.id, r.title]));
  const total = segments.reduce((a, s) => a + s.text.length, 0);
  const toSrc = (s: Seg) => ({ recordingId: s.recordingId, title: titles.get(s.recordingId) ?? '', startSec: s.startSec, endSec: s.endSec, text: s.text, isDoc: docIds.has(s.recordingId) });

  if (total <= FULL_CONTEXT_CHARS) return { text: segmentsToPrompt(segments, titles, docIds), sources: segments.map(toSrc), mode: 'full' };

  let picked: Seg[] = [];
  const tsq = toTsQuery(query);
  if (tsq) {
    const rows = await prisma.$queryRaw<{ recordingId: string; position: number }[]>(Prisma.sql`
      SELECT "recordingId", position FROM "TranscriptSegment"
      WHERE "recordingId" IN (${Prisma.join(recs.map((r) => r.id))})
        AND to_tsvector('simple', "searchText") @@ to_tsquery('simple', ${tsq})
      ORDER BY ts_rank(to_tsvector('simple', "searchText"), to_tsquery('simple', ${tsq})) DESC
      LIMIT 25`);
    const wanted = new Set<string>();
    for (const r of rows) for (const d of [-1, 0, 1]) wanted.add(`${r.recordingId}:${r.position + d}`);
    picked = segments.filter((s) => wanted.has(`${s.recordingId}:${s.position}`));
  }
  let mode: Retrieved['mode'] = 'fts';
  if (picked.length === 0) {
    mode = 'overview';
    const step = Math.max(1, Math.floor(segments.length / 40));
    picked = segments.filter((_, i) => i % step === 0);
  }
  // Respect the character budget (keep order stable).
  let used = 0;
  const kept: Seg[] = [];
  for (const s of picked) {
    if (used + s.text.length > budget) break;
    used += s.text.length;
    kept.push(s);
  }
  return { text: segmentsToPrompt(kept, titles, docIds), sources: kept.map(toSrc), mode };
}
