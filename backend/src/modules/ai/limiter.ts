import { env } from '../../config/env.js';
import type { ProviderRateInfo } from '@prisma/client';
import { groqKeys, isKeyDead, rotated, type GroqKey } from './keys.js';
import { HttpError, logger, prisma } from '../../shared/core.js';

/**
 * Central, shared AI quota manager.
 *
 * Every call to the provider goes through acquire(). It
 *  1. measures what has already been consumed in each window from the persisted UsageLog (shared by all users),
 *  2. adds in-flight reservations,
 *  3. applies a safety margin (AI_LIMIT_MARGIN) to the provider's published limits,
 *  4. picks the first model (primary, then fallbacks - each model has its own quota) that fits right now,
 *  5. otherwise waits (short waits) or defers the job until the earliest moment a window reopens.
 * Provider-reported figures (headers / 429 bodies) are stored separately so that "measured" and "estimated"
 * values are never mixed up.
 */

export interface ModelLimits { rpm?: number; rpd?: number; tpm?: number; tpd?: number; audioPerHour?: number; audioPerDay?: number }

const WHISPER: ModelLimits = { rpm: 20, rpd: 2000, audioPerHour: 7200, audioPerDay: 28800 };
const CHAT: ModelLimits = { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 };

/** Free-plan limits of the account (user-provided figures, 2026-11-28). Override with GROQ_LIMITS_JSON. */
export const DEFAULT_LIMITS: Record<string, ModelLimits> = {
  'whisper-large-v3': WHISPER,
  'whisper-large-v3-turbo': WHISPER,
  'openai/gpt-oss-120b': CHAT,
  'openai/gpt-oss-20b': CHAT,
  'qwen/qwen3.8-27b': CHAT,
};

export function limitsFor(model: string): ModelLimits {
  let overrides: Record<string, ModelLimits> = {};
  try { overrides = env.GROQ_LIMITS_JSON ? (JSON.parse(env.GROQ_LIMITS_JSON) as Record<string, ModelLimits>) : {}; } catch { /* ignore malformed override */ }
  return { ...(DEFAULT_LIMITS[model] ?? CHAT), ...(overrides[model] ?? {}) };
}

export class QuotaDeferred extends Error {
  constructor(public until: Date, public reason: string, public model?: string) {
    super(`Quota IA atteint (${reason}) : reprise vers ${until.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })}`);
  }
}

export const csv = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
export const transcriptionModels = () => [env.GROQ_TRANSCRIPTION_MODEL, ...csv(env.GROQ_TRANSCRIPTION_FALLBACKS)].filter((m, i, a) => a.indexOf(m) === i);
export const generationModels = () => [env.GROQ_GENERATION_MODEL, ...csv(env.GROQ_GENERATION_FALLBACKS)].filter((m, i, a) => a.indexOf(m) === i);

export const estimateTokens = (chars: number) => Math.ceil(chars / 3); // conservative for French

/* ------------------------------ windows ------------------------------ */
interface Win { key: keyof ModelLimits; label: string; ms: number; metric: 'requests' | 'tokens' | 'audio' }
export const WINDOWS: Win[] = [
  { key: 'rpm', label: 'Requêtes / minute', ms: 60_000, metric: 'requests' },
  { key: 'rpd', label: 'Requêtes / jour', ms: 86_400_000, metric: 'requests' },
  { key: 'tpm', label: 'Jetons / minute', ms: 60_000, metric: 'tokens' },
  { key: 'tpd', label: 'Jetons / jour', ms: 86_400_000, metric: 'tokens' },
  { key: 'audioPerHour', label: 'Audio / heure (s)', ms: 3_600_000, metric: 'audio' },
  { key: 'audioPerDay', label: 'Audio / jour (s)', ms: 86_400_000, metric: 'audio' },
];

interface Ev { at: number; requests: number; tokens: number; audio: number }
const amount = (e: Ev, m: Win['metric']) => e[m];

// Chaque clé a ses propres quotas : l'état est suivi par « emplacement » = clé + modèle.
const slot = (keyId: string, model: string) => `${keyId}|${model}`;
const reservations = new Map<string, (Ev & { id: number })[]>(); // emplacement -> réservations en cours
let resId = 0;
const blocked = new Map<string, number>(); // emplacement -> epoch ms jusqu'auquel le fournisseur a répondu « 429 » POUR CETTE CLÉ
const unavailable = new Map<string, number>(); // modèle -> epoch ms (modèle introuvable / non autorisé : vaut pour toutes les clés)
/** Plus de clé configurée : un emplacement virtuel permet quand même d'afficher le tableau de bord (vide). */
const NO_KEY: GroqKey = { id: '', key: '', index: 0, label: 'Clé 1' };
const keysOrVirtual = () => { const k = groqKeys(); return k.length ? k : [NO_KEY]; };

