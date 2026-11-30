import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import pino from 'pino';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError, type ZodType } from 'zod';
import { env, isProd, isTest } from '../config/env.js';

export const prisma = new PrismaClient();

export const logger = pino({
  level: isTest ? 'silent' : isProd ? 'info' : 'debug',
  // Never log secrets or content: redact common sensitive paths.
  redact: ['req.headers.cookie', 'req.headers.authorization', '*.password', '*.accessToken', '*.token'],
});

/* ---------------- Errors ---------------- */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = 'ERROR',
    public details?: unknown,
  ) {
    super(message);
  }
}
export const badRequest = (m: string, d?: unknown) => new HttpError(400, m, 'BAD_REQUEST', d);
export const unauthorized = (m = 'Authentification requise') => new HttpError(401, m, 'UNAUTHORIZED');
/** Mot de passe de confirmation erroné alors que la session est valide : ne doit JAMAIS déconnecter l'utilisateur. */
export const badPassword = (m: string) => new HttpError(401, m, 'BAD_PASSWORD');
export const forbidden = (m = 'Accès refusé') => new HttpError(403, m, 'FORBIDDEN');
export const notFound = (m = 'Ressource introuvable') => new HttpError(404, m, 'NOT_FOUND');
export const conflict = (m: string, code = 'CONFLICT') => new HttpError(409, m, code);
export const tooMany = (m: string) => new HttpError(429, m, 'RATE_LIMITED');

/** Express 5 forwards rejected promises already, but this keeps handler typing explicit. */
export const h =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 12;
const MAX_NODES = 20_000;

/**
 * Nettoie une entrée utilisateur (JSON, query, champs multipart) :
 *  - retire le caractère NUL (PostgreSQL le refuse : erreur 500 sinon) ;
 *  - supprime les clés de pollution de prototype (__proto__, constructor, prototype) ;
 *  - refuse les structures trop profondes ou trop grosses (déni de service).
 */
export function sanitizeValue(value: unknown, depth = 0, budget = { n: MAX_NODES }): unknown {
  if (--budget.n < 0) throw badRequest('Données trop volumineuses');
  if (typeof value === 'string') return value.includes('\u0000') ? value.replaceAll('\u0000', '') : value;
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) throw badRequest('Données trop imbriquées');
  if (Array.isArray(value)) return value.map((v) => sanitizeValue(v, depth + 1, budget));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    out[k] = sanitizeValue(v, depth + 1, budget);
  }
  return out;
}

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  try {
    return schema.parse(sanitizeValue(data));
  } catch (e) {
    if (e instanceof ZodError) {
      throw badRequest('Données invalides', e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    }
    throw e;
  }
}

/* ---------------- Crypto ---------------- */
const key = Buffer.from(env.ENCRYPTION_KEY, 'hex');

/** AES-256-GCM, output: base64(iv | tag | ciphertext). */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

export function decrypt(payload: string): string {
  const buf = Buffer.from(payload, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (t: string) => createHmac('sha256', env.SESSION_SECRET).update(t).digest('hex');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/* ---------------- Usage / quotas ---------------- */
export interface Limits {
  dailyAudioMinutes: number;
  dailyLlmRequests: number;
  /** Stockage de donnees (texte) par utilisateur, en Mo. */
  storageMb: number;
  /** Audio en attente dans le stockage cloud (R2) par utilisateur, en Mo. */
  cloudMb: number;
}

export function resolveLimits(userLimits: unknown): Limits {
  const l = (userLimits ?? {}) as Partial<Limits>;
  return {
    dailyAudioMinutes: l.dailyAudioMinutes ?? env.DEFAULT_DAILY_AUDIO_MINUTES,
    dailyLlmRequests: l.dailyLlmRequests ?? env.DEFAULT_DAILY_LLM_REQUESTS,
    storageMb: l.storageMb ?? env.DEFAULT_STORAGE_MB,
    cloudMb: l.cloudMb ?? env.R2_USER_LIMIT_MB,
  };
}

const startOfDay = () => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
};

export async function usageToday(userId: string) {
  const [audio, llm] = await Promise.all([
    prisma.usageLog.aggregate({ _sum: { audioSeconds: true }, where: { userId, kind: 'transcription', createdAt: { gte: startOfDay() } } }),
    prisma.usageLog.count({ where: { userId, kind: 'llm', createdAt: { gte: startOfDay() } } }),
  ]);
  return { audioMinutes: (audio._sum.audioSeconds ?? 0) / 60, llmRequests: llm };
}

export async function assertQuota(userId: string, kind: 'audio' | 'llm', audioMinutesNeeded = 0) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { limits: true } });
  const limits = resolveLimits(user.limits);
  const used = await usageToday(userId);
  if (kind === 'llm' && used.llmRequests >= limits.dailyLlmRequests) {
    throw tooMany(`Quota quotidien de requêtes IA atteint (${limits.dailyLlmRequests}).`);
  }
  if (kind === 'audio' && used.audioMinutes + audioMinutesNeeded > limits.dailyAudioMinutes) {
    throw tooMany(`Quota quotidien de transcription atteint (${limits.dailyAudioMinutes} min).`);
  }
}

export const logUsage = (data: { userId: string; kind: 'llm' | 'transcription'; model: string; inputTokens?: number; outputTokens?: number; audioSeconds?: number; keyId?: string }) =>
  prisma.usageLog.create({ data });
