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
  { id: 'library', title: 'Suivre vos transcriptions', target: 'nav-recordings', advanceOnRoute: '/recordings', route: '/import', action: 'Cliquez sur « Mes transcriptions ».', body: ['Chaque enregistrement passe par : En attente → En traitement → Terminé.', 'Si un quota du service d’IA est atteint, le traitement reprend automatiquement à l’heure prévue, en conservant les morceaux déjà transcrits.'] },
  { id: 'merge', title: 'Fusionner plusieurs transcriptions', target: 'recordings-merge', route: '/recordings', body: ['Cochez au moins deux transcriptions audio terminées, même sur plusieurs pages, puis cliquez sur « Fusionner ».', 'Dans la fenêtre, glissez les poignées à six points pour choisir l’ordre. Les horodatages sont recalculés sans nouvel appel IA. Les originales sont conservées par défaut ; leur suppression nécessite une confirmation.'] },
  { id: 'open', title: 'Ouvrir un enregistrement', target: 'rec-first', advanceOnRoute: '/recordings/', route: '/recordings', needsRecording: true, action: 'Cliquez sur un enregistrement.', body: ['Chaque enregistrement a sa propre page avec tous les outils.'] },
  { id: 'tabs', title: 'Les onglets d’un enregistrement', target: 'rec-tabs', route: '/recordings/', needsRecording: true, body: ['Transcription (modifiable et recherchable), Compte rendu, Fiche de révision, Quiz, Flashcards, Sumi avec citations, Versions et Exports (PDF, Word, Markdown, Notion…).', 'Régénérer un document ne perd jamais votre travail : les versions sont conservées.'] },
  { id: 'preferences', title: 'Vos préférences de génération', target: 'generation-preferences', route: '/settings', body: ['Choisissez vos valeurs par défaut : type de compte rendu, longueur, ton, langue, niveau de détail des fiches et instructions personnalisées.', 'Cliquez sur « Enregistrer les préférences » pour les retrouver sur vos appareils. Chaque génération peut utiliser d’autres options, sans changer vos préférences ni les documents existants.'] },
  { id: 'folders', title: 'Organiser vos cours et réunions', target: 'nav-folders', route: '/folders', body: ['Créez des dossiers et des sous-dossiers pour regrouper vos enregistrements. Chaque niveau est décalé vers la droite pour montrer sa place dans l’arborescence.'] },
  { id: 'chat-sources', title: 'Discuter avec plusieurs sources', target: 'chat-sources', route: '/chat', body: ['Dans Sumi, cliquez sur « Choisir les sources » : sélectionnez des transcriptions ou des dossiers, puis validez. Le panneau se referme pour laisser la conversation et la saisie visibles.', 'Vos questions et les réponses de Sumi ont des couleurs distinctes. Les réponses citent les sources sélectionnées ; les anciennes conversations sont accessibles dans l’historique.'] },
  { id: 'jobs', title: 'Comprendre un traitement en attente', target: 'nav-jobs', route: '/jobs', body: ['La page « Traitements » donne l’étape, la progression, les erreurs et l’heure de reprise après une pause quota.', 'La préparation d’un long audio peut prendre plusieurs minutes. Après un redémarrage, le serveur peut devoir la refaire sans perdre les morceaux déjà transcrits.'] },
  { id: 'storage', title: 'Gérer votre stockage', target: 'nav-storage', route: '/storage', body: ['Le stockage des textes (transcriptions, documents, quiz…) et celui des fichiers audio ont des limites distinctes.', 'Consultez les tailles et la date d’expiration des audios. Supprimer une copie audio depuis le stockage ne supprime pas sa transcription ; supprimer un enregistrement efface aussi ses contenus associés.'] },
  { id: 'search', title: 'Tout retrouver en un geste', target: 'nav-search', route: undefined, body: ['Ctrl + K ouvre la recherche globale : titres, transcriptions, comptes rendus, fiches. Les accents et la casse sont ignorés, avec filtres par type, langue et date.'] },
  { id: 'quota', title: 'Lire les quotas et les mesures par clé', target: 'ai-quotas', route: '/', body: ['Les durées audio s’affichent en heures et minutes. La capacité utilisable tient compte de la marge de sécurité : le « reste » total peut inclure cette réserve.', 'Ouvrez le détail par clé pour séparer les estimations locales des dernières mesures renvoyées par Groq. Le solde audio reste une estimation quand le fournisseur ne le communique pas.'] },
  { id: 'report', title: 'Signaler un problème ou proposer une idée', target: 'nav-report', route: '/report', body: ['Choisissez le type de demande et décrivez ce qui se passe, l’étape concernée et le résultat attendu.', 'Envoyez votre message depuis cette page. Ne copiez jamais de mot de passe ni de clé API dans le signalement. Le tutoriel n’envoie rien automatiquement.'] },
  { id: 'help', title: 'Besoin d’aide ?', target: 'nav-help', route: '/help', body: ['« Aide et FAQ » contient les réponses, les documents légaux et le bouton pour relancer ce tutoriel.', 'Vous êtes prêt : bon enregistrement !'] },
];

