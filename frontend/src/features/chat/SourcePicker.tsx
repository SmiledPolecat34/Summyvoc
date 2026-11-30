import { ListSkeleton } from '../../components/LoadingSkeletons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronRight, FileText, FolderClosed, ArrowUpRight, LockKeyhole, X } from 'lucide-react';
import { api } from '../../services/api';
import type { Folder } from '../../services/types';
import { Button, Input } from '../../components/ui';
import { buildTree, type FolderNode } from '../dashboard/folderTree';

interface SourceRec { id: string; title: string; folderId: string | null; source: string; durationSec: number; createdAt: string }
interface Sources { folders: Folder[]; recordings: SourceRec[]; max: number }

/** Case à cocher à trois états (tout / partiel / rien) pour les dossiers. */
function TriCheck({ checked, partial, onChange, label }: { checked: boolean; partial: boolean; onChange: () => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = partial && !checked; }, [partial, checked]);
  return <input ref={ref} type="checkbox" className="accent-[var(--accent)]" checked={checked} onChange={onChange} aria-label={label} aria-checked={partial && !checked ? 'mixed' : checked} />;
}

/**
 * Choix des sources d'une conversation : un ou plusieurs fichiers, un ou plusieurs dossiers (sous-dossiers compris).
 * Cocher un dossier sélectionne tous les enregistrements terminés qu'il contient.
 */