/** Persisted usage only (what was really consumed) and in-flight reservations, kept apart on purpose. */
async function usageEvents(model: string, key: GroqKey, now: number): Promise<Ev[]> {
  const rows = await prisma.usageLog.findMany({
    // Les lignes d'avant la rotation (keyId vide) sont rattachées à la première clé : c'était la seule.
    where: { model, createdAt: { gt: new Date(now - 86_400_000) }, OR: [{ keyId: key.id }, ...(key.index === 0 ? [{ keyId: '' }] : [])] },
    select: { createdAt: true, inputTokens: true, outputTokens: true, audioSeconds: true },
  });
  return rows.map((r) => ({ at: r.createdAt.getTime(), requests: 1, tokens: r.inputTokens + r.outputTokens, audio: r.audioSeconds })).sort((a, b) => a.at - b.at);
}
const events = async (model: string, key: GroqKey, now: number): Promise<Ev[]> => [...(await usageEvents(model, key, now)), ...(reservations.get(slot(key.id, model)) ?? [])].sort((a, b) => a.at - b.at);

/** ms to wait until `need` fits in window w (0 = fits now, Infinity = can never fit). */
export function waitFor(evs: Ev[], w: Win, limit: number, need: number, now: number): number {
  const inWin = evs.filter((e) => e.at > now - w.ms);
  let used = inWin.reduce((a, e) => a + amount(e, w.metric), 0);
  if (used + need <= limit) return 0;
  if (need > limit) return Infinity;
  for (const e of inWin) {
    used -= amount(e, w.metric);
    if (used + need <= limit) return Math.max(0, e.at + w.ms - now);
  }
  return 0;
}

export interface Need { requests?: number; tokens?: number; audioSeconds?: number }
export interface Lease { model: string; keyId: string; keyLabel: string; apiKey: string; release: () => void }

let chain: Promise<unknown> = Promise.resolve();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const jitter = (ms: number, spread = 0.25) => Math.round(ms * (1 + (Math.random() * 2 - 1) * spread));
/** Only ever later than asked: never resume before a window has really reopened. */
export const jitterUp = (ms: number, spread = 0.1) => Math.round(ms * (1 + Math.random() * spread));

/** Evaluates one model on one key: 0 if it fits now, otherwise the wait and the limiting window. */
async function evaluate(model: string, need: Need, now: number, key: GroqKey): Promise<{ wait: number; limiting?: string }> {
  if ((unavailable.get(model) ?? 0) > now) return { wait: Infinity, limiting: 'modèle indisponible' };
  if (isKeyDead(key.id, now)) return { wait: Infinity, limiting: 'clé refusée par le fournisseur' };
  const hardBlock = (blocked.get(slot(key.id, model)) ?? 0) - now;
  const limits = limitsFor(model);
  const used = await usageEvents(model, key, now);
  const evs = [...used, ...(reservations.get(slot(key.id, model)) ?? [])].sort((a, b) => a.at - b.at);
  let wait = Math.max(0, hardBlock);
  let limiting: string | undefined = hardBlock > 0 ? 'limite signalée par le fournisseur' : undefined;
  const n: Ev = { at: now, requests: need.requests ?? 1, tokens: need.tokens ?? 0, audio: need.audioSeconds ?? 0 };
  for (const w of WINDOWS) {
    const lim = limits[w.key];
    if (lim === undefined || n[w.metric] === 0) continue;
    // Margin only applies to what we can still choose; a single request larger than the margin but within the real limit is allowed.
    const margined = Math.max(Math.floor(lim * env.AI_LIMIT_MARGIN), Math.min(lim, n[w.metric]));
    const wtUsed = waitFor(used, w, margined, n[w.metric], now);
    const wtAll = waitFor(evs, w, margined, n[w.metric], now);
    // If only in-flight requests block us they will release their reservation as soon as they finish: poll shortly
    // instead of waiting a whole window.
    const wt = wtUsed > 0 ? wtUsed : wtAll > 0 ? 1500 : 0;
    if (wt > wait) { wait = wt; limiting = wtUsed > 0 ? w.label : 'requêtes en cours'; }
  }
  return { wait, limiting };
}

