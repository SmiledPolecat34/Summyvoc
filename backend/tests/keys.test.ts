import { vi } from 'vitest';

// Trois clés (dont un doublon et des séparateurs variés), uniquement pour ce fichier.
vi.hoisted(() => {
  process.env.GROQ_API_KEYS = 'gsk_key_alpha,gsk_key_beta\ngsk_key_gamma ; ';
  process.env.GROQ_API_KEY = 'gsk_key_alpha';
});

import { beforeEach, beforeAll, describe, expect, it } from 'vitest';
import { HttpError } from '../src/shared/core.js';
import { groqKeys, parseKeys, resetKeyState } from '../src/modules/ai/keys.js';
import { acquire, recordHeaders, resetLimiterState, snapshot } from '../src/modules/ai/limiter.js';
import { env } from '../src/config/env.js';
import { chatComplete } from '../src/modules/transcription/groq.js';
import { addResponder, fetchLog, installNetworkStubs, json, login, makeUser, prisma, resetDb } from './helpers.js';

const TURBO = 'whisper-large-v3-turbo';
const CHAT = 'openai/gpt-oss-120b';
let userId = '';
const keyIds = () => groqKeys().map((k) => k.id);
const bearer = (f: { headers?: Record<string, string> }): string => f.headers?.Authorization ?? '';
const chatCalls = () => fetchLog.filter((f) => f.url.includes('chat/completions'));
const ask = () => chatComplete({ userId, messages: [{ role: 'user', content: 'bonjour' }] });
let behaviour: (auth: string) => Response | undefined = () => undefined;

beforeAll(async () => {
  installNetworkStubs();
  addResponder((url, init) => (url.includes('chat/completions') ? behaviour(String((init.headers as Record<string, string>).Authorization)) : undefined));
  await resetDb();
  userId = (await makeUser('alice@test.io')).id;
});
beforeEach(async () => {
  behaviour = () => undefined;
  resetLimiterState();
  resetKeyState();
  fetchLog.length = 0;
  await prisma.usageLog.deleteMany();
  await prisma.providerRateInfo.deleteMany();
});

describe('lecture des clés', () => {
  it('fusionne GROQ_API_KEYS et GROQ_API_KEY : séparateurs variés, sans vides ni doublons, dans l’ordre', () => {
    expect(parseKeys('a,b', 'a')).toEqual(['a', 'b']);
    expect(parseKeys(' a ; b\nc\t d,, ', undefined)).toEqual(['a', 'b', 'c', 'd']);
    expect(parseKeys('', undefined)).toEqual([]);
    expect(groqKeys().map((k) => k.key)).toEqual(['gsk_key_alpha', 'gsk_key_beta', 'gsk_key_gamma']);
    expect(groqKeys().map((k) => k.label)).toEqual(['Clé 1', 'Clé 2', 'Clé 3']);
  });

  it('l’identifiant d’une clé est une empreinte : il ne contient jamais la clé', () => {
    for (const k of groqKeys()) {
      expect(k.id).toMatch(/^k[0-9a-f]{10}$/);
      expect(k.id).not.toContain('gsk');
    }
    expect(new Set(keyIds()).size).toBe(3);
  });
});

describe('rotation circulaire', () => {
  it('répartit les demandes à égalité entre les clés', async () => {
    const used: string[] = [];
    for (let i = 0; i < 9; i++) {
      const lease = await acquire([TURBO], { audioSeconds: 10 });
      used.push(lease.keyId);
      lease.release();
    }
    for (const id of keyIds()) expect(used.filter((u) => u === id)).toHaveLength(3);
    expect(new Set(used.slice(0, 3)).size).toBe(3); // les trois premières demandes utilisent trois clés différentes
  });

  it('les vrais appels HTTP utilisent tour à tour chaque clé, et la consommation est enregistrée PAR CLÉ', async () => {
    for (let i = 0; i < 6; i++) await ask();
    const auths = chatCalls().map(bearer);
    expect(new Set(auths)).toEqual(new Set(['Bearer gsk_key_alpha', 'Bearer gsk_key_beta', 'Bearer gsk_key_gamma']));
    for (const a of new Set(auths)) expect(auths.filter((x) => x === a)).toHaveLength(2);
    const rows = await prisma.usageLog.groupBy({ by: ['keyId'], _count: true });
    expect(rows.map((r) => r.keyId).sort()).toEqual(keyIds().sort());
    for (const r of rows) expect(r._count).toBe(2);
  });

  it('la clé elle-même n’est jamais écrite en base', async () => {
    await ask();
    const all = JSON.stringify(await prisma.usageLog.findMany());
    expect(all).not.toContain('gsk_key');
  });
});

