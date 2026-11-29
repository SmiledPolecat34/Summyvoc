import { api } from '../../services/api';

export type SourceMode = 'MICROPHONE' | 'SYSTEM' | 'TAB' | 'MIC_SYSTEM';

export class CaptureError extends Error {
  constructor(message: string, public hint?: string) {
    super(message);
  }
}

export function capabilities() {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  return {
    mic: Boolean(md?.getUserMedia),
    display: Boolean(md?.getDisplayMedia),
    recorder: typeof MediaRecorder !== 'undefined',
    secure: typeof window !== 'undefined' && window.isSecureContext,
    chromium: /Chrome\/|Edg\//.test(navigator.userAgent),
    windows: /Windows/.test(navigator.userAgent),
  };
}

export function pickMime(): string {
  const list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  return list.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) ?? '';
}

export async function listMics(): Promise<MediaDeviceInfo[]> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === 'audioinput');
}

export interface Capture {
  /** Mixed audio-only stream (this is what gets recorded). */
  stream: MediaStream;
  analyser: AnalyserNode;
  sources: { mic: boolean; system: boolean };
  /** Human readable remarks to show before recording (e.g. echo risk). */
  notes: string[];
  stop: () => void;
}

interface Hooks { onSourceEnded?: (which: 'mic' | 'system') => void }

const displayHelp: Record<'SYSTEM' | 'TAB', string> = {
  SYSTEM: 'Dans la fenêtre de partage, choisissez « Écran entier » puis cochez « Partager l’audio du système ». Le partage d’une simple fenêtre n’inclut pas le son.',
  TAB: 'Dans la fenêtre de partage, choisissez l’onglet « Onglet Chrome/Edge » puis cochez « Partager l’audio de l’onglet ».',
};

async function getMic(deviceId?: string): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (e) {
    const name = (e as DOMException).name;
    if (name === 'NotAllowedError') throw new CaptureError('Accès au microphone refusé.', 'Autorisez le micro via l’icône de cadenas de la barre d’adresse, puis réessayez.');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new CaptureError('Microphone introuvable.', 'Branchez un micro ou choisissez-en un autre dans la liste.');
    throw new CaptureError('Impossible d’ouvrir le microphone.', (e as Error).message);
  }
}

async function getDisplayAudio(mode: 'SYSTEM' | 'TAB'): Promise<MediaStream> {
  let stream: MediaStream;
  try {
    // Browsers require video:true for getDisplayMedia; the video track is dropped immediately (audio only is kept).
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } as MediaTrackConstraints, systemAudio: 'include' } as DisplayMediaStreamOptions);
  } catch (e) {
    const name = (e as DOMException).name;
    if (name === 'NotAllowedError') throw new CaptureError('Partage annulé ou refusé.', displayHelp[mode]);
    throw new CaptureError('Capture du son impossible dans ce navigateur.', (e as Error).message);
  }
  const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface; // 'monitor' | 'window' | 'browser'
  stream.getVideoTracks().forEach((t) => t.stop()); // never keep images
  if (stream.getAudioTracks().length === 0) {
    stream.getTracks().forEach((t) => t.stop());
    const why = surface === 'window' ? 'Le partage d’une fenêtre ne transmet pas le son sous Windows.' : 'La source choisie ne fournit pas de piste audio.';
    throw new CaptureError(`Aucun son reçu. ${why}`, displayHelp[mode]);
  }
  if (mode === 'SYSTEM' && surface && surface !== 'monitor') throw Object.assign(new CaptureError('Source non adaptée', ''), { soft: true, surface, stream });
  return stream;
}

