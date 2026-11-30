import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button, Dialog, Input } from './ui';

export interface ConfirmOptions {
  title: string;
  message: ReactNode;
  /** Éléments concernés (affichés en liste, tronquée) : ce qui va réellement être touché. */
  items?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  /** « danger » (défaut) : action destructrice, bouton rouge. */
  tone?: 'danger' | 'neutral';
  /** Pour les actions les plus lourdes : l'utilisateur doit recopier ce mot pour valider. */
  requireText?: string;
}

type Ask = (o: ConfirmOptions) => Promise<boolean>;
const ConfirmCtx = createContext<Ask>(() => Promise.resolve(false));

/** Remplace window.confirm : une vraie boîte de dialogue, avec un message précis sur ce qui va se passer. */
export const useConfirm = () => useContext(ConfirmCtx);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const [typed, setTyped] = useState('');
  const resolver = useRef<((v: boolean) => void) | null>(null);

  const ask = useCallback<Ask>((o) => new Promise<boolean>((resolve) => {
    resolver.current?.(false); // une confirmation déjà ouverte est annulée
    resolver.current = resolve;
    setTyped('');
    setOpts(o);
  }), []);
  const close = (v: boolean) => { resolver.current?.(v); resolver.current = null; setOpts(null); };

  const danger = (opts?.tone ?? 'danger') === 'danger';
  const blocked = Boolean(opts?.requireText) && typed.trim().toUpperCase() !== opts!.requireText!.toUpperCase();
  const shown = opts?.items?.slice(0, 6) ?? [];
  const more = (opts?.items?.length ?? 0) - shown.length;
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      <Dialog open={opts !== null} onClose={() => close(false)} title={opts?.title ?? ''}>
        {opts && (
          <form onSubmit={(e) => { e.preventDefault(); if (!blocked) close(true); }}>
            <div className="flex gap-3">
              {danger && <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-danger/10 text-danger" aria-hidden><AlertTriangle className="size-4" /></span>}
              <div className="min-w-0 space-y-2 text-sm">
                <div>{opts.message}</div>
                {shown.length > 0 && (
                  <ul className="list-disc space-y-0.5 pl-5 text-muted">
                    {shown.map((t, i) => <li key={i} className="truncate">{t}</li>)}
                    {more > 0 && <li>… et {more} autre{more > 1 ? 's' : ''}</li>}
                  </ul>
                )}
                {opts.requireText && (
                  <label className="block pt-1 text-xs text-muted">Pour confirmer, tapez <b className="text-ink">{opts.requireText}</b>
                    <Input className="mt-1" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus autoComplete="off" aria-label={`Tapez ${opts.requireText} pour confirmer`} />
                  </label>
                )}
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button type="button" onClick={() => close(false)}>{opts.cancelLabel ?? 'Annuler'}</Button>
              <Button type="submit" variant={danger ? 'danger' : 'primary'} disabled={blocked} className={danger ? 'bg-danger !text-white hover:!bg-danger/90' : ''}>{opts.confirmLabel ?? (danger ? 'Supprimer' : 'Confirmer')}</Button>
            </div>
          </form>
        )}
      </Dialog>
    </ConfirmCtx.Provider>
  );
}
