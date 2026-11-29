import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { Express } from 'express';
import { vi } from 'vitest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/modules/auth/auth.js';
import { drainQueue, startWorker, stopWorker } from '../src/modules/jobs/queue.js';
import { prisma } from '../src/shared/core.js';
import { recordingDir } from '../src/modules/transcription/handler.js';

export const PASSWORD = 'Sup3r-Secret-Pass';
export const app: Express = createApp();
export { prisma, drainQueue, startWorker, stopWorker };

export async function resetDb() {
  // Deleting users cascades to everything they own.
  await prisma.session.deleteMany();
  await prisma.user.deleteMany();
}

export async function makeUser(email: string, role: 'ADMIN' | 'USER' = 'USER', extra: Record<string, unknown> = {}) {
  return prisma.user.create({ data: { name: email.split('@')[0]!, email, role, passwordHash: await hashPassword(PASSWORD), ...extra } });
}

type Agent = ReturnType<typeof request.agent>;
export const H = { 'X-Requested-With': 'summyvoc' };

export async function login(email: string): Promise<Agent> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set(H).send({ email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}
export const post = (a: Agent, url: string, body?: object) => a.post(url).set(H).send(body ?? {});
export const put = (a: Agent, url: string, body?: object) => a.put(url).set(H).send(body ?? {});
export const patch = (a: Agent, url: string, body?: object) => a.patch(url).set(H).send(body ?? {});
export const del = (a: Agent, url: string) => a.delete(url).set(H);

const FFMPEG = (createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg') as { path: string }).path;

/** Generates real media with ffmpeg so import/extraction paths run for real. */
export function makeMedia(kind: 'wav' | 'mp4' | 'mp3', seconds = 3): string {
  const dir = mkdtempSync(join(tmpdir(), 'sv-media-'));
  const out = join(dir, `sample.${kind}`);
  const audio = ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`];
  const args = kind === 'mp4'
    ? [...audio, '-f', 'lavfi', '-i', `testsrc=size=160x120:rate=10:duration=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out]
    : [...audio, out];
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', ...args]);
  return out;
}

export const scratchFiles = (recordingId: string): string[] => {
  try {
    return readdirSync(recordingDir(recordingId));
  } catch {
    return [];
  }
};
export const ensureTmp = () => mkdirSync(recordingDir('_x'), { recursive: true });

/* ------------------------------ network stubs ------------------------------ */
export interface FetchLog { url: string; method: string; body?: unknown; headers: Record<string, string> }
export const fetchLog: FetchLog[] = [];

type Responder = (url: string, init: RequestInit) => Response | undefined | Promise<Response | undefined>;
const extra: Responder[] = [];
export const addResponder = (r: Responder) => extra.push(r);
export const clearResponders = () => { extra.length = 0; fetchLog.length = 0; };

export const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

export const SUMMARY_MD = '# Réunion produit\n\n## Résumé général\nL’équipe a validé le budget [00:00:01].\n\n## Décisions prises\n- Lancer la bêta en mars\n- Embaucher un designer\n\n## Actions à réaliser\n| Responsable | Action |\n|---|---|\n| Non précisé | Préparer la bêta |\n';
export const QUIZ_JSON = { questions: [
  { type: 'mcq_single', question: 'Quand la bêta est-elle lancée ?', options: ['Janvier', 'Mars', 'Juin'], answer: [1], explanation: 'Décision de lancer en mars.', topic: 'Planning', sourceSeconds: 1 },
  { type: 'true_false', question: 'Un designer sera embauché.', answer: true, explanation: 'Décision actée.', topic: 'RH', sourceSeconds: 2 },
  { type: 'cloze', question: 'La bêta sera lancée en ____.', answer: 'mars', explanation: 'Voir décisions.', topic: 'Planning' },
  { type: 'open', question: 'Quel budget a été validé ?', answer: 'Le budget produit', explanation: 'Cité au début.', topic: 'Budget' },
] };

/** Stubs Groq (transcription + chat) and Notion; anything else fails loudly. */
export function installNetworkStubs() {
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    let body: unknown = init.body;
    if (typeof init.body === 'string') {
      try { body = JSON.parse(init.body); } catch { /* keep string */ }
    }
    fetchLog.push({ url, method: init.method ?? 'GET', body, headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>)) });
    for (const r of extra) {
      const res = await r(url, init);
      if (res) return res;
    }
    if (url.includes('api.groq.com/openai/v1/audio/transcriptions')) {
      return json({ language: 'french', text: 'Bonjour à tous. Le budget est validé.', segments: [{ start: 0, end: 1.5, text: ' Bonjour à tous.' }, { start: 1.5, end: 3, text: ' Le budget est validé.' }] });
    }
    if (url.includes('api.groq.com/openai/v1/chat/completions')) {
      const b = body as { messages: { role: string; content: string }[]; stream?: boolean; response_format?: unknown };
      const sys = b.messages[0]?.content ?? '';
      if (b.stream) {
        const enc = new TextEncoder();
        const chunks = ['Le budget a été validé ', '[S1].'];
        const stream = new ReadableStream({ start(c) { chunks.forEach((t) => c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`))); c.enqueue(enc.encode('data: [DONE]\n\n')); c.close(); } });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      let content = SUMMARY_MD;
      if (sys.includes('génères un quiz')) content = JSON.stringify(QUIZ_JSON);
      else if (sys.includes('flashcards')) content = JSON.stringify({ cards: [{ front: 'Quand la bêta ?', back: 'En mars', sourceSeconds: 1 }, { front: 'Qui embaucher ?', back: 'Un designer' }] });
      else if (sys.includes('UNE section')) content = '## Résumé général\nSection réécrite.\n';
      else if (sys.includes('Fiche de révision') || sys.includes('fiche de révision')) content = '# Fiche de révision : Produit\n\n## Concepts essentiels\n- Bêta\n';
      return json({ choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 50 } });
    }
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) return real(input, init);
    throw new Error(`Unexpected network call in test: ${url}`);
  });
}
