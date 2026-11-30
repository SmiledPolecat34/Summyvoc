import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Activity, BookOpen, CircleHelp, FileText, Flag, FolderClosed, GraduationCap, HardDrive, Home, LogOut, Menu, MessageSquare, Mic, Monitor, Moon, Plug, Search, Settings, ShieldCheck, Star, Sun, Upload, X } from 'lucide-react';
import { useAuth, useHotkey, useTheme } from '../hooks/core';
import { CommandPalette } from '../features/search/CommandPalette';
import { Tour, TUTORIAL_EVENT } from '../features/help/Tour';
import { hasConsented } from '../features/legal/consent';
import { useQuery } from '@tanstack/react-query';
import { api } from '../services/api';
import { CopyText } from '../components/CopyText';
import { BrandLogo } from '../components/BrandLogo';
import { fmtBytes, type StorageSummary } from '../features/storage/storage';

const cx = (...a: (string | false)[]) => a.filter(Boolean).join(' ');

const NAV = [
  { to: '/', label: 'Accueil', icon: Home, end: true },
  { to: '/record', label: 'Nouvel enregistrement', icon: Mic },
  { to: '/import', label: 'Importer un fichier', icon: Upload },
  { group: 'Bibliothèque' },
  { to: '/recordings', label: 'Mes transcriptions', icon: FileText },
  { to: '/summaries', label: 'Comptes rendus', icon: BookOpen },
  { to: '/study-sheets', label: 'Fiches de révision', icon: GraduationCap },
  { to: '/study', label: 'Quiz et flashcards', icon: Monitor },
  { to: '/chat', label: 'Sumi', icon: MessageSquare },
  { to: '/jobs', label: 'Traitements', icon: Activity },
  { group: 'Organisation' },
  { to: '/favorites', label: 'Favoris', icon: Star },
  { to: '/folders', label: 'Dossiers', icon: FolderClosed },
  { to: '/storage', label: 'Stockage', icon: HardDrive },
  { to: '/integrations', label: 'Intégrations', icon: Plug },
  { to: '/help', label: 'Aide et FAQ', icon: CircleHelp },
  { to: '/report', label: 'Signaler un problème', icon: Flag },
  { to: '/settings', label: 'Paramètres', icon: Settings },
] as const;

