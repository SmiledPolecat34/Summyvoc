import { api, ApiError } from '../../services/api';

export interface UploadConfig { maxBytes: number; chunkBytes: number }
interface UploadState { id: string; received: number; size: number; chunkBytes: number }

export interface UploadOptions {
  language?: string;
  folderId?: string;
  glossary?: string;
  highQuality?: boolean;
  onProgress: (pct: number, receivedBytes: number) => void;
  /** Called while the connection is down / the server is unreachable and an automatic retry is scheduled. */
  onRetry?: (attempt: number, waitSec: number) => void;
  signal?: AbortSignal;
}

const MAX_CONSECUTIVE_FAILURES = 10;
const keyFor = (f: File) => `sv-upload:${f.name}:${f.size}:${f.lastModified}`;
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable: no resume after reload */ } },
  del: (k: string) => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Annulé', 'AbortError')); }, { once: true });
});

/** Network failure, timeout, or a server hiccup: worth retrying. Other 4xx errors are final. */
const retryable = (e: unknown) => {
  if (e instanceof ApiError) return e.status === 0 || e.status >= 500 || e.status === 408 || e.status === 429;
  return e instanceof TypeError; // fetch() rejects with TypeError when the network is down
};

async function waitOnline(signal?: AbortSignal) {
  while (typeof navigator !== 'undefined' && navigator.onLine === false) await sleep(1000, signal);
}

/**
 * Resumable upload: the file is sent in chunks; after a dropped connection, a reload, or even closing the tab,
 * sending the same file again continues from the last byte the server received.
 */
export async function uploadResumable(file: File, opts: UploadOptions): Promise<{ recordingId: string }> {
  const key = keyFor(file);

  const open = async (): Promise<UploadState> => {
    const saved = store.get(key);
    if (saved) {
      try {
        return await api<UploadState>(`/recordings/uploads/${saved}`);
      } catch (e) {
        if (retryable(e)) throw e;
        store.del(key); // expired, finished or deleted on the server: start over
      }
    }
    const created = await api<UploadState>('/recordings/uploads', { body: { name: file.name, size: file.size, language: opts.language || undefined, folderId: opts.folderId || undefined, glossary: opts.glossary || undefined, highQuality: opts.highQuality || undefined } });
    store.set(key, created.id);
    return created;
  };

  let failures = 0;
  const guarded = async <T>(fn: () => Promise<T>): Promise<T> => {
    for (;;) {
      try {
        await waitOnline(opts.signal);
        const r = await fn();
        failures = 0;
        return r;
      } catch (e) {
        if ((e as Error).name === 'AbortError') throw e;
        if (!retryable(e) || ++failures > MAX_CONSECUTIVE_FAILURES) throw e;
        const wait = Math.min(30, 2 ** Math.min(failures, 5));
        opts.onRetry?.(failures, wait);
        await sleep(wait * 1000, opts.signal);
      }
    }
  };

  const st = await guarded(open);
  let offset = st.received;
  opts.onProgress((offset / file.size) * 100, offset);

  while (offset < file.size) {
    const end = Math.min(file.size, offset + st.chunkBytes);
    try {
      const r = await guarded(() => api<{ received: number }>(`/recordings/uploads/${st.id}?offset=${offset}`, { method: 'PUT', raw: file.slice(offset, end), headers: { 'Content-Type': 'application/octet-stream' }, signal: opts.signal }));
      offset = r.received;
    } catch (e) {
      // The server knows better than we do where it is (chunk already stored, or partial file wiped by a restart).
      const received = e instanceof ApiError && e.code === 'OFFSET_MISMATCH' ? (e.details as { received?: number } | undefined)?.received : undefined;
      if (typeof received !== 'number') throw e;
      offset = received;
    }
    opts.onProgress((offset / file.size) * 100, offset);
  }

  try {
    const done = await guarded(() => api<{ recording: { id: string } }>(`/recordings/uploads/${st.id}/complete`, { method: 'POST', body: {}, signal: opts.signal }));
    store.del(key);
    return { recordingId: done.recording.id };
  } catch (e) {
    if (e instanceof ApiError && e.code === 'OFFSET_MISMATCH') return uploadResumable(file, opts); // partial file lost: resend from the server's offset
    throw e;
  }
}

/** Cancels a started upload (frees the server disk). Best effort. */
export async function cancelUpload(file: File) {
  const key = keyFor(file);
  const id = store.get(key);
  store.del(key);
  if (id) await api(`/recordings/${id}/cancel`, { method: 'POST', body: {} }).catch(() => undefined);
}
