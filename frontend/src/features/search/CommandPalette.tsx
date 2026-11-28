import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { BookOpen, FileText, FolderClosed, GraduationCap, Search, Type } from 'lucide-react';
import { api } from '../../services/api';
import { fmtClock } from '../../hooks/core';
import type { SearchHit, SnippetPart } from '../../services/types';
import { Skeleton } from '../../components/ui';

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
  const input = useRef<HTMLInputElement>(null);
  const nav = useNavigate();

  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 200); return () => clearTimeout(t); }, [q]);

  const res = useQuery({
    queryKey: ['search', debounced, type, sort, lang, from],
    queryFn: () => api<{ results: SearchHit[] }>(`/search?${new URLSearchParams({ q: debounced, sort, ...(type && { types: type }), ...(lang && { language: lang }), ...(from && { from }) })}`),
    enabled: debounced.length >= 2,
  });
  const results = res.data?.results ?? [];

  const go = (h: SearchHit) => { onClose(); nav(hitLink(h)); };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-[10vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Recherche globale" className="w-full max-w-2xl overflow-hidden rounded-xl border border-line bg-surface shadow-lg"
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(results.length - 1, a + 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
          if (e.key === 'Enter' && results[active]) go(results[active]!);
        }}>
        <div className="flex items-center gap-2 border-b border-line px-4">
          <Search className="size-4 text-muted" aria-hidden />
          <input ref={input} autoFocus value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} placeholder="Rechercher dans vos titres, transcriptions, comptes rendus, fiches…" aria-label="Rechercher" className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-muted" />
          <kbd className="rounded border border-line px-1.5 text-[11px] text-muted">Échap</kbd>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2 text-xs">
          {TYPES.map(([v, l]) => (
            <button key={v} onClick={() => { setType(v); setActive(0); }} aria-pressed={type === v} className={`rounded-md px-2 py-1 ${type === v ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-sunken'}`}>{l}</button>
          ))}
          <span className="mx-1 h-4 w-px bg-line" />
          <select aria-label="Langue" value={lang} onChange={(e) => setLang(e.target.value)} className="rounded-md bg-transparent px-1 py-1 text-muted">
            <option value="">Toutes langues</option><option value="french">Français</option><option value="english">Anglais</option><option value="spanish">Espagnol</option><option value="german">Allemand</option>
          </select>
          <input aria-label="Depuis le" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-md bg-transparent px-1 py-1 text-muted" />
          <select aria-label="Tri" value={sort} onChange={(e) => setSort(e.target.value as 'relevance' | 'date')} className="ml-auto rounded-md bg-transparent px-1 py-1 text-muted">
            <option value="relevance">Pertinence</option><option value="date">Date</option>
          </select>
        </div>
        <div className="max-h-[50vh] overflow-y-auto p-2" role="listbox">
          {debounced.length < 2 && <p className="px-3 py-8 text-center text-sm text-muted">Tapez au moins 2 caractères. Les accents et la casse sont ignorés.</p>}
          {res.isFetching && <div className="space-y-2 p-3"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-4 w-full" /></div>}
          {!res.isFetching && debounced.length >= 2 && results.length === 0 && <p className="px-3 py-8 text-center text-sm text-muted">Aucun résultat pour « {debounced} ».</p>}
          {results.map((h, i) => {
            const Icon = ICON[h.kind];
            return (
              <button key={`${h.kind}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => go(h)} className={`flex w-full gap-3 rounded-lg px-3 py-2.5 text-left ${i === active ? 'bg-sunken' : ''}`}>
                <Icon className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-xs text-muted"><span>{LABEL[h.kind]}</span><span>·</span><span className="truncate">{h.title}</span>{h.startSec !== undefined && <span className="font-mono">{fmtClock(h.startSec)}</span>}</span>
                  <span className="mt-0.5 line-clamp-2 block text-sm"><Snippet parts={h.snippet} /></span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