export function SourcePicker({ value, onChange, locked = [] }: { value: string[]; onChange: (ids: string[]) => void; locked?: string[] }) {
  const q = useQuery({ queryKey: ['chat-sources'], queryFn: () => api<Sources>('/chat/sources') });
  const [filter, setFilter] = useState('');
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState('');
  const selected = useMemo(() => new Set(value), [value]);
  const max = q.data?.max ?? 50;

  const data = q.data;
  const tree = useMemo(() => buildTree(data?.folders ?? []), [data]);
  const byFolder = useMemo(() => {
    const ids = new Set((data?.folders ?? []).map((f) => f.id));
    const m = new Map<string | null, SourceRec[]>();
    for (const r of data?.recordings ?? []) {
      const key = r.folderId && ids.has(r.folderId) ? r.folderId : null;
      m.set(key, [...(m.get(key) ?? []), r]);
    }
    return m;
  }, [data]);

  const term = filter.trim().toLowerCase();
  const matches = (r: SourceRec) => !term || r.title.toLowerCase().includes(term);
  /** Tous les enregistrements d'un dossier et de ses sous-dossiers. */
  const recsOf = (n: FolderNode): SourceRec[] => [...(byFolder.get(n.id) ?? []), ...n.children.flatMap(recsOf)];
  const visible = (n: FolderNode): boolean => recsOf(n).some(matches);

  const apply = (ids: string[], on: boolean) => {
    const next = new Set([...locked, ...value]);
    let refused = 0;
    for (const id of ids) {
      if (!on && !locked.includes(id)) next.delete(id);
      else if (next.size < max || next.has(id)) next.add(id);
      else refused++;
    }
    setNotice(refused ? `Limite de ${max} sources atteinte : ${refused} enregistrement${refused > 1 ? 's' : ''} non ajouté${refused > 1 ? 's' : ''}.` : '');
    onChange([...next]);
  };
  const toggleRec = (id: string) => apply([id], !selected.has(id));
  const toggleFolder = (n: FolderNode) => { const ids = recsOf(n).filter(matches).map((r) => r.id); apply(ids, !ids.every((id) => selected.has(id))); };
  const toggleOpen = (id: string) => setClosed((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });

  const recRow = (r: SourceRec, depth: number) => (
    <label key={r.id} className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md py-1.5 pr-2 text-sm hover:bg-sunken" style={{ paddingLeft: `${0.5 + Math.min(depth, 4) * 1.25}rem` }}>
      <span className="size-4 shrink-0" aria-hidden />
      <input type="checkbox" aria-label={r.title} className="accent-[var(--accent)]" checked={selected.has(r.id)} disabled={locked.includes(r.id)} onChange={() => toggleRec(r.id)} />
      <FileText className="size-3.5 shrink-0 text-muted" aria-hidden />
      <span title={r.title} className="min-w-0 flex-1 truncate">{r.title}</span>{locked.includes(r.id) && <LockKeyhole className="size-3 shrink-0 text-muted" aria-label="Source initiale obligatoire" />}
    </label>
  );
  const folderRow = (n: FolderNode): React.ReactNode => {
    if (!visible(n)) return null;
    const ids = recsOf(n).filter(matches).map((r) => r.id);
    const count = ids.filter((id) => selected.has(id)).length;
    const open = term ? true : !closed.has(n.id);
    return (
      <div key={n.id}>
        <div className="flex min-w-0 items-center gap-2 rounded-md py-1.5 pr-2 text-sm hover:bg-sunken" style={{ paddingLeft: `${0.5 + Math.min(n.depth, 4) * 1.25}rem` }}>
          <button type="button" onClick={() => toggleOpen(n.id)} aria-label={`${open ? 'Replier' : 'Déplier'} ${n.name}`} aria-expanded={open} className="text-muted">{open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}</button>
          <TriCheck checked={ids.length > 0 && count === ids.length} partial={count > 0} onChange={() => toggleFolder(n)} label={`Dossier ${n.name} (${ids.length} enregistrement${ids.length > 1 ? 's' : ''})`} />
          <FolderClosed className="size-4 shrink-0" style={{ color: n.color }} aria-hidden />
          <button type="button" onClick={() => toggleFolder(n)} className="min-w-0 flex-1 truncate text-left font-medium">{n.name}</button>
          <span className="text-xs tabular-nums text-muted">{count > 0 ? `${count}/` : ''}{ids.length}</span>
        </div>
        {open && <>{(byFolder.get(n.id) ?? []).filter(matches).map((r) => recRow(r, n.depth + 1))}{n.children.map(folderRow)}</>}
      </div>
    );
  };

  if (q.isError) return <p role="alert" className="py-4 text-sm text-danger">Impossible de charger les sources. Réessayez en rouvrant ce panneau.</p>;
  if (q.isLoading || !data) return <ListSkeleton kind="sources" />;
  const loose = (byFolder.get(null) ?? []).filter(matches);
  const none = data.recordings.length === 0;
  const allIds = data.recordings.filter(matches).map((r) => r.id);
  return (
    <div data-tour="chat-sources" className="mb-5 min-w-0 max-w-full">
      {locked.length > 0 && <section aria-label="Sources liées à la discussion" className="mb-4 rounded-xl border border-line p-3">
        <h3 className="text-sm font-medium">Sources liées à la discussion</h3><p className="mb-2 mt-1 text-xs text-muted">Les sources initiales restent obligatoires. Vous pouvez ajouter ou retirer les autres pour les prochaines réponses.</p>
        <ul className="max-h-40 space-y-1 overflow-y-auto">{value.map((id) => {
          const r = data.recordings.find((item) => item.id === id);
          return <li key={id} className="flex min-w-0 items-center gap-2 text-sm"><FileText className="size-3.5 shrink-0 text-muted" /><Link to={`/recordings/${id}`} title={r?.title ?? 'Source indisponible'} className="min-w-0 flex-1 truncate text-accent hover:underline">{r?.title ?? 'Source indisponible'}</Link>{locked.includes(id) ? <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted"><LockKeyhole className="size-3" />Initiale</span> : <button onClick={() => apply([id], false)} aria-label={`Retirer ${r?.title ?? 'cette source'}`} className="rounded p-1 hover:bg-sunken"><X className="size-3.5" /></button>}<Link to={`/recordings/${id}`} aria-label={`Ouvrir ${r?.title ?? 'la source'}`} className="rounded p-1 hover:bg-sunken"><ArrowUpRight className="size-3.5" /></Link></li>;
        })}</ul>
      </section>}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="min-w-0 w-full text-sm font-medium">Choisissez les sources : un ou plusieurs dossiers, ou des fichiers <span className="font-normal text-muted">({value.length}/{max})</span></p>
        <Button size="sm" disabled={none} onClick={() => apply(allIds, true)}>Tout sélectionner</Button>
        <Button size="sm" disabled={value.length === locked.length} onClick={() => { setNotice(''); onChange([...locked]); }}>Tout désélectionner</Button>
      </div>
      <div className="mb-2 max-w-sm"><Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filtrer par titre…" aria-label="Filtrer les sources" /></div>
      <div className="max-h-72 min-w-0 max-w-full overflow-y-auto rounded-lg border border-line bg-surface p-2" role="group" aria-label="Sources disponibles">
        {none ? <p className="p-3 text-sm text-muted">Aucune transcription terminée : enregistrez ou importez un fichier pour pouvoir en discuter.</p> : (
          <>
            {tree.map(folderRow)}
            {loose.length > 0 && (
              <div className={tree.length ? 'mt-1 border-t border-line pt-1' : ''}>
                {tree.length > 0 && <p className="px-2 py-1 text-xs font-medium text-muted">Sans dossier</p>}
                {loose.map((r) => recRow(r, 0))}
              </div>
            )}
            {term && tree.every((n) => !visible(n)) && loose.length === 0 && <p className="p-3 text-sm text-muted">Aucun résultat pour « {filter} ».</p>}
          </>
        )}
      </div>
      {notice && <p role="status" className="mt-2 text-xs text-warn">{notice}</p>}
    </div>
  );
}