describe('bascule quand une clé est saturée', () => {
  it('une clé dont la fenêtre est pleine est évitée ; les autres servent', async () => {
    const [alpha] = keyIds();
    // 20 requêtes/minute au total pour ce modèle : la clé « alpha » est pleine (marge de sécurité comprise)
    await prisma.usageLog.createMany({ data: Array.from({ length: 20 }, () => ({ userId, kind: 'transcription', model: TURBO, keyId: alpha!, audioSeconds: 10 })) });
    const used: string[] = [];
    for (let i = 0; i < 6; i++) { const l = await acquire([TURBO], { audioSeconds: 10 }); used.push(l.keyId); l.release(); }
    expect(used).not.toContain(alpha);
    expect(new Set(used).size).toBe(2); // les deux autres clés se partagent la charge
  });

  it('l’ancienne consommation d’avant la rotation (sans clé) est rattachée à la PREMIÈRE clé', async () => {
    const [first] = keyIds();
    await prisma.usageLog.createMany({ data: Array.from({ length: 20 }, () => ({ userId, kind: 'transcription', model: TURBO, keyId: '', audioSeconds: 10 })) });
    const used: string[] = [];
    for (let i = 0; i < 4; i++) { const l = await acquire([TURBO], { audioSeconds: 10 }); used.push(l.keyId); l.release(); }
    expect(used).not.toContain(first);
    const snap = (await snapshot()).find((m) => m.model === TURBO)!;
    expect(snap.perKey[0]!.windows.find((w) => w.key === 'rpm')!.used).toBe(20);
    expect(snap.perKey[1]!.windows.find((w) => w.key === 'rpm')!.used).toBe(0);
  });

  it('le modèle principal est essayé sur TOUTES les clés avant de se rabattre sur le repli', async () => {
    const [alpha, beta] = keyIds();
    for (const k of [alpha!, beta!]) await prisma.usageLog.createMany({ data: Array.from({ length: 20 }, () => ({ userId, kind: 'transcription', model: TURBO, keyId: k, audioSeconds: 10 })) });
    const lease = await acquire([TURBO, 'whisper-large-v3'], { audioSeconds: 10 });
    expect(lease.model).toBe(TURBO); // la 3e clé a encore de la place sur le modèle principal
    expect(lease.keyId).toBe(keyIds()[2]);
    lease.release();
  });

  it('quand toutes les clés sont pleines, on se rabat sur le modèle de repli', async () => {
    for (const k of keyIds()) await prisma.usageLog.createMany({ data: Array.from({ length: 20 }, () => ({ userId, kind: 'transcription', model: TURBO, keyId: k, audioSeconds: 10 })) });
    const lease = await acquire([TURBO, 'whisper-large-v3'], { audioSeconds: 10 });
    expect(lease.model).toBe('whisper-large-v3');
    lease.release();
  });
});