/**
 * Reserves capacity on the first model that can take the request. Short waits are slept; longer ones throw QuotaDeferred
 * (the job queue re-schedules the job at `until` without consuming a retry).
 */
export async function acquire(candidates: string[], need: Need, opts: { maxInlineWaitMs?: number } = {}): Promise<Lease> {
  const maxInline = opts.maxInlineWaitMs ?? 20_000;
  for (;;) {
    type Attempt = { lease: Lease } | { best: { wait: number; limiting?: string; model: string } };
    const attempt = async (): Promise<Attempt> => {
      const now = Date.now();
      const keys = groqKeys();
      if (!keys.length) throw new HttpError(503, 'Le service d’IA n’est pas configuré sur ce serveur (clé API manquante). Contactez l’administrateur.', 'AI_NOT_CONFIGURED');
      const live = keys.filter((k) => !isKeyDead(k.id, now));
      if (!live.length) throw new HttpError(503, 'Toutes les clés du service d’IA sont refusées par le fournisseur. Contactez l’administrateur.', 'AI_KEYS_INVALID');
      const order = rotated(live); // rotation : chaque demande commence par une clé différente (charge répartie)
      let best: { wait: number; limiting?: string; model: string } | undefined;
      // Le modèle principal est essayé sur TOUTES les clés avant de se rabattre sur un modèle de repli.
      for (const model of candidates) {
        for (const key of order) {
          const r = await evaluate(model, need, now, key);
          if (r.wait === 0) {
            const ev = { id: ++resId, at: now, requests: need.requests ?? 1, tokens: need.tokens ?? 0, audio: need.audioSeconds ?? 0 };
            const sl = slot(key.id, model);
            reservations.set(sl, [...(reservations.get(sl) ?? []), ev]);
            return { lease: { model, keyId: key.id, keyLabel: key.label, apiKey: key.key, release: () => reservations.set(sl, (reservations.get(sl) ?? []).filter((x) => x.id !== ev.id)) } };
          }
          if (!best || r.wait < best.wait) best = { ...r, model };
        }
      }
      return { best: best! };
    };
    // Serialised: concurrent jobs must not both see the same free capacity.
    const pending = chain.then(attempt, attempt);
    chain = pending.catch(() => undefined);
    const result = await pending;
    if ('lease' in result) return result.lease;
    const { wait, limiting, model } = result.best;
    if (!Number.isFinite(wait)) throw new Error(`Demande trop volumineuse pour les limites du service d’IA (${limiting ?? 'inconnue'}).`);
    const w = jitterUp(wait + 500);
    if (w <= maxInline) { await sleep(w); continue; }
    throw new QuotaDeferred(new Date(Date.now() + w), limiting ?? 'limite', model);
  }
}

