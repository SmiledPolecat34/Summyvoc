import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, setUnauthorizedHandler } from '../services/api';
import type { Job, Me } from '../services/types';

/* ---------------- auth ---------------- */
interface AuthCtx { me: Me | null; loading: boolean; refresh: () => Promise<void>; logout: () => Promise<void> }
const Auth = createContext<AuthCtx>({ me: null, loading: true, refresh: async () => undefined, logout: async () => undefined });
export const useAuth = () => useContext(Auth);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['me'],
    queryFn: () => api<Me>('/auth/me'),
    retry: false,
    staleTime: 60_000,
  });
  // The setter returns the assigned callback; do not return it as an effect cleanup (StrictMode would log out on mount).
  useEffect(() => { setUnauthorizedHandler(() => qc.setQueryData(['me'], null)); }, [qc]);
  const value = useMemo<AuthCtx>(
    () => ({
      me: q.data ?? null,
      loading: q.isLoading,
      refresh: async () => void (await qc.invalidateQueries({ queryKey: ['me'] })),
      logout: async () => {
        await api('/auth/logout', { method: 'POST' });
        await qc.cancelQueries();
        // Keep the observed auth query alive so its subscribers see the logged-out state.
        qc.setQueryData(['me'], null);
        qc.removeQueries({ predicate: (query) => query.queryKey[0] !== 'me' });
      },
    }),
    [q.data, q.isLoading, qc],
  );
  return <Auth.Provider value={value}>{children}</Auth.Provider>;
}

/* ---------------- theme ---------------- */
type Theme = 'light' | 'dark' | 'system';
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    try { return (localStorage.getItem('sv-theme') as Theme) || 'system'; } catch { return 'system'; }
  });
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => document.documentElement.classList.toggle('dark', theme === 'dark' || (theme === 'system' && mq.matches));
    apply();
    mq.addEventListener('change', apply);
    try { localStorage.setItem('sv-theme', theme); } catch { /* storage unavailable */ }
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
  return { theme, setTheme };
}

/* ---------------- toasts ---------------- */
interface Toast { id: number; text: string; kind: 'ok' | 'error' | 'info' }
const ToastCtx = createContext<(text: string, kind?: Toast['kind']) => void>(() => undefined);
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setItems((l) => [...l.slice(-3), { id, text, kind }]);
    setTimeout(() => setItems((l) => l.filter((t) => t.id !== id)), 5000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
        {items.map((t) => (
          <div key={t.id} role="status" className={`pointer-events-auto rounded-lg border bg-surface px-3.5 py-2.5 text-sm shadow-sm ${t.kind === 'error' ? 'border-danger/50 text-danger' : t.kind === 'ok' ? 'border-ok/40' : 'border-line'}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** Message d'erreur lisible : ajoute la raison précise d'une validation (ex. « Doit contenir majuscule… ») quand le serveur la donne. */
export const errMsg = (e: unknown) => {
  if (e instanceof ApiError) {
    const d = Array.isArray(e.details) ? (e.details as { message?: unknown }[]) : [];
    const reason = d.map((x) => (typeof x?.message === 'string' ? x.message : '')).find((m) => m && !/^(Invalid|Too |Required|Expected|String must|Number must)/i.test(m));
    return reason ? `${e.message} : ${reason}` : e.message;
  }
  return e instanceof Error ? e.message : 'Erreur inattendue';
};

/* ---------------- job polling ---------------- */
export function useJob(jobId: string | null | undefined, onDone?: (job: Job) => void) {
  const q = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => api<{ job: Job }>(`/jobs/${jobId}`).then((r) => r.job),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const s = query.state.data?.status;
      return s === 'COMPLETED' || s === 'FAILED' || s === 'CANCELED' ? false : 1500;
    },
  });
  const status = q.data?.status;
  useEffect(() => {
    if (q.data && (status === 'COMPLETED' || status === 'FAILED')) onDone?.(q.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
  return q.data;
}

/* ---------------- shortcuts ---------------- */
export function useHotkey(combo: string, fn: (e: KeyboardEvent) => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const want = combo.toLowerCase().split('+');
      const key = want[want.length - 1];
      if (e.key.toLowerCase() === key && (!want.includes('ctrl') || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        fn(e);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [combo, fn]);
}

export const fmtDuration = (s: number) => {
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  return h ? `${h} h ${String(m % 60).padStart(2, '0')}` : `${m} min ${String(Math.round(s % 60)).padStart(2, '0')} s`;
};
export const fmtClock = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(t % 60).padStart(2, '0')}`;
};
/** Repère dans la source : « p. 12 » pour un document (le « temps » d'un segment est sa page), sinon l'horloge. */
export const fmtPos = (s: number, isDoc?: boolean) => (isDoc ? `p. ${Math.max(1, Math.round(s))}` : fmtClock(s));
/** Durée d'un enregistrement, ou nombre de pages d'un document. */
export const fmtLength = (r: { source: string; durationSec: number; metadata?: { pages?: number } }) => (r.source === 'DOCUMENT' ? `${r.metadata?.pages ?? '?'} page${(r.metadata?.pages ?? 2) > 1 ? 's' : ''}` : fmtDuration(r.durationSec));
/** "dans 4 min", "dans 1 h 05", "imminent" */
export const fmtIn = (iso: string | null | undefined) => {
  if (!iso) return 'durée indéterminée';
  const s = (new Date(iso).getTime() - Date.now()) / 1000;
  if (s < 20) return 'imminente';
  const m = Math.round(s / 60);
  if (m < 1) return `dans ${Math.round(s)} s`;
  if (m < 60) return `dans ${m} min`;
  return `dans ${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
};
export const fmtHour = (iso: string) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
export const fmtDate = (d: string) => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
