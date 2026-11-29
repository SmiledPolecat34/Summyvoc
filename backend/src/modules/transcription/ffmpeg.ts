import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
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

function run(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d: Buffer) => {
      err = (err + d.toString()).slice(-4000);
    });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(err) : reject(new Error(`ffmpeg exit ${code}: ${err.slice(-500)}`))));
  });
}

/** Duration in seconds, parsed from ffmpeg's banner (avoids shipping ffprobe). */
export async function probeDuration(input: string): Promise<number> {
  const bin = resolveFfmpeg();
  const out = await new Promise<string>((resolve) => {
    const p = spawn(bin, ['-i', input, '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('close', () => resolve(err));
    p.on('error', () => resolve(''));
  });
  const times = [...out.matchAll(/time=(\d+):(\d+):(\d+\.?\d*)/g)];
  const last = times[times.length - 1];
  if (last) return Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
  const m = out.match(/Duration: (\d+):(\d+):(\d+\.?\d*)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

export const SEGMENT_SECONDS = env.AUDIO_SEGMENT_SECONDS;

/**
 * Extracts ONLY the audio track (video is discarded), downmixes to 16 kHz mono, compresses to
 * 32 kbps MP3 and cuts into fixed-length pieces so each Groq request stays far below its size limit.
 * Returns pieces with their start offset so timestamps can be re-based on the original timeline.
 */
export async function extractAndSplit(input: string, outDir: string): Promise<{ path: string; offsetSec: number }[]> {
  await mkdir(outDir, { recursive: true });
  // Pieces from a previous (paused/interrupted) attempt are reused: no need to re-extract the audio.
  const marker = join(outDir, '.ready');
  if (!existsSync(marker)) await run(resolveFfmpeg(), [
    '-y', '-i', input, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '16000',
    '-c:a', 'libmp3lame', '-b:a', '32k',
    '-f', 'segment', '-segment_time', String(SEGMENT_SECONDS), '-reset_timestamps', '1',
    join(outDir, 'part_%04d.mp3'),
  ]).then(() => writeFile(marker, String(SEGMENT_SECONDS)));
  const files = (await readdir(outDir)).filter((f) => f.startsWith('part_')).sort();
  return files.map((f, i) => ({ path: join(outDir, f), offsetSec: i * SEGMENT_SECONDS }));
}