/* ------------------------------ provider feedback ------------------------------ */
/** "1h2m3.5s", "2m59.56s", "7.66s", "120ms" -> ms */
export function parseDuration(v?: string | null): number | undefined {
  if (!v) return undefined;
  const s = v.trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 1000);
  const m = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/.exec(s);
  if (!m || !m[0]) return undefined;
  return Math.round(((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 60_000 + Number(m[4] ?? 0) * 1000 + Number(m[5] ?? 0));
}

/** Extracts the wait from Groq's 429 body: "...Please try again in 12m34.5s..." */
export function parseTryAgain(message?: string): number | undefined {
  const m = /try again in ([0-9hmsd.]+)/i.exec(message ?? '');
  return m ? parseDuration(m[1]!.replace(/\.$/, '')) : undefined;
}

export function parseLimitKind(message?: string): string | undefined {
  const code = /\((RPM|RPD|TPM|TPD|ASPH|ASPD)\)/.exec(message ?? '')?.[1];
  const map: Record<string, string> = { RPM: 'requêtes par minute', RPD: 'requêtes par jour', TPM: 'jetons par minute', TPD: 'jetons par jour', ASPH: 'secondes d’audio par heure', ASPD: 'secondes d’audio par jour' };
  return code ? map[code] : /on ([a-z ]+?)(?: \(|, | per)/i.exec(message ?? '')?.[1];
}

const num = (h: Headers, k: string) => { const v = Number(h.get(k)); return h.get(k) !== null && Number.isFinite(v) ? Math.round(v) : undefined; };

/** Persists the figures the provider itself reports (these are *measured*, unlike our own window estimates). */
/** Stable attribution even if the configured key order changes. Unscoped legacy rows cannot identify a key. */
const infoKey = (model: string, keyId?: string) => (keyId ? `${model}#${keyId}` : model);

export async function recordHeaders(model: string, h: Headers, keyId?: string): Promise<void> {
  const data = {
    limitRequestsDay: num(h, 'x-ratelimit-limit-requests'),
    remainingRequestsDay: num(h, 'x-ratelimit-remaining-requests'),
    limitTokensMinute: num(h, 'x-ratelimit-limit-tokens'),
    remainingTokensMinute: num(h, 'x-ratelimit-remaining-tokens'),
    resetRequestsAt: parseDuration(h.get('x-ratelimit-reset-requests')) !== undefined ? new Date(Date.now() + parseDuration(h.get('x-ratelimit-reset-requests'))!) : undefined,
    resetTokensAt: parseDuration(h.get('x-ratelimit-reset-tokens')) !== undefined ? new Date(Date.now() + parseDuration(h.get('x-ratelimit-reset-tokens'))!) : undefined,
    observedAt: new Date(),
  };
  if (data.limitRequestsDay === undefined && data.remainingRequestsDay === undefined && data.limitTokensMinute === undefined && data.remainingTokensMinute === undefined) return;
  const m = infoKey(model, keyId);
  await prisma.providerRateInfo.upsert({ where: { model: m }, create: { model: m, ...data }, update: data }).catch((e) => logger.warn({ err: (e as Error).message }, 'rate info save failed'));
}

/** A 429 happened: remember what Groq said, and stop sending to this model until it reopens. */
export async function recordRateLimit(model: string, h: Headers, body: string | undefined, waitMs: number, keyId?: string): Promise<void> {
  // Le 429 ne ferme QUE la clé concernée : les autres clés continuent de servir.
  for (const k of keyId === undefined ? keysOrVirtual().map((x) => x.id) : [keyId]) blocked.set(slot(k, model), Date.now() + waitMs);
  const kind = parseLimitKind(body);
  logger.warn({ model, keyId, waitMs, kind, message: body?.slice(0, 300) }, 'provider rate limit (429)');
  await recordHeaders(model, h, keyId);
  const data = { lastLimitHit: kind ?? 'limite de débit', lastError: body?.slice(0, 500), lastLimitAt: new Date(), blockedUntil: new Date(Date.now() + waitMs) };
  const m = infoKey(model, keyId);
  await prisma.providerRateInfo.upsert({ where: { model: m }, create: { model: m, ...data }, update: data }).catch(() => undefined);
}

/** A manual "Reprendre" overrides our own pause: if the provider is still closed it answers 429 again and we re-pause. */
export const clearBlocks = () => blocked.clear();

export const markUnavailable = (model: string, ms = 3_600_000) => unavailable.set(model, Date.now() + ms);

/** Test hook. */
export function resetLimiterState() {
  reservations.clear();
  blocked.clear();
  unavailable.clear();
  chain = Promise.resolve();
}

/* ------------------------------ snapshot for the dashboard ------------------------------ */
export interface WindowSnapshot { key: string; label: string; limit: number; safeLimit: number; used: number; remaining: number; resetsAt: string | null; source: 'estimate' }
export interface ReportedSnapshot {
  limitRequestsDay: number | null; remainingRequestsDay: number | null;
  limitTokensMinute: number | null; remainingTokensMinute: number | null;
  observedAt: string; lastLimitHit: string | null; lastError: string | null;
  lastLimitAt: string | null; blockedUntil: string | null;
}
const reportedSnapshot = (info: ProviderRateInfo | undefined, now: number): ReportedSnapshot | null => info ? ({
  limitRequestsDay: info.limitRequestsDay, remainingRequestsDay: info.remainingRequestsDay,
  limitTokensMinute: info.limitTokensMinute, remainingTokensMinute: info.remainingTokensMinute,
  observedAt: info.observedAt.toISOString(), lastLimitHit: info.lastLimitHit, lastError: info.lastError,
  lastLimitAt: info.lastLimitAt?.toISOString() ?? null,
  blockedUntil: info.blockedUntil && info.blockedUntil.getTime() > now ? info.blockedUntil.toISOString() : null,
}) : null;
export interface KeySnapshot { label: string; invalid: boolean; availableNow: boolean; nextAvailableAt: string | null; limiting: string | null; windows: WindowSnapshot[]; reported: ReportedSnapshot | null }
export interface ModelSnapshot {
  model: string; kind: 'transcription' | 'llm'; role: 'primary' | 'fallback';
  /** Nombre de clés : les fenêtres ci-dessous sont déjà CUMULÉES (limite d'une clé × nombre de clés). */
  keyCount: number;
  perKey: KeySnapshot[];
  windows: WindowSnapshot[];
  availableNow: boolean; nextAvailableAt: string | null; limiting: string | null;
  reported: ReportedSnapshot | null;
}

export async function snapshot(): Promise<ModelSnapshot[]> {
  const now = Date.now();
  const keys = keysOrVirtual();
  const defs = [
    ...transcriptionModels().map((model, i) => ({ model, kind: 'transcription' as const, role: i === 0 ? ('primary' as const) : ('fallback' as const), probe: { audioSeconds: 60 } })),
    ...generationModels().map((model, i) => ({ model, kind: 'llm' as const, role: i === 0 ? ('primary' as const) : ('fallback' as const), probe: { tokens: 3000 } })),
  ];
  const infos = new Map((await prisma.providerRateInfo.findMany()).map((r) => [r.model, r]));
  const out: ModelSnapshot[] = [];
  for (const d of defs) {
    const limits = limitsFor(d.model);
    const perKey: KeySnapshot[] = [];
    let bestWait = Infinity;
    let bestLimiting: string | null = null;
    for (const key of keys) {
      const evs = await events(d.model, key, now);
      const windows: WindowSnapshot[] = [];
      for (const w of WINDOWS) {
        const lim = limits[w.key];
        if (lim === undefined) continue;
        const inWin = evs.filter((e) => e.at > now - w.ms);
        const used = Math.round(inWin.reduce((a2, e) => a2 + amount(e, w.metric), 0));
        windows.push({ key: w.key, label: w.label, limit: lim, safeLimit: Math.floor(lim * env.AI_LIMIT_MARGIN), used, remaining: Math.max(0, lim - used), resetsAt: inWin.length ? new Date(inWin[0]!.at + w.ms).toISOString() : null, source: 'estimate' });
      }
      const ev = await evaluate(d.model, { requests: 1, ...d.probe }, now, key);
      if (ev.wait < bestWait) { bestWait = ev.wait; bestLimiting = ev.limiting ?? null; }
      perKey.push({
        label: key.label, invalid: isKeyDead(key.id, now), availableNow: ev.wait === 0,
        nextAvailableAt: ev.wait > 0 && Number.isFinite(ev.wait) ? new Date(now + ev.wait).toISOString() : null,
        limiting: ev.wait > 0 ? ev.limiting ?? null : null, windows,
        reported: reportedSnapshot(infos.get(infoKey(d.model, key.id)), now),
      });
    }
    // Quota TOTAL = somme des quotas de chaque clé (N clés = N fois la capacité).
    const windows: WindowSnapshot[] = WINDOWS.flatMap((w) => {
      const rows = perKey.map((k) => k.windows.find((x) => x.key === w.key)).filter((x): x is WindowSnapshot => Boolean(x));
      if (!rows.length) return [];
      const resets = rows.map((r) => r.resetsAt).filter((x): x is string => Boolean(x)).sort();
      return [{
        key: w.key, label: w.label, source: 'estimate' as const,
        limit: rows.reduce((a2, r) => a2 + r.limit, 0), safeLimit: rows.reduce((a2, r) => a2 + r.safeLimit, 0),
        used: rows.reduce((a2, r) => a2 + r.used, 0), remaining: rows.reduce((a2, r) => a2 + r.remaining, 0), resetsAt: resets[0] ?? null,
      }];
    });
    // Backward compatibility for older clients. New clients use perKey[].reported exclusively.
    const info = infos.get(infoKey(d.model, keys[0]?.id)) ?? infos.get(d.model);
    out.push({
      model: d.model, kind: d.kind, role: d.role, keyCount: keys.length, perKey, windows,
      availableNow: bestWait === 0, nextAvailableAt: bestWait > 0 && Number.isFinite(bestWait) ? new Date(now + bestWait).toISOString() : null, limiting: bestWait > 0 ? bestLimiting : null,
      reported: reportedSnapshot(info, now),
    });
  }
  return out;
}
