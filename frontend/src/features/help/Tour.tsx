import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../services/api';
import type { Recording } from '../../services/types';
import { Button } from '../../components/ui';

export const TUTORIAL_EVENT = 'sv:tutorial';

interface Step {
  id: string;
  title: string;
  body: string[];
  /** data-tour attribute of the element to highlight (none = centered card). */
  target?: string;
  /** Page the step lives on; the tour goes there by itself if needed. */
  route?: string;
  /** "Cliquez ici" step: it advances by itself as soon as the user reaches this route. */
  advanceOnRoute?: string;
  /** Hint shown for interactive steps. */
  action?: string;
  needsRecording?: boolean;
}

const STEPS: Step[] = [
  { id: 'welcome', title: 'Bienvenue sur Summyvoc', body: ['Ce tutoriel vous guide sur les vraies pages, étape par étape. Vous pouvez cliquer vous-même sur les éléments surlignés, ou utiliser « Suivant » pour être emmené.', 'Vous pourrez le relancer à tout moment depuis « Aide et FAQ ».'] },
  { id: 'record', title: 'Enregistrer une conversation', target: 'nav-record', advanceOnRoute: '/record', route: '/', action: 'Cliquez sur « Nouvel enregistrement ».', body: ['Micro, son de l’ordinateur (Teams, Discord…), son d’un onglet, ou micro + ordinateur : tout commence ici.'] },
  { id: 'sources', title: 'Choisir la source audio', target: 'record-sources', route: '/record', body: ['Sélectionnez la source qui correspond à votre situation. Pour une réunion Teams avec casque, prenez « Micro + audio système ».', 'Chrome ou Edge sont nécessaires pour capter le son de l’ordinateur ou d’un onglet.'] },
  { id: 'test', title: 'Prévenir, tester, démarrer', target: 'record-consent', route: '/record', body: ['Cochez que les participants sont informés (obligatoire), puis utilisez « Tester l’audio » : la forme d’onde bouge si le son arrive bien.', 'Pendant l’enregistrement, l’audio est sauvegardé en continu ; vous pouvez mettre en pause.'] },
  { id: 'import', title: 'Ou importer un fichier', target: 'nav-import', advanceOnRoute: '/import', route: '/record', action: 'Cliquez sur « Importer un fichier ».', body: ['Un enregistrement existant (audio ou vidéo) peut être déposé à la place.'] },
  { id: 'drop', title: 'Glisser-déposer', target: 'import-drop', route: '/import', body: ['Déposez vos fichiers ici (MP3, WAV, M4A, MP4, MOV…). Seul le son est utilisé, et le traitement continue en arrière-plan.'] },
  { id: 'library', title: 'Suivre vos transcriptions', target: 'nav-recordings', advanceOnRoute: '/recordings', route: '/import', action: 'Cliquez sur « Mes transcriptions ».', body: ['Chaque enregistrement passe par : En attente → En traitement → Terminé.', 'Si le quota gratuit du service d’IA est atteint, le statut devient « Quota atteint » : la transcription reprend toute seule, sans perdre ce qui est déjà fait.'] },
  { id: 'open', title: 'Ouvrir un enregistrement', target: 'rec-first', advanceOnRoute: '/recordings/', route: '/recordings', needsRecording: true, action: 'Cliquez sur un enregistrement.', body: ['Chaque enregistrement a sa propre page avec tous les outils.'] },
  { id: 'tabs', title: 'Les onglets d’un enregistrement', target: 'rec-tabs', route: '/recordings/', needsRecording: true, body: ['Transcription (modifiable et recherchable), Compte rendu, Fiche de révision, Quiz, Flashcards, Chat IA avec citations, Versions et Exports (PDF, Word, Markdown, Notion…).', 'Régénérer un document ne perd jamais votre travail : les versions sont conservées.'] },
  { id: 'search', title: 'Tout retrouver en un geste', target: 'nav-search', route: undefined, body: ['Ctrl + K ouvre la recherche globale : titres, transcriptions, comptes rendus, fiches. Les accents et la casse sont ignorés, avec filtres par type, langue et date.'] },
  { id: 'quota', title: 'Vos limites du jour', target: 'quota', body: ['Le service d’IA gratuit a des quotas. Ces jauges montrent votre allocation du jour ; le détail des quotas partagés est sur l’accueil.'] },
  { id: 'help', title: 'Besoin d’aide ?', target: 'nav-help', body: ['« Aide et FAQ » contient les réponses, les documents légaux et le bouton pour relancer ce tutoriel.', 'Vous êtes prêt : bon enregistrement !'] },
];

/** Resolves once the element exists (pages render lazily); gives up after `ms` so the step falls back to a centered card. */
function useTargetRect(target: string | undefined, active: boolean) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!active || !target) return;
    let raf = 0;
    let last = '';
    let scrolled = false;
    const tick = () => {
      const el = document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
      const r = el && el.getClientRects().length ? el.getBoundingClientRect() : null;
      if (el && r && !scrolled) { scrolled = true; el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
      const key = r ? `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}` : '';
      if (key !== last) { last = key; setRect(r); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, active]);
  return target ? rect : null;
}

