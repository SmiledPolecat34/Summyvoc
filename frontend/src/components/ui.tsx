import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ComponentProps, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { Eye, EyeOff, Loader2, X } from 'lucide-react';
import { fmtHour, fmtIn } from '../hooks/core';

const cx = (...a: (string | false | undefined)[]) => a.filter(Boolean).join(' ');

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; loading?: boolean; size?: 'sm' | 'md' };
export function Button({ variant = 'secondary', loading, size = 'md', className, children, disabled, ...p }: BtnProps) {
  const v = {
    primary: 'bg-accent text-accent-ink hover:opacity-90',
    secondary: 'border border-line bg-surface hover:bg-sunken',
    ghost: 'hover:bg-sunken text-muted hover:text-ink',
    danger: 'border border-danger/40 text-danger hover:bg-danger/10',
  }[variant];
  return (
    <button
      {...p}
      disabled={disabled || loading}
      className={cx('inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50', size === 'sm' ? 'min-h-8 px-2.5 text-[13px]' : 'min-h-9 px-3.5 text-sm', v, className)}
    >
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

const field = 'min-w-0 w-full rounded-lg border border-line bg-surface px-3 text-sm placeholder:text-muted/70 focus-visible:border-accent';
export const Input = ({ className, ...p }: ComponentProps<'input'>) => <input {...p} className={cx(field, 'h-9', className)} />;
/** Champ mot de passe avec bouton « afficher / masquer » (œil). À utiliser pour tout champ masqué. */
export function PasswordInput({ className, ...p }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <Input {...p} type={shown ? 'text' : 'password'} className={cx('pr-10', className)} />
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        aria-label={shown ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
        aria-pressed={shown}
        title={shown ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
        className="absolute inset-y-0 right-0 grid w-9 place-items-center rounded-r-lg text-muted hover:text-ink"
      >
        {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
      </button>
    </div>
  );
}
export const Textarea = ({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={cx(field, 'py-2', className)} />;
export const Select = ({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(field, 'h-9 pr-8', className)} />;

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      {/* L'aide reste HORS du label : sinon elle ferait partie du nom accessible du champ (lu en entier par un lecteur d'écran). */}
      <label className="block space-y-1.5">
        <span className="text-[13px] font-medium">{label}</span>
        {children}
      </label>
      {hint && <span className="block text-xs text-muted">{hint}</span>}
    </div>
  );
}

export const Skeleton = ({ className }: { className?: string }) => <div className={cx('skeleton h-4', className)} aria-hidden />;

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'accent' }) {
  const t = { neutral: 'bg-sunken text-muted', ok: 'bg-ok/10 text-ok', warn: 'bg-warn/10 text-warn', danger: 'bg-danger/10 text-danger', accent: 'bg-accent-soft text-accent' }[tone];
  return <span className={cx('inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium', t)}>{children}</span>;
}

export function Progress({ value, label }: { value: number; label?: string }) {
  return (
    <div role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100} aria-label={label} className="h-1.5 w-full overflow-hidden rounded-full bg-sunken">
      <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${Math.min(100, Math.max(2, value))}%` }} />
    </div>
  );
}

/** Progress of a server job; explains clearly when it is paused until an AI quota window reopens. */
export function JobProgress({ job, label }: { job: { running: boolean; progress: number; paused: boolean; resumeAt?: string }; label: string }) {
  if (!job.running) return null;
  return job.paused ? (
    <p role="status" className="rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm text-warn">Quota du service d’IA atteint : {label.toLowerCase()} en pause, reprise automatique {fmtIn(job.resumeAt)}{job.resumeAt ? ` (vers ${fmtHour(job.resumeAt)})` : ''}. Gardez l’application ouverte ; la progression déjà faite est conservée.</p>
  ) : <Progress value={job.progress || 15} label={label} />;
}

export function ProgressMini({ value }: { value: number }) {
  return <div className="h-1 overflow-hidden rounded-full bg-sunken" aria-hidden><div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${Math.min(100, Math.max(3, value))}%` }} /></div>;
}

export function EmptyState({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-line px-6 py-14 text-center">
      <div className="mb-3 text-muted [&>svg]:size-7">{icon}</div>
      <p className="font-medium">{title}</p>
      {children && <p className="mt-1 max-w-sm text-sm text-muted">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 max-w-full">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
      </div>
      {actions && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

// Wrap tabs on small screens rather than requiring horizontal scrolling.
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; icon?: ReactNode }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div role="tablist" className="flex w-full min-w-0 max-w-full flex-wrap gap-0.5 border-b border-line pb-px">
      {tabs.map((t) => (
        <button
          key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
          className={cx('relative flex h-10 shrink-0 items-center gap-1.5 px-3 text-sm font-medium transition-colors', value === t.id ? 'text-ink' : 'text-muted hover:text-ink')}
        >
          {t.icon}
          {t.label}
          {value === t.id && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-accent" />}
        </button>
      ))}
    </div>
  );
}

export function Dialog({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // onClose est souvent une fonction inline (nouvelle à chaque rendu) : on la garde dans une ref
  // pour que l'effet ne se relance pas à chaque frappe (sinon le focus est volé au champ en cours).
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }); // mis à jour après chaque rendu (pas pendant) : toujours la dernière fonction
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCloseRef.current();
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); prev?.focus(); };
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/40 p-2 pt-[max(0.5rem,env(safe-area-inset-top))] sm:p-4 sm:pt-[8dvh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={cx('flex max-h-[calc(100dvh-1rem)] w-full min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-lg sm:max-h-[84dvh]', wide ? 'max-w-2xl' : 'max-w-md')}>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
          <h2 className="font-semibold">{title}</h2>
          <button onClick={onClose} aria-label="Fermer" className="shrink-0 rounded-md p-1 text-muted hover:bg-sunken"><X className="size-4" /></button>
        </div>
        <div className="min-h-0 min-w-0 overflow-y-auto overscroll-contain p-4 sm:p-5">{children}</div>
      </div>
    </div>
  );
}

export const StatusBadge = ({ status, awaitingFile = false }: { status: string; awaitingFile?: boolean }) => {
  const map: Record<string, ['neutral' | 'ok' | 'warn' | 'danger' | 'accent', string]> = {
    COMPLETED: ['ok', 'Terminé'], PROCESSING: ['accent', 'En traitement'], UPLOADED: ['accent', 'En attente'], RECORDING: ['warn', 'Enregistrement'],
    FAILED: ['danger', 'Échec définitif'], DRAFT: ['neutral', 'Brouillon'], QUEUED: ['accent', 'En attente'], RUNNING: ['accent', 'En traitement'],
    QUOTA_WAIT: ['warn', 'Quota atteint'], WAITING_QUOTA: ['warn', 'Quota atteint'],
  };
  // Fichier audio temporaire perdu : l'enregistrement n'est pas définitivement en échec, il attend qu'on renvoie le fichier.
  const [tone, label] = status === 'FAILED' && awaitingFile ? (['warn', 'En attente du fichier'] as const) : map[status] ?? ['neutral', status];
  return <Badge tone={tone}>{label}</Badge>;
};
