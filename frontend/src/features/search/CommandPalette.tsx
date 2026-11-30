import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { BookOpen, FileText, FolderClosed, GraduationCap, Search, SlidersHorizontal, Type, X } from 'lucide-react';
import { api } from '../../services/api';
import { fmtPos } from '../../hooks/core';
import type { SearchHit, SnippetPart } from '../../services/types';
import { ListSkeleton } from '../../components/LoadingSkeletons';

export const Snippet = ({ parts }: { parts: SnippetPart[] }) => (
  <>{parts.map((p, i) => (p.match ? <mark key={i} className="rounded bg-accent-soft px-0.5 text-ink">{p.text}</mark> : <span key={i}>{p.text}</span>))}</>
);

const ICON = { recording: FileText, transcript: Type, summary: BookOpen, study: GraduationCap, folder: FolderClosed } as const;
const LABEL = { recording: 'Enregistrement', transcript: 'Transcription', summary: 'Compte rendu', study: 'Fiche', folder: 'Dossier' } as const;
const TYPES = [['', 'Tout'], ['transcript', 'Transcriptions'], ['summary', 'Comptes rendus'], ['study', 'Fiches'], ['recording', 'Titres'], ['folder', 'Dossiers']] as const;

export function hitLink(h: SearchHit): string {
  if (h.kind === 'folder') return `/recordings?folderId=${h.folderId}`;
  const base = `/recordings/${h.recordingId}`;
  if (h.kind === 'transcript') return `${base}?tab=transcript&t=${Math.floor(h.startSec ?? 0)}`;
  if (h.kind === 'summary') return `${base}?tab=summary`;
  if (h.kind === 'study') return `${base}?tab=study`;
  return base;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <Palette onClose={onClose} /> : null;
}

