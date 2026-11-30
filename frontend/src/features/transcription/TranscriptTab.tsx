import { DocumentSkeleton } from '../../components/LoadingSkeletons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Pencil, Search } from 'lucide-react';
import { api } from '../../services/api';
import type { Segment } from '../../services/types';
import { errMsg, fmtPos, useToast } from '../../hooks/core';
import { Button, EmptyState, Input, Textarea } from '../../components/ui';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function TranscriptTab({ recordingId, ready, startAt, isDoc = false }: { recordingId: string; ready: boolean; startAt?: number; isDoc?: boolean }) {
  const q = useQuery({ queryKey: ['transcript', recordingId], queryFn: () => api<{ segments: Segment[] }>(`/recordings/${recordingId}/transcript`), refetchInterval: ready ? false : 3000 });
  const [find, setFind] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [timestamps, setTimestamps] = useState(true);
  const qc = useQueryClient();
  const toast = useToast();
  const target = useRef<HTMLLIElement>(null);

  const save = useMutation({
    mutationFn: ({ id, text }: { id: string; text: string }) => api(`/recordings/${recordingId}/segments/${id}`, { method: 'PATCH', body: { text } }),
    onSuccess: () => { setEditing(null); void qc.invalidateQueries({ queryKey: ['transcript', recordingId] }); },
    onError: (e) => toast(errMsg(e), 'error'),
  });

  const segs = useMemo(() => q.data?.segments ?? [], [q.data]);
  const needle = norm(find.trim());
  const matches = useMemo(() => (needle.length >= 2 ? segs.filter((s) => norm(s.text).includes(needle)).length : 0), [segs, needle]);
  // The segment containing the deep-linked timestamp (from search results / citations).
  const focusId = useMemo(() => (startAt === undefined ? undefined : segs.find((s) => s.startSec <= startAt + 0.5 && s.endSec >= startAt)?.id ?? segs.find((s) => s.startSec >= startAt)?.id), [segs, startAt]);
  useEffect(() => { target.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [focusId, q.isSuccess]);

  const copy = async () => {
    const text = segs.map((s) => (timestamps ? `[${fmtPos(s.startSec, isDoc)}] ${s.text}` : s.text)).join('\n');
    await navigator.clipboard.writeText(text).then(() => toast('Transcription copiée', 'ok'), () => toast('Copie impossible', 'error'));
  };

  const highlight = (text: string) => {
    if (needle.length < 2) return text;
    const n = norm(text);
    const out: React.ReactNode[] = [];
    let pos = 0;
    for (let i = n.indexOf(needle); i !== -1; i = n.indexOf(needle, pos)) {
      out.push(text.slice(pos, i), <mark key={i} className="rounded bg-accent-soft px-0.5 text-ink">{text.slice(i, i + needle.length)}</mark>);
      pos = i + needle.length;
    }
    out.push(text.slice(pos));
    return out;
  };

  if (q.isLoading) return <DocumentSkeleton />;
  if (segs.length === 0) return <EmptyState icon={<Search />} title={ready ? 'Transcription vide' : 'En attente de la transcription'}>{ready ? 'Aucune parole n’a été détectée.' : 'Les segments apparaîtront ici au fur et à mesure.'}</EmptyState>;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative max-w-xs flex-1"><Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted" /><Input className="pl-8" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Rechercher dans la transcription" aria-label="Rechercher dans la transcription" /></div>
        {needle.length >= 2 && <span className="text-xs text-muted">{matches} segment(s)</span>}
        <label className="ml-auto flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={timestamps} onChange={(e) => setTimestamps(e.target.checked)} className="accent-[var(--accent)]" />{isDoc ? 'Pages' : 'Horodatages'}</label>
        <Button size="sm" onClick={() => void copy()}><Copy className="size-3.5" />Copier</Button>
      </div>
      <ol className="space-y-0.5">
        {segs.map((s) => {
          const hit = needle.length >= 2 && norm(s.text).includes(needle);
          const isTarget = s.id === focusId;
          return (
            <li key={s.id} ref={isTarget ? target : undefined} className={`group flex gap-3 rounded-lg px-2 py-1.5 ${isTarget ? 'bg-accent-soft' : hit ? 'bg-sunken' : 'hover:bg-sunken'}`}>
              {timestamps && <span className="w-14 shrink-0 pt-0.5 text-right font-mono text-xs text-muted">{fmtPos(s.startSec, isDoc)}</span>}
              {editing === s.id ? (
                <div className="min-w-0 flex-1 space-y-2">
                  <Textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus aria-label="Modifier le segment" />
                  <div className="flex gap-2"><Button size="sm" variant="primary" loading={save.isPending} onClick={() => save.mutate({ id: s.id, text: draft })}><Check className="size-3.5" />Enregistrer</Button><Button size="sm" onClick={() => setEditing(null)}>Annuler</Button></div>
                </div>
              ) : (
                <>
                  <p className="min-w-0 flex-1 text-[15px] leading-relaxed [overflow-wrap:anywhere]">{highlight(s.text)}</p>
                  <button onClick={() => { setEditing(s.id); setDraft(s.text); }} aria-label="Corriger ce segment" className="self-start rounded-md p-1 text-muted opacity-0 hover:bg-line focus-visible:opacity-100 group-hover:opacity-100"><Pencil className="size-3.5" /></button>
                </>
              )}
            </li>
          );
        })}
      </ol>
      <p className="mt-6 text-xs text-muted">Les correctifs n’affectent pas les documents déjà générés : régénérez-les si besoin. La séparation des intervenants (diarisation) n’est pas fournie.</p>
    </div>
  );
}
