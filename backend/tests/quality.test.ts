import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPrompt, cleanGlossary, cleanSegments } from '../src/modules/transcription/quality.js';
import { extractAndSplit, planCuts, probeDuration } from '../src/modules/transcription/ffmpeg.js';
import { drainQueue, fetchLog, H, installNetworkStubs, login, makeMedia, makeUser, prisma, resetDb } from './helpers.js';

describe('planCuts : coupe aux pauses', () => {
  it('repère une vraie pause pendant l’extraction et réutilise les morceaux à la reprise', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sv-silence-'));
    try {
      const input = join(dir, 'source.wav');
      const bin = (createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg') as { path: string }).path;
      execFileSync(bin, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=270', '-af', "volume=0:enable='between(t,220,230)'", input]);
      const steps: string[] = [];
      const parts = await extractAndSplit(input, join(dir, 'parts'), async (step) => { steps.push(step); });
      expect(parts).toHaveLength(2);
      expect(parts[1]!.offsetSec).toBeCloseTo(225, 0);
      expect(await probeDuration(parts[0]!.path)).toBeCloseTo(225, 0);
      expect(await probeDuration(parts[1]!.path)).toBeCloseTo(45, 0);
      expect(steps).toHaveLength(2);
      steps.length = 0;
      expect(await extractAndSplit(input, join(dir, 'parts'), async (step) => { steps.push(step); })).toEqual(parts);
      expect(steps).toEqual([]);
      // A paused v2 job keeps its original boundaries, even if they differ from today's silence detection.
      await writeFile(join(dir, 'parts', '.ready'), JSON.stringify({ v: 2, seg: 240, offsets: [0, 240] }));
      const upgraded = await extractAndSplit(input, join(dir, 'parts'));
      expect(upgraded[1]!.offsetSec).toBe(240);
      expect(await probeDuration(upgraded[0]!.path)).toBeCloseTo(240, 0);
      expect(await probeDuration(upgraded[1]!.path)).toBeCloseTo(30, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('sans pause : coupes régulières (comportement historique)', () => {
    expect(planCuts(660, [], 240)).toEqual([240, 480]);
    expect(planCuts(360, [], 240)).toEqual([240]);
    expect(planCuts(200, [], 240)).toEqual([]);
  });

  it('déplace la coupe au milieu de la pause la plus proche', () => {
    const cuts = planCuts(600, [{ start: 225, end: 227 }, { start: 400, end: 401 }], 240);
    expect(cuts[0]).toBe(226); // pause à 226 s plutôt qu'une coupe sèche à 240 s
    expect(cuts.length).toBe(2);
  });

  it('ignore les pauses trop loin ou trop proches du début de morceau', () => {
    expect(planCuts(400, [{ start: 100, end: 101 }, { start: 330, end: 331 }], 240)).toEqual([240]);
    expect(planCuts(400, [{ start: 20, end: 21 }], 240)).toEqual([240]);
  });
});

describe('glossaire et prompt Whisper', () => {
  it('nettoie le glossaire (lignes, doublons de virgules, longueur)', () => {
    expect(cleanGlossary('Kubernetes\n\nJean-Étienne ;  OKR,, ')).toBe('Kubernetes, Jean-Étienne, OKR');
    expect(cleanGlossary(null)).toBe('');
    expect(cleanGlossary('a'.repeat(900)).length).toBe(500);
  });

  it('assemble vocabulaire + fin du morceau précédent', () => {
    expect(buildPrompt('', '')).toBeUndefined();
    expect(buildPrompt('OKR, Kubernetes')).toBe('Vocabulaire : OKR, Kubernetes.');
    const long = `${'mot '.repeat(100)}fin de phrase`;
    const p = buildPrompt('OKR', long)!;
    expect(p.startsWith('Vocabulaire : OKR. ')).toBe(true);
    expect(p.endsWith('fin de phrase')).toBe(true);
    expect(p.length).toBeLessThan(260);
  });
});

describe('filtre des segments inventés', () => {
  const seg = (text: string, extra: object = {}) => ({ start: 0, end: 1, text, ...extra });

  it('garde tout sans indicateurs de confiance et la parole fiable', () => {
    expect(cleanSegments([seg('Bonjour'), seg('Sous-titrage ST’ 501')])).toHaveLength(2);
    expect(cleanSegments([seg('Bonjour à tous', { no_speech_prob: 0.02, avg_logprob: -0.2, compression_ratio: 1.4 })])).toHaveLength(1);
  });

  it('retire le silence, les boucles de répétitions et les phrases de sous-titrage peu fiables', () => {
    const out = cleanSegments([
      seg('Merci.', { no_speech_prob: 0.9, avg_logprob: -1.6, compression_ratio: 1 }),
      seg('la la la la la la la la', { no_speech_prob: 0.1, avg_logprob: -0.9, compression_ratio: 3.1 }),
      seg('Sous-titrage ST’ 501', { no_speech_prob: 0.5, avg_logprob: -1.2, compression_ratio: 1 }),
      seg('Le budget est validé', { no_speech_prob: 0.05, avg_logprob: -0.3, compression_ratio: 1.3 }),
    ]);
    expect(out.map((s) => s.text)).toEqual(['Le budget est validé']);
  });

  it('retire l’écho du glossaire dans un silence mais pas la même phrase prononcée avec confiance', () => {
    const prompt = 'Vocabulaire : Kubernetes, OKR.';
    expect(cleanSegments([seg('Vocabulaire : Kubernetes, OKR.', { no_speech_prob: 0.5, avg_logprob: -1.1 })], prompt)).toHaveLength(0);
    expect(cleanSegments([seg('Kubernetes, OKR', { no_speech_prob: 0.01, avg_logprob: -0.2 })], prompt)).toHaveLength(1);
  });

  it('réduit une boucle de 4 répétitions ou plus à un seul segment', () => {
    const s = (t: string) => seg(t, { no_speech_prob: 0.1, avg_logprob: -0.5, compression_ratio: 1.2 });
    expect(cleanSegments([s('Oui.'), s('Oui.'), s('Oui.')]).length).toBe(3); // 3 fois : c'est de la vraie parole
    expect(cleanSegments([s('Non.'), s('Non.'), s('Non.'), s('Non.'), s('Non.'), s('Fin.')]).map((x) => x.text)).toEqual(['Non.', 'Fin.']);
  });
});

describe('bout en bout : glossaire, qualité maximale, FLAC', () => {
  let agent: Awaited<ReturnType<typeof login>>;
  beforeAll(async () => {
    installNetworkStubs();
    await resetDb();
    await makeUser('qual@test.io');
    agent = await login('qual@test.io');
  });

  it('envoie le glossaire comme prompt, le modèle précis en premier et de l’audio FLAC', async () => {
    const res = await agent.post('/api/recordings/import').set(H)
      .field('glossary', 'Kubernetes\nJean-Étienne').field('highQuality', 'true')
      .attach('file', readFileSync(makeMedia('wav', 3)), 'reunion.wav');
    expect(res.status).toBe(202);
    await drainQueue();
    const rec = await prisma.recording.findUniqueOrThrow({ where: { id: res.body.recording.id } });
    expect(rec.status).toBe('COMPLETED');
    expect(rec.glossary).toBe('Kubernetes, Jean-Étienne');
    expect(rec.highQuality).toBe(true);
    const call = fetchLog.filter((f) => f.url.includes('audio/transcriptions')).pop()!;
    const form = call.body as FormData;
    expect(form.get('prompt')).toBe('Vocabulaire : Kubernetes, Jean-Étienne.');
    expect(form.get('model')).toBe('whisper-large-v3'); // qualité maximale : le modèle précis d'abord
    const file = form.get('file') as File;
    expect(file.name.endsWith('.flac')).toBe(true);
    expect(file.type).toBe('audio/flac');
  });

  it('sans option : modèle rapide d’abord, pas de prompt sur le premier morceau', async () => {
    const res = await agent.post('/api/recordings/import').set(H).attach('file', readFileSync(makeMedia('wav', 3)), 'note.wav');
    await drainQueue();
    expect((await prisma.recording.findUniqueOrThrow({ where: { id: res.body.recording.id } })).status).toBe('COMPLETED');
    const form = fetchLog.filter((f) => f.url.includes('audio/transcriptions')).pop()!.body as FormData;
    expect(form.get('model')).toBe('whisper-large-v3-turbo');
    expect(form.get('prompt')).toBeNull();
  });
});
