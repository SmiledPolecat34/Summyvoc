/**
 * Aides pour la qualité de transcription : glossaire / contexte envoyés à Whisper (champ `prompt`)
 * et filtrage des segments inventés par le modèle dans les silences.
 */
import { normalizeForSearch } from '@summyvoc/shared';

/** Segment tel que renvoyé par Whisper (verbose_json) : les indicateurs de confiance sont facultatifs. */
export interface RawSegment {
  start: number;
  end: number;
  text: string;
  no_speech_prob?: number;
  avg_logprob?: number;
  compression_ratio?: number;
}

/** Glossaire saisi par l'utilisateur : une liste de mots/expressions, une par ligne ou séparés par des virgules. */
export function cleanGlossary(raw?: string | null): string {
  return (raw ?? '')
    .replace(/[\r\n;]+/g, ',')
    .replace(/\s+/g, ' ')
    .replace(/(\s*,\s*)+/g, ', ')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .slice(0, 500);
}

/**
 * Prompt Whisper (limité à ~224 jetons) : vocabulaire attendu + fin du morceau précédent.
 * Le glossaire oriente l'orthographe des noms propres / sigles ; le contexte garde la continuité (ponctuation, noms).
 */
export function buildPrompt(glossary: string | null | undefined, previousText = ''): string | undefined {
  const g = cleanGlossary(glossary);
  const flat = previousText.replace(/\s+/g, ' ').trim();
  let ctx = flat.slice(-220);
  if (flat.length > 220) {
    const i = ctx.indexOf(' '); // ne pas commencer au milieu d'un mot
    if (i > 0) ctx = ctx.slice(i + 1);
  }
  const parts = [g ? `Vocabulaire : ${g}.` : '', ctx].filter(Boolean);
  return parts.length ? parts.join(' ') : undefined;
}

/** Phrases que Whisper « sort » volontiers du silence (sous-titrage, remerciements…). */
const HALLUCINATIONS = [
  /sous-?titr(?:age|ages|és?|ées?)\s+(?:par|st|fait|réalisé)/i,
  /sous-titres?\s+réalisés?\s+par/i,
  /merci\s+d['’]avoir\s+regardé/i,
  /thanks\s+for\s+watching/i,
  /amara\.org/i,
  /^\s*\.{2,}\s*$/,
];

const norm = (s: string) => normalizeForSearch(s);

/**
 * Retire les segments très probablement inventés. Règles volontairement prudentes : un segment sans indicateurs
 * de confiance est toujours conservé, et la parole réelle (confiance correcte) n'est jamais touchée.
 */
export function cleanSegments(segments: RawSegment[], prompt?: string): RawSegment[] {
  const promptN = prompt ? norm(prompt) : '';
  const kept = segments.filter((s) => {
    const nsp = s.no_speech_prob;
    const lp = s.avg_logprob;
    const cr = s.compression_ratio;
    const hasConf = nsp !== undefined || lp !== undefined || cr !== undefined;
    if (!hasConf) return true;
    if (nsp !== undefined && lp !== undefined && nsp > 0.6 && lp < -1) return false; // silence (règle de Whisper lui-même)
    if (cr !== undefined && (cr > 2.8 || (cr > 2.4 && (lp ?? 0) < -0.8))) return false; // boucle de répétitions
    const lowConf = (nsp ?? 0) > 0.3 || (lp ?? 0) < -0.8;
    if (lowConf && HALLUCINATIONS.some((re) => re.test(s.text))) return false;
    const t = norm(s.text);
    if (lowConf && promptN && t.length >= 8 && promptN.includes(t)) return false; // écho du prompt
    return true;
  });
  // Boucle : le même texte 4 fois de suite ou plus -> on n'en garde qu'un.
  const out: RawSegment[] = [];
  let run = 0;
  let prev = '';
  const loops = new Set<number>();
  kept.forEach((s, i) => {
    const t = norm(s.text);
    run = t && t === prev ? run + 1 : 1;
    prev = t;
    if (run >= 4) for (let k = i - run + 2; k <= i; k++) loops.add(k);
  });
  kept.forEach((s, i) => { if (!loops.has(i)) out.push(s); });
  return out;
}
