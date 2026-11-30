import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { BookOpen, FileText, GraduationCap, Mic, Star } from 'lucide-react';
import { api } from '../../services/api';
import type { Folder, Recording } from '../../services/types';
import { fmtDate, fmtIn, fmtLength } from '../../hooks/core';
import { Button, EmptyState, Input, PageHeader, Progress, Skeleton, StatusBadge } from '../../components/ui';
import { folderPath } from '../dashboard/folderTree';
import { MergeRecordingsDialog } from './MergeRecordingsDialog';

type Mode = 'all' | 'favorites' | 'SUMMARY' | 'STUDY_SHEET';
const TITLES: Record<Mode, [string, string]> = {
  all: ['Mes transcriptions', 'Tous vos enregistrements.'],
  favorites: ['Favoris', 'Les enregistrements marqués d’une étoile.'],
  SUMMARY: ['Comptes rendus', 'Enregistrements disposant d’un compte rendu.'],
  STUDY_SHEET: ['Fiches de révision', 'Enregistrements disposant d’une fiche.'],
};

export default function RecordingsList({ mode }: { mode: Mode }) {
  const [sp] = useSearchParams();
  const folderId = sp.get('folderId') ?? '';
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Recording[]>([]);
  const [merging, setMerging] = useState(false);
  const qc = useQueryClient();
  const params = new URLSearchParams({ page: String(page), pageSize: '15', ...(search && { search }), ...(folderId && { folderId }), ...(mode === 'favorites' && { favorite: 'true' }), ...(mode === 'SUMMARY' || mode === 'STUDY_SHEET' ? { hasDoc: mode } : {}) });
  const q = useQuery({
    queryKey: ['recordings', params.toString()],
    queryFn: () => api<{ items: Recording[]; total: number }>(`/recordings?${params}`),
    placeholderData: keepPreviousData,
    refetchInterval: (s) => (s.state.data?.items.some((r) => ['PROCESSING', 'UPLOADED', 'QUOTA_WAIT'].includes(r.status)) ? 3000 : false),
  });
  const folders = useQuery({ queryKey: ['folders'], queryFn: () => api<{ folders: Folder[] }>('/folders') });
  const fav = useMutation({
    mutationFn: (r: Recording) => api(`/recordings/${r.id}`, { method: 'PATCH', body: { favorite: !r.favorite } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['recordings'] }),
  });
  const [title, sub] = TITLES[mode];
  const allFolders = folders.data?.folders ?? [];
  const folderName = allFolders.find((f) => f.id === folderId)?.name;
  const current = allFolders.find((f) => f.id === folderId);
  const subfolders = folderId ? allFolders.filter((f) => f.parentId === folderId) : [];
  const totalPages = Math.max(1, Math.ceil((q.data?.total ?? 0) / 15));

  return (
    <>
      <PageHeader title={folderName ?? title} sub={folderName ? `Dossier ${folderPath(allFolders, folderId)} · ${q.data?.total ?? 0} enregistrement(s)${subfolders.length ? ' (sous-dossiers compris)' : ''}` : sub} actions={<><Button data-tour="recordings-merge" disabled={selected.length < 2} onClick={() => setMerging(true)}>Fusionner ({selected.length})</Button><Link to="/record"><Button variant="primary"><Mic className="size-4" />Nouveau</Button></Link></>} />
      <p className="mb-3 text-xs text-muted">Sélectionnez au moins deux transcriptions audio terminées (jusqu’à 50). La sélection est conservée entre les pages.{selected.length > 0 && <button className="ml-2 text-accent hover:underline" onClick={() => setSelected([])}>Effacer la sélection</button>}</p>
      {merging && selected.length >= 2 && <MergeRecordingsDialog recordings={selected} onClose={() => { setMerging(false); setSelected([]); }} />}
      {folderId && (
        <nav aria-label="Navigation dans les dossiers" className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          <Link to={current?.parentId ? `/recordings?folderId=${current.parentId}` : '/folders'} className="rounded-md border border-line px-2.5 py-1 hover:bg-sunken">↑ {current?.parentId ? 'Dossier parent' : 'Tous les dossiers'}</Link>
          {subfolders.map((f) => <Link key={f.id} to={`/recordings?folderId=${f.id}`} className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 hover:bg-sunken"><span className="size-2 rounded-full" style={{ background: f.color }} aria-hidden />{f.name}</Link>)}
        </nav>
      )}
      <div className="mb-4 max-w-sm"><Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Filtrer par titre ou tag…" aria-label="Filtrer" /></div>
      {q.isLoading ? <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 w-full" />)}</div> : q.data?.items.length === 0 ? (
        <EmptyState icon={mode === 'STUDY_SHEET' ? <GraduationCap /> : mode === 'SUMMARY' ? <BookOpen /> : <FileText />} title="Rien à afficher">{mode === 'all' ? 'Enregistrez ou importez un fichier pour commencer.' : 'Aucun enregistrement ne correspond à ce filtre.'}</EmptyState>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {q.data?.items.map((r, idx) => (
            <li key={r.id} data-tour={idx === 0 ? 'rec-first' : undefined} className="flex items-center gap-3 px-3 py-2.5">
              {r.status === 'COMPLETED' && r.source !== 'DOCUMENT' && <input type="checkbox" aria-label={`Sélectionner ${r.title} pour la fusion`} checked={selected.some((s) => s.id === r.id)} disabled={selected.length >= 50 && !selected.some((s) => s.id === r.id)} onChange={(e) => setSelected((items) => e.target.checked ? [...items, r] : items.filter((s) => s.id !== r.id))} />}
              <button onClick={() => fav.mutate(r)} aria-label={r.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'} aria-pressed={r.favorite} className="rounded-md p-1.5 text-muted hover:bg-sunken"><Star className={`size-4 ${r.favorite ? 'fill-current text-warn' : ''}`} /></button>
              <Link to={`/recordings/${r.id}`} className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{r.title}</span>
                <span className="block truncate text-xs text-muted">{fmtDate(r.createdAt)} · {fmtLength(r)}{r.language ? ` · ${r.language}` : ''}{r.tags.length ? ` · ${r.tags.map((t) => `#${t}`).join(' ')}` : ''}</span>
                {(r.status === 'PROCESSING' || r.status === 'UPLOADED') && <div className="mt-1.5 max-w-48"><Progress value={r.jobs?.[0]?.progress ?? 5} label="Transcription" /></div>}
                {r.status === 'QUOTA_WAIT' && <span className="mt-1 block text-xs text-warn">Quota atteint{r.metadata.resumeAt ? ` · reprise ${fmtIn(r.metadata.resumeAt)}` : ''}</span>}
              </Link>
              <div className="hidden gap-1 sm:flex">
                {r.documents?.some((d) => d.type === 'SUMMARY') && <span title="Compte rendu"><BookOpen className="size-3.5 text-muted" aria-label="Compte rendu" /></span>}
                {r.documents?.some((d) => d.type === 'STUDY_SHEET') && <span title="Fiche"><GraduationCap className="size-3.5 text-muted" aria-label="Fiche de révision" /></span>}
              </div>
              <StatusBadge status={r.status} awaitingFile={Boolean(r.metadata?.needsReimport)} />
            </li>
          ))}
        </ul>
      )}
      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-3 text-sm">
          <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Précédent</Button>
          <span className="text-muted">Page {page} / {totalPages}</span>
          <Button size="sm" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Suivant</Button>
        </div>
      )}
    </>
  );
}
