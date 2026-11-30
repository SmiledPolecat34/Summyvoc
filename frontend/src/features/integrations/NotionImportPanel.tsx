import { ListSkeleton } from '../../components/LoadingSkeletons';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { FileText } from 'lucide-react';
import { api } from '../../services/api';
import { errMsg, fmtDate, useToast } from '../../hooks/core';
import { Button, Input } from '../../components/ui';

interface NotionPage { id: string; title: string; url: string; lastEdited: string | null }

/** Importe une page Notion partagée avec Summyvoc : son texte devient une source (compte rendu, fiches, quiz, Sumi...). */
export function NotionImportPanel({ className = '' }: { className?: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const integ = useQuery({ queryKey: ['integrations'], queryFn: () => api<{ integrations: { provider: string; status: string }[] }>('/integrations') });
  const connected = Boolean(integ.data?.integrations.some((i) => i.provider === 'notion' && i.status === 'CONNECTED'));
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t); }, [search]);
  const pages = useQuery({ queryKey: ['notion-pages', q], enabled: connected, queryFn: () => api<{ pages: NotionPage[] }>(`/integrations/notion/pages?q=${encodeURIComponent(q)}`) });
  const imp = useMutation({
    mutationFn: (p: NotionPage) => api<{ recording: { id: string } }>('/integrations/notion/import', { body: { pageId: p.id, title: p.title } }),
    onSuccess: (r) => { toast('Import lancé : la page est en cours de lecture', 'ok'); void qc.invalidateQueries({ queryKey: ['recordings'] }); nav(`/recordings/${r.recording.id}`); },
    onError: (e) => toast(errMsg(e), 'error'),
  });

  if (!connected) return null;
  return (
    <section className={className} aria-label="Importer depuis Notion">
      <h2 className="font-semibold">Importer depuis Notion</h2>
      <p className="mb-3 mt-1 max-w-xl text-sm text-muted">Choisissez une page partagée avec Summyvoc : son texte devient une source d’étude (compte rendu, fiche de révision, quiz, flashcards, Sumi). Les images et fichiers ne sont pas importés.</p>
      <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Rechercher une page…" aria-label="Rechercher une page Notion" className="max-w-xl" />
      {pages.isLoading ? <div className="mt-3 max-w-xl"><ListSkeleton kind="sources" rows={3} /></div> : pages.isError ? (
        <p role="alert" className="mt-3 text-sm text-danger">{errMsg(pages.error)}</p>
      ) : !pages.data?.pages.length ? (
        <p className="mt-3 max-w-xl text-sm text-muted">Aucune page trouvée. Dans Notion : ouvrez la page → « ••• » → « Connexions » → ajoutez Summyvoc pour la partager.</p>
      ) : (
        <ul className="mt-3 max-w-xl divide-y divide-line rounded-lg border border-line bg-surface">
          {pages.data.pages.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2.5">
              <FileText className="size-4 shrink-0 text-muted" aria-hidden />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{p.title}</span>{p.lastEdited && <span className="text-xs text-muted">Modifiée le {fmtDate(p.lastEdited)}</span>}</span>
              <Button size="sm" loading={imp.isPending && imp.variables?.id === p.id} disabled={imp.isPending} onClick={() => imp.mutate(p)}>Importer</Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
