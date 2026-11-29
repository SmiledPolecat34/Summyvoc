export class ApiError extends Error {
  constructor(public status: number, message: string, public code = 'ERROR', public details?: unknown) {
    super(message);
  }
}

type Opts = { method?: string; body?: unknown; form?: FormData; raw?: BodyInit; signal?: AbortSignal; headers?: Record<string, string> };

let onUnauthorized: (() => void) | undefined;
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

export async function api<T = unknown>(path: string, opts: Opts = {}): Promise<T> {
  const method = opts.method ?? (opts.body || opts.form || opts.raw ? 'POST' : 'GET');
  const headers: Record<string, string> = { 'X-Requested-With': 'summyvoc', ...opts.headers };
  let body: BodyInit | undefined = opts.raw ?? opts.form;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`/api${path}`, { method, headers, body, signal: opts.signal, credentials: 'same-origin' });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: string; details?: unknown } };
  if (!res.ok) {
    // 401 = session expirée -> retour à la connexion. Un mot de passe de confirmation erroné (BAD_PASSWORD) n'est PAS une session expirée.
    if (res.status === 401 && data.error?.code !== 'BAD_PASSWORD' && !path.startsWith('/auth/login')) onUnauthorized?.();
    throw new ApiError(res.status, data.error?.message ?? `Erreur ${res.status}`, data.error?.code, data.error?.details);
  }
  return data as T;
}

/** Upload with progress (fetch cannot report upload progress). */
export function uploadWithProgress<T>(path: string, form: FormData, onProgress: (pct: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}`);
    xhr.setRequestHeader('X-Requested-With', 'summyvoc');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data: { error?: { message?: string; code?: string } } = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* empty */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiError(xhr.status, data.error?.message ?? `Erreur ${xhr.status}`, data.error?.code));
    };
    xhr.onerror = () => reject(new ApiError(0, 'Connexion impossible', 'NETWORK'));
    xhr.send(form);
  });
}

export interface SseEvent { event: string; data: unknown }

/** POST + Server-Sent Events reader (EventSource only supports GET). */
export async function streamSse(path: string, body: unknown, onEvent: (e: SseEvent) => void, signal?: AbortSignal) {
  const res = await fetch(`/api${path}`, {
    method: 'POST', signal, credentials: 'same-origin',
    headers: { 'X-Requested-With': 'summyvoc', 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok || !res.body) {
    const d = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new ApiError(res.status, d.error?.message ?? `Erreur ${res.status}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const frames = buf.split('\n\n');
    buf = frames.pop() ?? '';
    for (const f of frames) {
      const event = /^event: (.+)$/m.exec(f)?.[1] ?? 'message';
      const data = /^data: (.+)$/m.exec(f)?.[1];
      if (data) onEvent({ event, data: JSON.parse(data) });
    }
  }
}