describe('quota total = somme des quotas de chaque clé', () => {
  it('attribue les mesures Groq à chaque clé et conserve cette attribution après réordonnancement', async () => {
    const [alpha, beta] = keyIds();
    await recordHeaders(TURBO, new Headers({ 'x-ratelimit-limit-requests': '2000', 'x-ratelimit-remaining-requests': '1993' }), alpha);
    await recordHeaders(TURBO, new Headers({ 'x-ratelimit-limit-requests': '2000', 'x-ratelimit-remaining-requests': '1888' }), beta);
    const before = (await snapshot()).find((m) => m.model === TURBO)!;
    expect(before.perKey.map((k) => k.reported?.remainingRequestsDay ?? null)).toEqual([1993, 1888, null]);
    const original = env.GROQ_API_KEYS;
    try {
      env.GROQ_API_KEYS = 'gsk_key_beta,gsk_key_alpha,gsk_key_gamma';
      const after = (await snapshot()).find((m) => m.model === TURBO)!;
      expect(after.perKey.map((k) => k.reported?.remainingRequestsDay ?? null)).toEqual([1888, 1993, null]);
    } finally { env.GROQ_API_KEYS = original; }
  });

  it('ne présente pas une ancienne mesure sans identifiant comme la mesure réelle d’une clé', async () => {
    await prisma.providerRateInfo.create({ data: { model: TURBO, remainingRequestsDay: 1234 } });
    const m = (await snapshot()).find((s) => s.model === TURBO)!;
    expect(m.perKey.every((k) => k.reported === null)).toBe(true);
  });

  it('les limites affichées sont multipliées par le nombre de clés, l’usage est cumulé', async () => {
    const [alpha, beta] = keyIds();
    await prisma.usageLog.createMany({ data: [
      ...Array.from({ length: 5 }, () => ({ userId, kind: 'transcription', model: TURBO, keyId: alpha!, audioSeconds: 60 })),
      ...Array.from({ length: 3 }, () => ({ userId, kind: 'transcription', model: TURBO, keyId: beta!, audioSeconds: 60 })),
    ] });
    const snap = (await snapshot()).find((m) => m.model === TURBO)!;
    expect(snap.keyCount).toBe(3);
    const w = (k: string) => snap.windows.find((x) => x.key === k)!;
    expect(w('rpm').limit).toBe(20 * 3);
    expect(w('rpd').limit).toBe(2000 * 3);
    expect(w('audioPerHour').limit).toBe(7200 * 3);
    expect(w('audioPerDay').limit).toBe(28800 * 3);
    expect(w('rpd').safeLimit).toBe(Math.floor(2000 * 0.85) * 3);
    expect(w('rpd').used).toBe(8); // 5 + 3
    expect(w('rpd').remaining).toBe(2000 * 3 - 8);
    expect(w('audioPerDay').used).toBe(8 * 60);
    expect(snap.perKey.map((k) => k.label)).toEqual(['Clé 1', 'Clé 2', 'Clé 3']);
    expect(snap.perKey[0]!.windows.find((x) => x.key === 'rpd')!.used).toBe(5);
    expect(snap.perKey[0]!.windows.find((x) => x.key === 'rpd')!.limit).toBe(2000); // détail : limite d'UNE clé
  });

  it('le modèle reste « disponible » tant qu’au moins une clé l’est', async () => {
    const [alpha, beta] = keyIds();
    for (const k of [alpha!, beta!]) await prisma.usageLog.createMany({ data: Array.from({ length: 20 }, () => ({ userId, kind: 'transcription', model: TURBO, keyId: k, audioSeconds: 10 })) });
    let snap = (await snapshot()).find((m) => m.model === TURBO)!;
    expect(snap.availableNow).toBe(true);
    expect(snap.perKey.map((k) => k.availableNow)).toEqual([false, false, true]);
    await prisma.usageLog.createMany({ data: Array.from({ length: 20 }, () => ({ userId, kind: 'transcription', model: TURBO, keyId: keyIds()[2]!, audioSeconds: 10 })) });
    snap = (await snapshot()).find((m) => m.model === TURBO)!;
    expect(snap.availableNow).toBe(false);
    expect(snap.nextAvailableAt).toBeTruthy();
  });

  it('l’API du tableau de bord annonce le nombre de clés sans jamais révéler une clé', async () => {
    const a = await login('alice@test.io');
    const r = await a.get('/api/ai/quotas');
    expect(r.status).toBe(200);
    expect(r.body.keys).toEqual({ count: 3, labels: ['Clé 1', 'Clé 2', 'Clé 3'] });
    const text = JSON.stringify(r.body);
    expect(text).not.toContain('gsk_');
    for (const id of keyIds()) expect(text).not.toContain(id);
    expect(r.body.models.find((m: { model: string }) => m.model === TURBO).windows.find((w: { key: string }) => w.key === 'rpd').limit).toBe(6000);
  });
});

describe('incidents du fournisseur sur une clé', () => {
  it('un 429 ne ferme QUE la clé concernée : les autres continuent de servir', async () => {
    behaviour = (auth) => (auth.includes('alpha') ? new Response(JSON.stringify({ error: { message: 'Rate limit reached. Please try again in 60s' } }), { status: 429, headers: { 'Content-Type': 'application/json', 'retry-after': '60' } }) : undefined);
    for (let i = 0; i < 6; i++) await ask(); // toutes aboutissent malgré la clé saturée
    const alphaCalls = chatCalls().filter((f) => bearer(f).includes('alpha')).length;
    expect(alphaCalls).toBe(1); // essayée une fois, puis mise en pause : plus jamais sollicitée
    expect(chatCalls().filter((f) => !bearer(f).includes('alpha')).length).toBeGreaterThanOrEqual(6);
    const snap = (await snapshot()).find((m) => m.model === CHAT)!;
    expect(snap.perKey[0]!.availableNow).toBe(false);
    expect(snap.perKey[1]!.availableNow).toBe(true);
  });

  it('une clé refusée (401) est mise de côté sans erreur pour l’utilisateur ; les appels suivants l’ignorent', async () => {
    behaviour = (auth) => (auth.includes('beta') ? json({ error: { message: 'Invalid API Key' } }, 401) : undefined);
    for (let i = 0; i < 6; i++) await expect(ask()).resolves.toBeTruthy();
    expect(chatCalls().filter((f) => bearer(f).includes('beta'))).toHaveLength(1);
    const snap = (await snapshot()).find((m) => m.model === CHAT)!;
    expect(snap.perKey[1]!.invalid).toBe(true);
    expect(snap.perKey[0]!.invalid).toBe(false);
  });

  it('si TOUTES les clés sont refusées : erreur claire 503 (pas de boucle infinie)', async () => {
    behaviour = () => json({ error: { message: 'Invalid API Key' } }, 401);
    const err = await ask().catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(503);
    expect((err as HttpError).code).toBe('AI_KEYS_INVALID');
    expect(chatCalls()).toHaveLength(3); // une tentative par clé, puis arrêt
  });
});
