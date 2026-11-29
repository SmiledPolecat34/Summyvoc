import { readFile } from 'node:fs/promises';
import { extractText, getDocumentProxy } from 'unpdf';

/**
 * Import de documents (PDF avec texte) : le texte est découpé en passages stockés comme des segments de transcription,
 * ce qui donne gratuitement comptes rendus, fiches, quiz, flashcards, chat et recherche.
 * Repère d'un passage = numéro de page (startSec = endSec = page).
 */

export const MAX_DOCUMENT_CHARS = 3_000_000; // ~3 Mo de texte : au-delà, ce n'est plus un document d'étude raisonnable
export const MAX_DOCUMENT_PAGES = 3000;
const CHUNK_CHARS = 700;

export interface DocPassage { page: number; text: string }

/** Remet le texte brut d'une page au propre : césures, retours à la ligne parasites, espaces. */
export function normalizePageText(raw: string): string {
  return raw
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/(\p{L})-\n(\p{Ll})/gu, '$1$2') // mot coupé en fin de ligne
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Découpe une page en passages d'environ CHUNK_CHARS, sur les fins de phrase quand c'est possible. */
export function chunkText(text: string, max = CHUNK_CHARS): string[] {
  const paragraphs = text.split(/\n{2,}/).map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  const out: string[] = [];
  let cur = '';
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
  for (const para of paragraphs) {
    const sentences = para.split(/(?<=[.!?…:;])\s+(?=[\p{Lu}\p{N}«"“(\[])/u);
    for (let s of sentences) {
      while (s.length > max * 1.5) { // phrase interminable (tableau, liste sans ponctuation) : coupe aux espaces
        const cut = s.lastIndexOf(' ', max);
        const at = cut > max * 0.5 ? cut : max;
        if (cur) push();
        out.push(s.slice(0, at).trim());
        s = s.slice(at).trim();
      }
      if (cur && cur.length + s.length + 1 > max) push();
      cur += (cur ? ' ' : '') + s;
    }
    if (cur.length > max * 0.6) push(); // fin de paragraphe : on ferme le passage s'il est déjà bien rempli
  }
  push();
  return out;
}

export class NoTextError extends Error {}
export class TooLargeError extends Error {}

/** Lit un PDF et renvoie ses passages (page + texte). */
export async function extractPdf(path: string): Promise<{ pages: number; passages: DocPassage[] }> {
  const data = new Uint8Array(await readFile(path));
  const pdf = await getDocumentProxy(data);
  if (pdf.numPages > MAX_DOCUMENT_PAGES) throw new TooLargeError(`Ce PDF a ${pdf.numPages} pages (maximum ${MAX_DOCUMENT_PAGES}).`);
  const { text } = await extractText(pdf, { mergePages: false });
  const perPage = Array.isArray(text) ? text : [text];
  const passages: DocPassage[] = [];
  let chars = 0;
  perPage.forEach((raw, i) => {
    for (const t of chunkText(normalizePageText(raw))) {
      chars += t.length;
      passages.push({ page: i + 1, text: t });
    }
  });
  if (chars < 30) throw new NoTextError('Ce PDF ne contient pas de texte exploitable (document scanné ou fait d’images). La reconnaissance de texte sur image (OCR) n’est pas prise en charge.');
  if (chars > MAX_DOCUMENT_CHARS) throw new TooLargeError('Ce document contient trop de texte pour être importé (maximum environ 3 millions de caractères).');
  return { pages: pdf.numPages, passages };
}
