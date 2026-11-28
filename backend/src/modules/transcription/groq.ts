import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { env } from '../../config/env.js';
import { HttpError, logUsage, tooMany } from '../../shared/core.js';

const BASE = env.GROQ_BASE_URL;

const LANG_NAMES: Record<string, string> = {
  english: 'en', chinese: 'zh', german: 'de', spanish: 'es', russian: 'ru', korean: 'ko', french: 'fr', japanese: 'ja',
  portuguese: 'pt', turkish: 'tr', polish: 'pl', catalan: 'ca', dutch: 'nl', arabic: 'ar', swedish: 'sv', italian: 'it',
  indonesian: 'id', hindi: 'hi', finnish: 'fi', vietnamese: 'vi', hebrew: 'he', ukrainian: 'uk', greek: 'el', malay: 'ms',
  czech: 'cs', romanian: 'ro', danish: 'da', hungarian: 'hu', tamil: 'ta', norwegian: 'no', thai: 'th', urdu: 'ur',
  croatian: 'hr', bulgarian: 'bg', lithuanian: 'lt', latin: 'la', persian: 'fa', slovak: 'sk', slovenian: 'sl', serbian: 'sr',
  latvian: 'lv', estonian: 'et', basque: 'eu', galician: 'gl', welsh: 'cy', icelandic: 'is', swahili: 'sw', afrikaans: 'af',
};

/** Whisper reports languages by English name ("French") but only accepts ISO codes ("fr") as input. */
export function toIsoLanguage(lang?: string | null): string | undefined {
  const v = lang?.trim().toLowerCase();
  if (!v) return undefined;
  if (/^[a-z]{2,3}$/.test(v)) return v;
  return LANG_NAMES[v];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface WhisperSegment {
  start: number;
  end: number;
  text: string;
}

function requireKey(): string {
  if (!env.GROQ_API_KEY) throw new HttpError(503, 'Le service d’IA n’est pas configuré sur ce serveur (clé API manquante). Contactez l’administrateur.', 'AI_NOT_CONFIGURED');
  return env.GROQ_API_KEY;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** fetch with exponential backoff on 429/5xx; honours Retry-After. */
export async function fetchWithRetry(make: () => Promise<Response>, retries = 4): Promise<Response> {
  let delay = 1500;
  for (let attempt = 0; ; attempt++) {
    let res: Response | undefined;
    try {
      res = await make();
    } catch (e) {
      if (attempt >= retries) throw new HttpError(502, 'Service IA injoignable', 'AI_UNREACHABLE', String(e));
    }
    if (res && res.status !== 429 && res.status < 500) return res;
    if (attempt >= retries) {
      if (res?.status === 429) throw tooMany('Le service d’IA est momentanément saturé (limite de débit). Réessayez dans quelques instants.');
      throw new HttpError(502, `Erreur du service IA (${res?.status ?? 'réseau'})`, 'AI_ERROR');
    }
    const ra = Number(res?.headers.get('retry-after'));
    await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 30000) : delay);
    delay *= 2;
  }
}

/** Friendly error from a failed AI response; includes the provider's explanation (never our content). */
async function aiError(res: Response, what: string): Promise<HttpError> {
  const detail = ((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message;
  if (res.status === 413) return new HttpError(502, 'La demande est trop volumineuse pour le service d’IA (limite de taille de l’offre gratuite). Réessayez avec moins de contenu.', 'AI_TOO_LARGE');
  return new HttpError(502, `${what} (${res.status})${detail ? ` : ${detail.slice(0, 300)}` : ''}`, 'AI_ERROR');
}

export async function chatComplete(opts: {
  userId: string;
  messages: ChatMessage[];
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  model?: string;
}): Promise<string> {
  const key = requireKey();
  const model = opts.model ?? env.GROQ_GENERATION_MODEL;
  const res = await fetchWithRetry(() =>
    fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        messages: opts.messages,
        temperature: opts.temperature ?? 0.2,
        max_tokens: opts.maxTokens ?? 4096,
        ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
      }),
    }),
  );
  if (!res.ok) throw await aiError(res, 'Génération impossible');
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  await logUsage({ userId: opts.userId, kind: 'llm', model, inputTokens: data.usage?.prompt_tokens, outputTokens: data.usage?.completion_tokens });
  return data.choices?.[0]?.message?.content?.trim() ?? '';
}

/** Streams SSE deltas from Groq, calling onDelta for each piece. Returns the full text. */
export async function chatStream(opts: {
  userId: string;
  messages: ChatMessage[];
  onDelta: (t: string) => void;
  signal?: AbortSignal;
}): Promise<string> {
  const key = requireKey();
  const model = env.GROQ_GENERATION_MODEL;
  const res = await fetchWithRetry(() =>
    fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      signal: opts.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: opts.messages, temperature: 0.2, max_tokens: 1500, stream: true }),
    }),
  );
  if (!res.ok || !res.body) throw await aiError(res, 'Génération impossible');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let full = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const delta = (JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] }).choices?.[0]?.delta?.content;
        if (delta) {
          full += delta;
          opts.onDelta(delta);
        }
      } catch {
        /* ignore malformed keep-alive lines */
      }
    }
  }
  await logUsage({ userId: opts.userId, kind: 'llm', model, inputTokens: Math.ceil(JSON.stringify(opts.messages).length / 4), outputTokens: Math.ceil(full.length / 4) });
  return full.trim();
}

export async function transcribeFile(opts: {
  userId: string;
  path: string;
  language?: string | null;
  durationSec: number;
}): Promise<{ segments: WhisperSegment[]; language: string }> {
  const key = requireKey();
  const model = env.GROQ_TRANSCRIPTION_MODEL;
  // Groq rejects (400) clips that are essentially empty; a trailing sliver of a split file can be that short.
  if (opts.durationSec < 0.5) return { segments: [], language: opts.language ?? '' };
  const bytes = await readFile(opts.path);
  const res = await fetchWithRetry(() => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)], { type: 'audio/mpeg' }), basename(opts.path));
    form.append('model', model);
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'segment');
    form.append('temperature', '0');
    const lang = toIsoLanguage(opts.language);
    if (lang) form.append('language', lang);
    return fetch(`${BASE}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form });
  });
  if (!res.ok) {
    // Surface Groq's own explanation (it never contains our audio or text).
    const detail = ((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message;
    throw new HttpError(res.status === 400 ? 400 : 502, `Transcription impossible (${res.status})${detail ? ` : ${detail.slice(0, 300)}` : ''}`, 'AI_ERROR');
  }
  const data = (await res.json()) as { language?: string; segments?: WhisperSegment[]; text?: string };
  await logUsage({ userId: opts.userId, kind: 'transcription', model, audioSeconds: opts.durationSec });
  const segments = (data.segments ?? (data.text ? [{ start: 0, end: opts.durationSec, text: data.text }] : []))
    .map((s) => ({ start: s.start, end: s.end, text: s.text.trim() }))
    .filter((s) => s.text.length > 0);
  return { segments, language: toIsoLanguage(data.language) ?? toIsoLanguage(opts.language) ?? '' };
}