export function AppLayout({ children }: { children: ReactNode }) {
  const { me, logout, refresh } = useAuth();
  const { theme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const nav = useNavigate();
  const loc = useLocation();
  const fullChat = loc.pathname === '/chat' || loc.pathname.startsWith('/chat/')
    || (loc.pathname.startsWith('/recordings/') && new URLSearchParams(loc.search).get('tab') === 'chat');
  const openSearch = () => { setOpen(false); setPalette(true); };
  useHotkey('ctrl+k', openSearch);
  const quota = me?.quota;
  const storage = useQuery({ queryKey: ['storage-summary'], queryFn: () => api<StorageSummary>('/storage/summary'), staleTime: 60_000, enabled: Boolean(me) });
  const prefs = me?.user.preferences as { tutorialDone?: boolean } | undefined;
  // First visit (after consent): show the tutorial once. It can be reopened from Help at any time.
  const [tutorial, setTutorial] = useState(() => Boolean(me) && hasConsented(me?.user.preferences) && !me?.user.mustChangePassword && !prefs?.tutorialDone);
  useEffect(() => {
    const open = () => setTutorial(true);
    window.addEventListener(TUTORIAL_EVENT, open);
    return () => window.removeEventListener(TUTORIAL_EVENT, open);
  }, []);
  const closeTutorial = useCallback(() => {
    setTutorial(false);
    if (!prefs?.tutorialDone) void api('/auth/preferences', { method: 'PATCH', body: { tutorialDone: true } }).then(() => refresh()).catch(() => undefined);
  }, [prefs?.tutorialDone, refresh]);

  const link = (to: string, label: string, Icon: typeof Home, end?: boolean) => (
    <NavLink
      key={to} to={to} end={end} onClick={() => setOpen(false)} data-tour={`nav-${to.replace('/', '') || 'home'}`}
      className={({ isActive }) => cx('flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors', isActive ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-sunken hover:text-ink')}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="truncate">{label}</span>
    </NavLink>
  );

  return (
    <div className="flex h-full overflow-hidden">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">Aller au contenu</a>
      {open && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={() => setOpen(false)} />}
      <aside className={cx('fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-line bg-surface transition-transform lg:static lg:translate-x-0', open ? 'visible translate-x-0' : 'invisible -translate-x-full lg:visible')}>
        <div className="flex h-14 items-center justify-between px-4">
          <button onClick={() => nav('/')} className="flex items-center gap-2 font-semibold tracking-tight">
            <BrandLogo markClassName="size-8" />
          </button>
          <button className="rounded-md p-1 text-muted lg:hidden" onClick={() => setOpen(false)} aria-label="Fermer le menu"><X className="size-5" /></button>
        </div>
        <button data-tour="nav-search" onClick={openSearch} className="mx-3 mb-2 flex h-9 items-center gap-2 rounded-lg border border-line px-2.5 text-sm text-muted hover:bg-sunken">
          <Search className="size-4" aria-hidden /> Rechercher
          <kbd className="ml-auto rounded border border-line px-1.5 text-[11px]">Ctrl K</kbd>
        </button>
        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 pb-3" aria-label="Navigation principale">
          {NAV.map((n, i) => 'group' in n
            ? <p key={i} className="px-2.5 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-muted/80">{n.group}</p>
            : link(n.to, n.label, n.icon, 'end' in n ? n.end : undefined))}
          {me?.user.role === 'ADMIN' && (<><p className="px-2.5 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-muted/80">Admin</p>{link('/admin', 'Administration', ShieldCheck)}</>)}
        </nav>
        {quota && (
          <div data-tour="quota" className="border-t border-line px-4 py-3 text-xs text-muted">
            <div className="mb-1 flex justify-between"><span>Transcription du jour</span><span>{Math.round(quota.used.audioMinutes)} / {quota.limits.dailyAudioMinutes} min</span></div>
            <div className="h-1 rounded-full bg-sunken"><div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, (quota.used.audioMinutes / Math.max(1, quota.limits.dailyAudioMinutes)) * 100)}%` }} /></div>
            <div className="mb-1 mt-2 flex justify-between"><span>Requêtes IA</span><span>{quota.used.llmRequests} / {quota.limits.dailyLlmRequests}</span></div>
            <div className="h-1 rounded-full bg-sunken"><div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, (quota.used.llmRequests / Math.max(1, quota.limits.dailyLlmRequests)) * 100)}%` }} /></div>
            {storage.data && (<>
              <div className="mb-1 mt-2 flex justify-between"><span>Stockage</span><span>{fmtBytes(storage.data.usedBytes)} / {fmtBytes(storage.data.quotaBytes)}</span></div>
              <div className="h-1 rounded-full bg-sunken"><div className={`h-full rounded-full ${storage.data.usedBytes / Math.max(1, storage.data.quotaBytes) >= 0.9 ? 'bg-danger' : 'bg-accent'}`} style={{ width: `${Math.min(100, (storage.data.usedBytes / Math.max(1, storage.data.quotaBytes)) * 100)}%` }} /></div>
            </>)}
          </div>
        )}
        <div className="flex items-center gap-2 border-t border-line p-3">
          <div className="grid size-8 place-items-center rounded-full bg-sunken text-xs font-semibold">{me?.user.name.slice(0, 2).toUpperCase()}</div>
          <div className="min-w-0 flex-1 text-xs"><p className="truncate font-medium">{me?.user.name}</p><p className="truncate text-muted">{me?.user.email && <CopyText text={me.user.email} className="max-w-full truncate" />}</p></div>
          <button aria-label={theme === 'dark' ? 'Passer en mode clair' : 'Passer en mode sombre'} onClick={() => setTheme(document.documentElement.classList.contains('dark') ? 'light' : 'dark')} className="rounded-md p-1.5 text-muted hover:bg-sunken">
            {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>
          <button aria-label="Se déconnecter" onClick={() => void logout()} className="rounded-md p-1.5 text-muted hover:bg-sunken"><LogOut className="size-4" /></button>
        </div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4 lg:hidden">
          <button onClick={() => setOpen(true)} aria-label="Ouvrir le menu" className="rounded-md p-1.5 hover:bg-sunken"><Menu className="size-5" /></button>
          <BrandLogo markClassName="size-7" />
          <button onClick={openSearch} aria-label="Rechercher" className="ml-auto rounded-md p-1.5 hover:bg-sunken"><Search className="size-5" /></button>
        </header>
        {/* relative : les éléments en position absolue (cases « sr-only » des quiz, etc.) restent contenus et rognés par cette zone au lieu d'agrandir la page et d'ajouter une 2e barre de défilement */}
        <main id="main" key={loc.pathname} className={`relative min-h-0 min-w-0 flex-1 ${fullChat ? 'overflow-hidden' : 'overflow-y-auto overflow-x-hidden'}`}>
          <div className={fullChat ? 'h-full min-h-0 min-w-0 p-2 sm:p-4' : 'mx-auto min-w-0 w-full max-w-5xl px-4 py-6 sm:px-8 sm:py-8'}>{children}</div>
        </main>
      </div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
      <Tour open={tutorial} onClose={closeTutorial} setNavOpen={setOpen} />
    </div>
  );
}