/** Opens the requested sources and mixes them into a single audio stream through Web Audio. */
export async function openCapture(mode: SourceMode, micId: string | undefined, hooks: Hooks = {}): Promise<Capture> {
  const caps = capabilities();
  if (!caps.secure) throw new CaptureError('Contexte non sécurisé.', 'La capture audio exige HTTPS (ou localhost).');
  if (!caps.recorder) throw new CaptureError('Enregistrement non pris en charge par ce navigateur.', 'Utilisez Chrome ou Edge.');
  if (mode !== 'MICROPHONE' && !caps.display) throw new CaptureError('Capture du son système/onglet non disponible.', 'Utilisez Chrome ou Edge sur ordinateur.');

  const owned: MediaStream[] = [];
  const notes: string[] = [];
  const sources = { mic: false, system: false };
  const ctx = new AudioContext();
  const dest = ctx.createMediaStreamDestination();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.6;
  const mix = ctx.createGain();
  mix.connect(analyser);
  mix.connect(dest);

  const attach = (s: MediaStream, which: 'mic' | 'system') => {
    owned.push(s);
    ctx.createMediaStreamSource(new MediaStream(s.getAudioTracks())).connect(mix);
    s.getAudioTracks().forEach((t) => t.addEventListener('ended', () => hooks.onSourceEnded?.(which)));
    sources[which] = true;
  };
  const cleanup = () => {
    owned.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    void ctx.close().catch(() => undefined);
  };

  try {
    if (mode === 'MICROPHONE' || mode === 'MIC_SYSTEM') attach(await getMic(micId), 'mic');
    if (mode === 'SYSTEM' || mode === 'TAB' || mode === 'MIC_SYSTEM') {
      try {
        attach(await getDisplayAudio(mode === 'TAB' ? 'TAB' : 'SYSTEM'), 'system');
      } catch (e) {
        const soft = e as { soft?: boolean; surface?: string; stream?: MediaStream };
        if (soft.soft && soft.stream) {
          // Audio exists but the user shared a tab/window instead of the whole screen: usable, but flag it.
          attach(soft.stream, 'system');
          notes.push('Vous avez partagé un onglet ou une fenêtre : seul le son de cette source est capté, pas celui de Teams/Discord si ce n’est pas cette source.');
        } else throw e;
      }
    }
    if (mode === 'MIC_SYSTEM') notes.push('Utilisez un casque : avec des haut-parleurs, le micro recaptera le son système (écho) et la transcription sera dégradée.');
    await ctx.resume();
  } catch (e) {
    cleanup();
    throw e;
  }
  return { stream: dest.stream, analyser, sources, notes, stop: cleanup };
}

/** RMS level 0..1 from an analyser. */
export function readLevel(a: AnalyserNode, buf: Uint8Array<ArrayBuffer>): number {
  a.getByteTimeDomainData(buf);
  let sum = 0;
  for (const v of buf) {
    const d = (v - 128) / 128;
    sum += d * d;
  }
  return Math.sqrt(sum / buf.length);
}

export type LinkStatus = 'connected' | 'retrying' | 'offline';

/** Records the mixed stream and uploads it progressively; failed chunks are retried, never dropped. */
export class LiveRecorder {
  private rec: MediaRecorder;
  private queue: { index: number; blob: Blob }[] = [];
  private nextIndex = 0;
  private draining = false;
  private stopped = false;
  private waiters: (() => void)[] = [];
  uploaded = 0;
  status: LinkStatus = 'connected';
  constructor(stream: MediaStream, private recordingId: string, private onStatus: (s: LinkStatus, uploaded: number, pending: number) => void) {
    const mimeType = pickMime();
    this.rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 64_000 });
    this.rec.ondataavailable = (e) => {
      if (e.data.size > 0) {
        this.queue.push({ index: this.nextIndex++, blob: e.data });
        void this.drain();
      }
    };
  }
  start() { this.rec.start(5000); }
  pause() { if (this.rec.state === 'recording') this.rec.pause(); }
  resume() { if (this.rec.state === 'paused') this.rec.resume(); }
  get state() { return this.rec.state; }

  private async drain() {
    if (this.draining) return;
    this.draining = true;
    let delay = 1000;
    while (this.queue.length) {
      const item = this.queue[0]!;
      try {
        await api(`/recordings/${this.recordingId}/chunks?index=${item.index}`, { raw: item.blob, headers: { 'Content-Type': 'application/octet-stream' } });
        this.queue.shift();
        this.uploaded++;
        delay = 1000;
        this.status = 'connected';
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) { this.status = 'offline'; this.onStatus('offline', this.uploaded, this.queue.length); break; }
        this.status = 'retrying';
        this.onStatus('retrying', this.uploaded, this.queue.length);
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(15000, delay * 2);
        continue;
      }
      this.onStatus(this.status, this.uploaded, this.queue.length);
    }
    this.draining = false;
    this.waiters.splice(0).forEach((w) => w());
  }

  /**
   * Stops recording and resolves once every chunk has reached the server (or rejects if the server refuses).
   * Safe to call again after a failure: it re-sends whatever is still queued (nothing recorded is ever dropped).
   */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.status === 'offline') this.status = 'connected';
    await new Promise<void>((resolve) => {
      this.rec.onstop = () => resolve();
      if (this.rec.state !== 'inactive') this.rec.stop();
      else resolve();
    });
    await new Promise((r) => setTimeout(r, 50)); // last dataavailable is dispatched before onstop
    void this.drain();
    if (this.queue.length || this.draining) await new Promise<void>((r) => this.waiters.push(r));
    if ((this.status as LinkStatus) === 'offline') throw new Error('Le serveur a refusé des données audio.');
  }
}
