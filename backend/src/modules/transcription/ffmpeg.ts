import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { env } from '../../config/env.js';

const require = createRequire(import.meta.url);

function resolveFfmpeg(): string {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    // Bundled static binary (dev / Windows). In Docker we install the system ffmpeg instead.
    const p = (require('@ffmpeg-installer/ffmpeg') as { path: string }).path;
    if (existsSync(p)) return p;
  } catch {
    /* fall through */
  }
  return 'ffmpeg';
}

function run(bin: string, args: string[], onStderr?: (text: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d: Buffer) => {
      onStderr?.(d.toString());
      err = (err + d.toString()).slice(-4000);
    });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(err) : reject(new Error(`ffmpeg exit ${code}: ${err.slice(-500)}`))));
  });
}

const clock = (m: RegExpMatchArray) => Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);

/** Runs ffmpeg and returns its stderr (whatever the exit code: `ffmpeg -i file` alone exits 1 after printing the banner). */
function stderrOf(args: string[]): Promise<string> {
  return new Promise<string>((resolve) => {
    const p = spawn(resolveFfmpeg(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('close', () => resolve(err));
    p.on('error', () => resolve(''));
  });
}

/**
 * Duration in seconds (avoids shipping ffprobe). The container header is read first: instant, even for a 2 GB video.
 * Only when it is missing (e.g. MediaRecorder WebM files have none) is the audio decoded to measure it.
 */
export async function probeDuration(input: string): Promise<number> {
  const banner = (await stderrOf(['-hide_banner', '-i', input])).match(/Duration: (\d+):(\d+):(\d+\.?\d*)/);
  if (banner && clock(banner) > 0) return clock(banner);
  const out = await stderrOf(['-hide_banner', '-i', input, '-vn', '-f', 'null', '-']);
  const times = [...out.matchAll(/time=(\d+):(\d+):(\d+\.?\d*)/g)];
  const last = times[times.length - 1];
  if (last) return clock(last);
  const m = out.match(/Duration: (\d+):(\d+):(\d+\.?\d*)/);
  return m ? clock(m) : 0;
}

export const SEGMENT_SECONDS = env.AUDIO_SEGMENT_SECONDS;

/** Pauses (silences) found in an audio file, in seconds. Streams ffmpeg's log: nothing big is kept in memory. */
export function scanSilences(input: string): Promise<{ start: number; end: number }[]> {
  return new Promise((resolve) => {
    const found: { start: number; end: number }[] = [];
    let pending: number | null = null;
    let rest = '';
    const p = spawn(resolveFfmpeg(), ['-hide_banner', '-nostats', '-i', input, '-vn', '-af', 'silencedetect=noise=-35dB:d=0.4', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
    p.stderr.on('data', (d: Buffer) => {
      const lines = (rest + d.toString()).split(/\r?\n/);
      rest = lines.pop() ?? '';
      for (const line of lines) {
        const a = line.match(/silence_start: (-?\d+\.?\d*)/);
        if (a) pending = Math.max(0, Number(a[1]));
        const b = line.match(/silence_end: (-?\d+\.?\d*)/);
        if (b && pending !== null) { found.push({ start: pending, end: Number(b[1]) }); pending = null; }
      }
    });
    p.on('close', () => resolve(found));
    p.on('error', () => resolve([])); // no silence info: the caller falls back to fixed-length pieces
  });
}

/**
 * Where to cut. Aims at one piece every `target` seconds but moves each cut to the nearest pause (middle of a silence),
 * so a word is never sliced in two. With no usable pause nearby it falls back to the exact multiple (hard cut).
 * Returns the cut times (the first piece starts at 0).
 */
export function planCuts(total: number, silences: { start: number; end: number }[], target: number): number[] {
  const mids = silences.map((s) => (s.start + s.end) / 2);
  const cuts: number[] = [];
  let last = 0;
  while (total - last > target) {
    const ideal = last + target;
    let best: number | undefined;
    for (const m of mids) {
      if (m < ideal - 45 || m > ideal + 20 || m <= last + 60 || m >= total - 5) continue;
      if (best === undefined || Math.abs(m - ideal) < Math.abs(best - ideal)) best = m;
    }
    last = best ?? ideal;
    cuts.push(Math.round(last * 1000) / 1000);
  }
  return cuts;
}

interface Marker { v: 3; seg: number; offsets: number[] }

/**
 * Extracts ONLY the audio track (video is discarded) as 16 kHz mono FLAC (lossless: the compression of the old 32 kbps MP3
 * cost accuracy on noisy sources), with a gentle high-pass against rumble, then cuts it into pieces of about
 * SEGMENT_SECONDS at the nearest pause. Each piece stays far below Groq's request size limit.
 * Returns pieces with their start offset so timestamps can be re-based on the original timeline.
 */
export async function extractAndSplit(input: string, outDir: string, onStep?: (step: string) => Promise<void>): Promise<{ path: string; offsetSec: number }[]> {
  await mkdir(outDir, { recursive: true });
  const marker = join(outDir, '.ready');
  const bin = resolveFfmpeg();
  let previous: Partial<Marker> | undefined;
  try { previous = JSON.parse(await readFile(marker, 'utf-8')) as Partial<Marker>; } catch { /* no valid cache */ }
  // Pieces from a previous (paused/interrupted) attempt are reused: no need to re-extract the audio.
  // v2 used stream-copy: every FLAC inherited the FULL source duration, inflating quota usage per piece.
  if (previous?.v !== 3) {
    // Keep the old manifest until success, so an interrupted upgrade still knows the saved cut boundaries.
    for (const f of await readdir(outDir)) if (f !== '.ready') await rm(join(outDir, f), { force: true });
    const full = join(outDir, 'full.flac');
    await onStep?.('Préparation de l’audio : extraction du son et repérage des silences');
    // Detect pauses in the same pass as extraction. Decoding full.flac a second time is costly on Render Free.
    const silences: { start: number; end: number }[] = [];
    let pending: number | null = null;
    let rest = '';
    await run(bin, ['-y', '-i', input, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-af', 'highpass=f=80,silencedetect=noise=-35dB:d=0.4', '-c:a', 'flac', full], (text) => {
      const lines = (rest + text).split(/\r?\n/);
      rest = lines.pop() ?? '';
      for (const line of lines) {
        const a = line.match(/silence_start: (-?\d+\.?\d*)/);
        if (a) pending = Math.max(0, Number(a[1]));
        const b = line.match(/silence_end: (-?\d+\.?\d*)/);
        if (b && pending !== null) { silences.push({ start: pending, end: Number(b[1]) }); pending = null; }
      }
    });
    await onStep?.('Préparation de l’audio : découpage en morceaux');
    const total = await probeDuration(full);
    // Keep old cut boundaries when upgrading a paused job: persisted transcript timestamps depend on them.
    const cuts = Array.isArray(previous?.offsets) ? previous.offsets.slice(1)
      : total > SEGMENT_SECONDS ? planCuts(total, silences, SEGMENT_SECONDS) : [];
    await run(bin, [
      '-y', '-i', full, '-c', 'copy', '-f', 'segment', '-reset_timestamps', '1',
      ...(cuts.length ? ['-segment_times', cuts.join(',')] : ['-segment_time', '100000']),
      join(outDir, 'part_%04d.flac'),
    ]);
    // The segment muxer also carries cumulative sample counts when encoding FLAC directly.
    // Each piece needs its own encoder so STREAMINFO stores its actual sample count.
    for (const file of (await readdir(outDir)).filter((f) => /^part_\d+\.flac$/.test(f)).sort()) {
      const path = join(outDir, file);
      const fixed = `${path}.fixed.flac`;
      await run(bin, ['-y', '-i', path, '-c:a', 'flac', fixed]);
      await rename(fixed, path);
    }
    await rm(full, { force: true }); // the pieces are all that is needed from here on
    const m: Marker = { v: 3, seg: SEGMENT_SECONDS, offsets: [0, ...cuts] };
    await writeFile(marker, JSON.stringify(m));
  }
  const files = (await readdir(outDir)).filter((f) => f.startsWith('part_')).sort();
  let offsets: number[] = [];
  try {
    const m = JSON.parse(await readFile(marker, 'utf-8')) as Partial<Marker>;
    if (Array.isArray(m.offsets)) offsets = m.offsets;
  } catch { /* old marker (fixed-length pieces) */ }
  const seg = Number((await readFile(marker, 'utf-8').catch(() => '')) || SEGMENT_SECONDS);
  const empty = await Promise.all(files.map(async (f) => (await stat(join(outDir, f))).size === 0));
  return files.flatMap((f, i) => (empty[i] ? [] : [{ path: join(outDir, f), offsetSec: offsets[i] ?? i * (Number.isFinite(seg) && seg > 0 ? seg : SEGMENT_SECONDS) }]));
}