/** Follows the target as lazy pages render and scroll; missing targets use a centered card. */
function useTargetRect(target: string | undefined, active: boolean, placeAbove = false) {
  const [rect, setRect] = useState<{ target: string; rect: DOMRect | null } | null>(null);
  useEffect(() => {
    if (!active || !target) return;
    let raf = 0;
    let last: string | undefined;
    let scrolled = false;
    const tick = () => {
      const el = document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
      const r = el && el.getClientRects().length ? el.getBoundingClientRect() : null;
      if (el && r && !scrolled) { scrolled = true; el.scrollIntoView({ block: placeAbove ? 'end' : 'nearest', behavior: placeAbove ? 'instant' : 'smooth' }); }
      // Lazy content can change height after the initial scroll (e.g. the audio device list).
      if (el && r && placeAbove && r.bottom > (window.visualViewport?.height ?? window.innerHeight)) el.scrollIntoView({ block: 'end', behavior: 'instant' });
      const key = r ? `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}` : '';
      if (key !== last) { last = key; setRect({ target, rect: r }); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, active, placeAbove]);
  return target && rect?.target === target ? rect.rect : null;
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
  const [view, setView] = useState({ width: window.innerWidth, height: window.innerHeight, cardHeight: 320 });
  useEffect(() => {
    const measure = () => setView((v) => {
      const width = window.innerWidth;
      const height = window.visualViewport?.height ?? window.innerHeight;
      const cardHeight = card.current?.getBoundingClientRect().height ?? v.cardHeight;
      return width === v.width && height === v.height && cardHeight === v.cardHeight ? v : { width, height, cardHeight };
    });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (card.current) observer?.observe(card.current);
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    measure();
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); window.visualViewport?.removeEventListener('resize', measure); };
  }, []);
  const raisedMobile = view.width < 1024 && ['test', 'storage', 'report', 'help'].includes(step.id);
  const rect = useTargetRect(step.target, true, raisedMobile);
  const entryPath = useRef(pathname);
  useEffect(() => { entryPath.current = pathname; // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.id]);

  const onRoute = useCallback((r?: string) => !r || (r.endsWith('/') && r !== '/' ? pathname.startsWith(r) && pathname.length > r.length : pathname === r), [pathname]);

  // Bring the user to the page the step is about (the tour is a guide, not a slideshow).
  useEffect(() => {
    if (!step.route || onRoute(step.route) || (step.advanceOnRoute && onRoute(step.advanceOnRoute))) return;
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
  const W = Math.min(360, view.width - 24);
  const pad = 8;
  let style: React.CSSProperties = { left: (view.width - W) / 2, top: Math.max(12, (view.height - view.cardHeight) / 2), width: W, maxHeight: view.height - 24 };
  if (raisedMobile) {
    // Leave the highlighted field/link below the card; long explanations scroll inside it.
    style = { left: (view.width - W) / 2, top: 12, width: W, maxHeight: Math.min(view.height - 24, Math.max(140, rect ? rect.top - 24 : view.height * .6)) };
  } else if (view.width < 640) {
    style = { left: 12, bottom: 12, width: view.width - 24, maxHeight: view.height - 24 };
  } else if (rect) {
    const vw = view.width;
    const vh = view.height;
    const below = rect.bottom + 16 + view.cardHeight < vh - 12;
    const right = rect.right + 16 + W < vw;
    const left = Math.max(12, Math.min(vw - W - 12, rect.left));
    const top = right && rect.width < vw / 2 ? rect.top : below ? rect.bottom + 16 : rect.top - 16 - view.cardHeight;
    style = { left: right && rect.width < vw / 2 ? rect.right + 16 : left, top: Math.max(12, Math.min(vh - view.cardHeight - 12, top)), width: W, maxHeight: vh - 24 };
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-50" aria-live="polite">
      {rect ? (
        <div className="pointer-events-none fixed rounded-lg ring-2 ring-accent transition-all duration-200" style={{ left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2, boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)' }} />
      ) : <div className="pointer-events-none fixed inset-0 bg-black/55" />}
      <div ref={card} tabIndex={-1} role="dialog" aria-modal="false" aria-label="Tutoriel" style={style} className="pointer-events-auto fixed flex max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl border border-line bg-surface p-4 shadow-lg outline-none sm:p-5">
        <p className="text-xs text-muted">Étape {Math.min(i + 1, steps.length)} sur {steps.length}</p>
        <h2 className="mt-1 text-base font-semibold tracking-tight">{step.title}</h2>
        <div className="mt-2 min-h-0 space-y-2 overflow-y-auto overscroll-contain text-sm leading-relaxed text-muted">{step.body.map((b) => <p key={b}>{b}</p>)}</div>
        {step.action && <p className="mt-3 rounded-lg bg-accent-soft px-3 py-2 text-sm font-medium text-accent">{step.action}</p>}
        <div className="mt-4 flex shrink-0 gap-1" aria-hidden>{steps.map((_, k) => <span key={k} className={`h-1 min-w-0 flex-1 rounded-full ${k <= i ? 'bg-accent' : 'bg-sunken'}`} />)}</div>
        <div className="mt-4 flex shrink-0 flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" size="sm" className="order-2 w-full sm:order-none sm:mr-auto sm:w-auto" onClick={onClose}>Passer le tutoriel</Button>
          {i > 0 && <Button size="sm" onClick={() => setI(i - 1)}>Précédent</Button>}
          <Button size="sm" variant="primary" onClick={next}>{last ? 'Terminer' : 'Suivant'}</Button>
        </div>
      </div>
    </div>
  );
}