export function Tour({ open, onClose, setNavOpen }: { open: boolean; onClose: () => void; setNavOpen: (v: boolean) => void }) {
  return open ? <TourRun onClose={onClose} setNavOpen={setNavOpen} /> : null;
}

function TourRun({ onClose, setNavOpen }: { onClose: () => void; setNavOpen: (v: boolean) => void }) {
  const nav = useNavigate();
  const { pathname } = useLocation();
  const recs = useQuery({ queryKey: ['recordings', 'tour'], queryFn: () => api<{ items: Recording[] }>('/recordings?pageSize=1') });
  const first = recs.data?.items[0];
  const hasRecording = Boolean(first);
  const steps = useMemo(() => STEPS.filter((s) => !s.needsRecording || hasRecording || recs.isLoading), [hasRecording, recs.isLoading]);
  const [i, setI] = useState(0);
  const step = steps[Math.min(i, steps.length - 1)]!;
  const card = useRef<HTMLDivElement>(null);
  const rect = useTargetRect(step.target, true);
  const entryPath = useRef(pathname);
  useEffect(() => { entryPath.current = pathname; // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.id]);

  const onRoute = useCallback((r?: string) => !r || (r.endsWith('/') && r !== '/' ? pathname.startsWith(r) && pathname.length > r.length : pathname === r), [pathname]);

  // Bring the user to the page the step is about (the tour is a guide, not a slideshow).
  useEffect(() => {
    if (!step.route || onRoute(step.route)) return;
    if (step.route === '/recordings/') { if (first) nav(`/recordings/${first.id}`); return; }
    nav(step.route);
  }, [step, onRoute, nav, first]);

  // Interactive steps advance by themselves when the user does the action.
  useEffect(() => {
    if (!step.advanceOnRoute) return;
    const target = step.advanceOnRoute;
    const reached = target.endsWith('/') ? pathname.startsWith(target) && pathname.length > target.length : pathname === target;
    // Only a navigation made *during* the step counts (going back onto an already-visited page must not skip it).
    if (reached && pathname !== entryPath.current) setI((n) => Math.min(steps.length - 1, n + 1));
  }, [pathname, step, steps.length]);

  // On small screens the menu is a drawer: open it only for steps that point inside it.
  useEffect(() => { setNavOpen(Boolean(step.target?.startsWith('nav-') || step.target === 'quota') && window.innerWidth < 1024); }, [step, setNavOpen]);
  useEffect(() => () => setNavOpen(false), [setNavOpen]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  useEffect(() => { card.current?.focus(); }, [step.id]);

  const last = i >= steps.length - 1;
  const next = () => {
    if (last) return onClose();
    if (step.advanceOnRoute && !step.advanceOnRoute.endsWith('/')) nav(step.advanceOnRoute); // "Suivant" takes you there
    else if (step.advanceOnRoute && first) nav(`/recordings/${first.id}`);
    else setI(i + 1);
  };

  // Card placement: next to the highlighted element when there is room, otherwise centered.
  const W = 360;
  const pad = 8;
  let style: React.CSSProperties = { left: '50%', top: '50%', transform: 'translate(-50%, -50%)', width: W };
  if (rect) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const below = rect.bottom + 16 + 240 < vh;
    const right = rect.right + 16 + W < vw;
    const left = Math.max(12, Math.min(vw - W - 12, rect.left));
    style = right && rect.width < vw / 2 ? { left: rect.right + 16, top: Math.max(12, Math.min(vh - 260, rect.top)), width: W } : below ? { left, top: rect.bottom + 16, width: W } : { left, top: Math.max(12, rect.top - 16 - 230), width: W };
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-50" aria-live="polite">
      {rect ? (
        <div className="pointer-events-none fixed rounded-lg ring-2 ring-accent transition-all duration-200" style={{ left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2, boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)' }} />
      ) : <div className="pointer-events-none fixed inset-0 bg-black/55" />}
      <div ref={card} tabIndex={-1} role="dialog" aria-modal="false" aria-label="Tutoriel" style={style} className="pointer-events-auto fixed max-w-[calc(100vw-24px)] rounded-2xl border border-line bg-surface p-5 shadow-lg outline-none">
        <p className="text-xs text-muted">Étape {Math.min(i + 1, steps.length)} sur {steps.length}</p>
        <h2 className="mt-1 text-base font-semibold tracking-tight">{step.title}</h2>
        <div className="mt-2 space-y-2 text-sm leading-relaxed text-muted">{step.body.map((b) => <p key={b}>{b}</p>)}</div>
        {step.action && <p className="mt-3 rounded-lg bg-accent-soft px-3 py-2 text-sm font-medium text-accent">{step.action}</p>}
        <div className="mt-4 flex gap-1" aria-hidden>{steps.map((_, k) => <span key={k} className={`h-1 flex-1 rounded-full ${k <= i ? 'bg-accent' : 'bg-sunken'}`} />)}</div>
        <div className="mt-4 flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>Passer le tutoriel</Button>
          <span className="flex-1" />
          {i > 0 && <Button size="sm" onClick={() => setI(i - 1)}>Précédent</Button>}
          <Button size="sm" variant="primary" onClick={next}>{last ? 'Terminer' : 'Suivant'}</Button>
        </div>
      </div>
    </div>
  );
}