function Palette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [sort, setSort] = useState<'relevance' | 'date'>('relevance');
  const [lang, setLang] = useState('');
  const [from, setFrom] = useState('');
  const [debounced, setDebounced] = useState('');
  const [active, setActive] = useState(0);
  const [filters, setFilters] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const resultId = useId();
  const nav = useNavigate();

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => { previous?.focus(); };
  }, []);
  useEffect(() => { dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [active]);

  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 200); return () => clearTimeout(t); }, [q]);

  const res = useQuery({
    queryKey: ['search', debounced, type, sort, lang, from],
    queryFn: () => api<{ results: SearchHit[] }>(`/search?${new URLSearchParams({ q: debounced, sort, ...(type && { types: type }), ...(lang && { language: lang }), ...(from && { from }) })}`),
    enabled: debounced.length >= 2,
  });
  const results = debounced === q.trim() && debounced.length >= 2 ? res.data?.results ?? [] : [];
  const filterCount = Number(Boolean(lang)) + Number(Boolean(from)) + Number(sort !== 'relevance');

  const go = (h: SearchHit) => { onClose(); nav(hitLink(h)); };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-hidden bg-black/60 p-2 pt-[max(0.5rem,env(safe-area-inset-top))] backdrop-blur-sm sm:p-6 sm:pt-[8dvh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-label="Recherche globale" className="flex max-h-[calc(100dvh-1rem)] w-full min-w-0 max-w-3xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl sm:max-h-[80dvh]"
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
          if (e.key === 'Tab') {
            const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, [tabindex="0"]') ?? []);
            const first = controls[0]; const last = controls.at(-1);
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
          }
          if (e.target !== input.current || e.nativeEvent.isComposing) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.max(0, Math.min(results.length - 1, a + 1))); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
          if (e.key === 'Enter' && results[active]) { e.preventDefault(); go(results[active]!); }
        }}>
        <div className="flex shrink-0 items-center justify-between gap-3 px-4 pb-2 pt-4"><div><h2 className="font-semibold">Rechercher dans ma bibliothèque</h2><p className="mt-1 text-xs text-muted">Retrouvez vos cours, documents et passages.</p></div><button onClick={onClose} aria-label="Fermer la recherche" className="grid size-9 shrink-0 place-items-center rounded-lg text-muted hover:bg-sunken"><X className="size-4" /></button></div>
        <div className="mx-3 my-2 flex shrink-0 items-center gap-2 rounded-xl border border-line bg-bg px-3 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20 sm:mx-4">
          <Search className="size-5 shrink-0 text-muted" aria-hidden />
          <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} placeholder="Un titre, une notion, un passage…" aria-label="Rechercher" role="combobox" aria-autocomplete="list" aria-expanded={results.length > 0} aria-controls={resultId} aria-activedescendant={results[active] ? `${resultId}-${active}` : undefined} className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted focus-visible:!outline-none" />
          {q && <button onClick={() => { setQ(''); setActive(0); input.current?.focus(); }} aria-label="Effacer la recherche" className="grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-sunken"><X className="size-4" /></button>}
        </div>
        <div className="min-h-0 shrink overflow-y-auto border-b border-line px-3 pb-3 sm:px-4"><div className="flex flex-wrap items-center gap-1.5 text-xs">
          {TYPES.map(([v, l]) => (
            <button key={v} onClick={() => { setType(v); setActive(0); }} aria-pressed={type === v} className={`rounded-md px-2 py-1 ${type === v ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-sunken'}`}>{l}</button>
          ))}
          <button onClick={() => setFilters(!filters)} aria-expanded={filters} aria-controls={`${resultId}-filters`} className={`ml-auto inline-flex items-center gap-1.5 rounded-lg border border-line px-2 py-1.5 ${filterCount ? 'text-accent' : 'text-muted'}`}><SlidersHorizontal className="size-3.5" />Filtres{filterCount > 0 && ` (${filterCount})`}</button>
        </div>
        {filters && <div id={`${resultId}-filters`} className="mt-3 grid grid-cols-1 gap-3 rounded-xl bg-sunken p-3 text-xs sm:grid-cols-3">
          <label className="min-w-0 space-y-1 text-muted"><span>Langue</span><select aria-label="Langue" value={lang} onChange={(e) => { setLang(e.target.value); setActive(0); }} className="h-9 w-full min-w-0 rounded-lg border border-line bg-surface px-2 text-ink">
            <option value="">Toutes langues</option><option value="fr">Français</option><option value="en">Anglais</option><option value="es">Espagnol</option><option value="de">Allemand</option>
          </select></label>
          <label className="min-w-0 space-y-1 text-muted"><span>À partir du</span><input aria-label="Depuis le" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setActive(0); }} className="block h-9 w-full min-w-0 rounded-lg border border-line bg-surface px-2 text-ink" /></label>
          <label className="min-w-0 space-y-1 text-muted"><span>Trier par</span><select aria-label="Tri" value={sort} onChange={(e) => { setSort(e.target.value as 'relevance' | 'date'); setActive(0); }} className="h-9 w-full min-w-0 rounded-lg border border-line bg-surface px-2 text-ink">
            <option value="relevance">Pertinence</option><option value="date">Date</option>
          </select></label>
          {filterCount > 0 && <button onClick={() => { setLang(''); setFrom(''); setSort('relevance'); setActive(0); }} className="text-left text-accent sm:col-span-3">Réinitialiser les filtres</button>}
        </div>}
        </div>
        <div id={resultId} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2" role="listbox" aria-label="Résultats de recherche" aria-busy={res.isFetching}>
          {q.trim().length < 2 && <div className="flex flex-col items-center px-4 py-8 text-center sm:py-12"><Search className="mb-3 size-8 text-muted" /><p className="text-sm font-medium">Que cherchez-vous ?</p><p className="mt-2 max-w-sm text-sm text-muted">Tapez au moins 2 caractères. Les accents et la casse sont ignorés.</p></div>}
          {q.trim().length >= 2 && (res.isFetching || debounced !== q.trim()) && <ListSkeleton rows={3} kind="search" />}
          {res.isError && debounced === q.trim() && <p role="alert" className="px-3 py-8 text-center text-sm text-danger">La recherche est indisponible. Réessayez dans un instant.</p>}
          {!res.isFetching && !res.isError && debounced === q.trim() && debounced.length >= 2 && results.length === 0 && <p className="px-3 py-8 text-center text-sm text-muted [overflow-wrap:anywhere]">Aucun résultat pour « {debounced} ».</p>}
          {results.map((h, i) => {
            const Icon = ICON[h.kind];
            return (
              <button key={`${h.kind}-${i}`} id={`${resultId}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => go(h)} className={`flex w-full min-w-0 gap-3 rounded-xl px-3 py-3 text-left ${i === active ? 'bg-accent-soft' : 'hover:bg-sunken'}`}>
                <Icon className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-xs text-muted"><span>{LABEL[h.kind]}</span><span>·</span><span className="truncate">{h.title}</span>{h.startSec !== undefined && <span className="font-mono">{fmtPos(h.startSec, h.isDoc)}</span>}</span>
                  <span className="mt-1 line-clamp-2 block text-sm [overflow-wrap:anywhere]"><Snippet parts={h.snippet} /></span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="hidden shrink-0 justify-between border-t border-line px-4 py-2.5 text-xs text-muted sm:flex"><span>↑ ↓ Parcourir · Entrée Ouvrir</span><span>Échap Fermer</span></div>
      </div>
    </div>
  );
}
