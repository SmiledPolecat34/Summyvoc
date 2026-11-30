import { env } from '../../config/env.js';
import { sha256 } from '../../shared/core.js';

/**
 * Rotation de clés Groq : GROQ_API_KEYS (liste) et/ou GROQ_API_KEY (une seule, historique) sont fusionnées.
 * Chaque clé a ses propres quotas côté Groq : N clés = N fois la capacité. La consommation est suivie PAR CLÉ
 * (identifiant = empreinte SHA-256 tronquée : la clé elle-même n'est jamais écrite en base, ni dans les journaux, ni renvoyée à l'interface).
 */
export interface GroqKey { id: string; key: string; index: number; label: string }

/** Sépare une liste de clés (virgule, point-virgule, espaces, retours à la ligne), sans vides ni doublons, en gardant l'ordre. */
export function parseKeys(...raw: (string | undefined)[]): string[] {
  const out: string[] = [];
  for (const r of raw) for (const k of (r ?? '').split(/[\s,;]+/)) if (k && !out.includes(k)) out.push(k);
  return out;
}

let cached: { sig: string; keys: GroqKey[] } | undefined;
export function groqKeys(): GroqKey[] {
  const list = parseKeys(env.GROQ_API_KEYS, env.GROQ_API_KEY);
  const sig = list.join('\n');
  if (cached?.sig !== sig) cached = { sig, keys: list.map((key, index) => ({ key, index, id: `k${sha256(key).slice(0, 10)}`, label: `Clé ${index + 1}` })) };
  return cached.keys;
}
export const keyCount = () => groqKeys().length;

/** Clé refusée par le fournisseur (401/403 : révoquée, mal copiée) : mise de côté un moment, les autres prennent le relais. */
const dead = new Map<string, number>();
export const markKeyInvalid = (id: string, ms = 3_600_000) => void dead.set(id, Date.now() + ms);
export const isKeyDead = (id: string, now = Date.now()) => (dead.get(id) ?? 0) > now;

let turn = 0;
/** Ordre d'essai des clés : rotation circulaire à chaque demande, pour répartir la charge au lieu d'épuiser toujours la première. */
export function rotated<T>(items: T[]): T[] {
  if (items.length < 2) return items;
  const start = turn++ % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}

/** Test hook. */
export function resetKeyState() {
  dead.clear();
  turn = 0;
}
