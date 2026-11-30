import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { env } from '../../config/env.js';
import { HttpError, logUsage, logger } from '../../shared/core.js';
import {
  acquire, estimateTokens, generationModels, jitter, jitterUp, markUnavailable, parseTryAgain, QuotaDeferred, recordHeaders,
  recordRateLimit, transcriptionModels, type Lease, type Need,
} from '../ai/limiter.js';
import { groqKeys, markKeyInvalid } from '../ai/keys.js';
import { cleanSegments, type RawSegment } from './quality.js';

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

const MIME: Record<string, string> = { '.flac': 'audio/flac', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };

/** Vérifie qu'au moins une clé est configurée. La clé utilisée vient du limiteur (rotation) : voir lease.apiKey. */
function requireKey(): void {
  if (groqKeys().length === 0) throw new HttpError(503, 'Le service d’IA n’est pas configuré sur ce serveur (clé API manquante). Contactez l’administrateur.', 'AI_NOT_CONFIGURED');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const backoff = (attempt: number) => jitter(Math.min(30_000, 1500 * 2 ** attempt));

/** Generic fetch with exponential backoff + jitter on 429/5xx; honours Retry-After. Used for Notion. */
export async function fetchWithRetry(make: () => Promise<Response>, retries = 4): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let res: Response | undefined;
    try {
      res = await make();
    } catch (e) {
      if (attempt >= retries) throw new HttpError(502, 'Service externe injoignable', 'UPSTREAM_UNREACHABLE', String(e));
    }
    if (res && res.status !== 429 && res.status < 500) return res;
    if (attempt >= retries) {
      if (res?.status === 429) throw new HttpError(429, 'Le service externe est momentanément saturé. Réessayez dans quelques instants.', 'RATE_LIMITED');
      throw new HttpError(502, `Erreur du service externe (${res?.status ?? 'réseau'})`, 'UPSTREAM_ERROR');
    }
    const ra = Number(res?.headers.get('retry-after'));
    await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 30000) : backoff(attempt));
  }
}

async function errorMessage(res: Response): Promise<string | undefined> {
  const body = (await res.clone().json().catch(() => ({}))) as { error?: { message?: string } };
  return body.error?.message;
}

/** Friendly error from a failed AI response; includes the provider's explanation (never our content). */
async function aiError(res: Response, what: string): Promise<HttpError> {
  const detail = await errorMessage(res);
  if (res.status === 413) return new HttpError(502, 'La demande est trop volumineuse pour le service d’IA (limite de taille de l’offre gratuite). Réessayez avec moins de contenu.', 'AI_TOO_LARGE');
  return new HttpError(res.status === 400 ? 400 : 502, `${what} (${res.status})${detail ? ` : ${detail.slice(0, 300)}` : ''}`, 'AI_ERROR');
}

/**
 * Sends one request through the shared quota manager:
 * preventive limiting (+ fallback models) -> request -> reads rate-limit headers -> on 429 honours Retry-After /
 * the provider's "try again in" and either retries on another model, waits briefly, or defers the whole job.
 * A 429 is never a permanent failure.
 */
async function callModel(o: { candidates: string[]; need: Need; interactive?: boolean; send: (model: string, apiKey: string) => Promise<Response> }): Promise<{ res: Response; lease: Lease }> {
  let lastWait = 0;
  let lastModel: string | undefined;
  for (let attempt = 0; attempt < 7; attempt++) {
    const lease = await acquire(o.candidates, o.need, { maxInlineWaitMs: o.interactive ? 12_000 : 25_000 });
    let res: Response;
    try {
      res = await o.send(lease.model, lease.apiKey);
    } catch {
      lease.release();
      await sleep(backoff(attempt));
      continue;
    }
    await recordHeaders(lease.model, res.headers, lease.keyId);
    if (res.status === 401 || res.status === 403) {
      // Clé révoquée ou mal copiée : on la met de côté (les autres clés prennent le relais) et on ne réessaie pas avec elle.
      logger.warn({ keyLabel: lease.keyLabel, status: res.status }, 'groq key refused: set aside');
      markKeyInvalid(lease.keyId);
      lease.release();
      if (groqKeys().length > 1) continue;
      return { res, lease: { ...lease, release: () => undefined } };
    }
    if (res.status === 429) {
      const msg = await errorMessage(res);
      const ra = Number(res.headers.get('retry-after'));
      lastWait = ra > 0 ? ra * 1000 : (parseTryAgain(msg) ?? backoff(attempt));
      lastModel = lease.model;
      await recordRateLimit(lease.model, res.headers, msg, jitter(lastWait, 0.1), lease.keyId);
      lease.release();
      continue; // acquire() now sees this model as blocked: it picks a fallback, sleeps a little, or defers the job
    }
    if (res.status >= 500) {
      lease.release();
      await sleep(backoff(attempt));
      continue;
    }
    if (res.status === 404 || (res.status === 400 && /model/i.test((await errorMessage(res)) ?? '') && /not found|does not exist|decommission|not supported|no access/i.test((await errorMessage(res)) ?? ''))) {
      markUnavailable(lease.model);
      lease.release();
      continue;
    }
    return { res, lease };
  }
  if (lastWait) throw new QuotaDeferred(new Date(Date.now() + jitterUp(lastWait)), 'limite signalée par le fournisseur', lastModel);
  throw new HttpError(502, 'Le service d’IA ne répond pas. Réessayez plus tard.', 'AI_UNREACHABLE');
}

export async function chatComplete(opts: {
  userId: string;
  messages: ChatMessage[];
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  model?: string;
}): Promise<string> {
  requireKey();
  const maxTokens = opts.maxTokens ?? 4096;
  const inputTokens = estimateTokens(JSON.stringify(opts.messages).length);
  const { res, lease } = await callModel({
    candidates: opts.model ? [opts.model] : generationModels(),
    need: { tokens: inputTokens + maxTokens },
    send: (model, apiKey) =>
      fetch(`${BASE}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages: opts.messages,
          temperature: opts.temperature ?? 0.2,
          max_tokens: maxTokens,
          ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
        }),
      }),
  });
  try {
    if (!res.ok) throw await aiError(res, 'Génération impossible');
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    await logUsage({ userId: opts.userId, kind: 'llm', model: lease.model, keyId: lease.keyId, inputTokens: data.usage?.prompt_tokens ?? inputTokens, outputTokens: data.usage?.completion_tokens ?? 0 });
    return data.choices?.[0]?.message?.content?.trim() ?? '';
  } finally {
    lease.release();
  }
}

/** Streams SSE deltas, calling onDelta for each piece. Interactive: long quota waits surface as an error, not a silent hang. */
export async function chatStream(opts: {
  userId: string;
  messages: ChatMessage[];
  onDelta: (t: string) => void;
  signal?: AbortSignal;
}): Promise<string> {
  requireKey();
  const maxTokens = 1500;
  const inputTokens = estimateTokens(JSON.stringify(opts.messages).length);
  const { res, lease } = await callModel({
    candidates: generationModels(),
    need: { tokens: inputTokens + maxTokens },
    interactive: true,
    send: (model, apiKey) =>
      fetch(`${BASE}/chat/completions`, {
        method: 'POST',
        signal: opts.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, messages: opts.messages, temperature: 0.2, max_tokens: maxTokens, stream: true }),
      }),
  });
  try {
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
    await logUsage({ userId: opts.userId, kind: 'llm', model: lease.model, keyId: lease.keyId, inputTokens, outputTokens: estimateTokens(full.length) });
    return full.trim();
  } finally {
    lease.release();
  }
}

export async function transcribeFile(opts: {
  userId: string;
  path: string;
  language?: string | null;
  durationSec: number;
  /** Vocabulaire + contexte du morceau précédent (voir quality.ts). */
  prompt?: string;
  /** Essaie d'abord le modèle le plus précis (les autres restent en secours). */
  highQuality?: boolean;
}): Promise<{ segments: WhisperSegment[]; language: string; model: string }> {
  requireKey();
  const lang = toIsoLanguage(opts.language);
  // Groq rejects (400) clips that are essentially empty; a trailing sliver of a split file can be that short.
  if (opts.durationSec < 0.5) return { segments: [], language: lang ?? '', model: '' };
  const bytes = await readFile(opts.path);
  const { res, lease } = await callModel({
    candidates: opts.highQuality ? [...transcriptionModels().slice(1), ...transcriptionModels().slice(0, 1)] : transcriptionModels(),
    need: { audioSeconds: Math.max(10, Math.ceil(opts.durationSec)) }, // the provider bills at least 10 s per request
    send: (model, apiKey) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: MIME[extname(opts.path).toLowerCase()] ?? 'audio/mpeg' }), basename(opts.path));
      form.append('model', model);
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'segment');
      form.append('temperature', '0');
      if (lang) form.append('language', lang);
      if (opts.prompt) form.append('prompt', opts.prompt);
      return fetch(`${BASE}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form });
    },
  });
  try {
    if (!res.ok) throw await aiError(res, 'Transcription impossible');
    const data = (await res.json()) as { language?: string; segments?: RawSegment[]; text?: string };
    await logUsage({ userId: opts.userId, kind: 'transcription', model: lease.model, keyId: lease.keyId, audioSeconds: Math.max(10, opts.durationSec) });
    const raw: RawSegment[] = (data.segments ?? (data.text ? [{ start: 0, end: opts.durationSec, text: data.text }] : []))
      .map((s) => ({ ...s, text: s.text.trim() }));
    const segments = cleanSegments(raw, opts.prompt)
      .map((s) => ({ start: s.start, end: s.end, text: s.text }))
      .filter((s) => s.text.length > 0);
    return { segments, language: toIsoLanguage(data.language) ?? lang ?? '', model: lease.model };
  } finally {
    lease.release();
  }
}
