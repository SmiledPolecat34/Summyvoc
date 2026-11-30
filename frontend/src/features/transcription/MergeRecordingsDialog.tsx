import { useRef, useState } from 'react';
import { GripVertical } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../../services/api';
import type { Recording } from '../../services/types';
import { errMsg, useToast } from '../../hooks/core';
import { Button, Dialog, Field, Input } from '../../components/ui';
import { useConfirm } from '../../components/Confirm';

export function MergeRecordingsDialog({ recordings, onClose }: { recordings: Recording[]; onClose: () => void }) {
  const [ordered, setOrdered] = useState(recordings);
  const [title, setTitle] = useState(recordings.map((r) => r.title).join(' + ').slice(0, 200));
  const [deleteOriginals, setDeleteOriginals] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const drag = useRef<{ id: string; pointerId: number; original: Recording[] } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const move = (id: string, target: number) => {
    setOrdered((items) => {
      const from = items.findIndex((r) => r.id === id);
      if (from < 0 || target < 0 || target >= items.length || from === target) return items;
      const next = [...items];
      const [item] = next.splice(from, 1);
      next.splice(target, 0, item!);
      return next;
    });
    setAnnouncement(`${ordered.find((r) => r.id === id)?.title ?? ''} : position ${target + 1} sur ${ordered.length}`);
  };
  const finishDrag = (canceled: boolean) => {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    if (canceled) setOrdered(active.original);
    if (listRef.current?.hasPointerCapture?.(active.pointerId)) listRef.current.releasePointerCapture(active.pointerId);
    setDragging(null);
  };
  const confirm = useConfirm();
  const toast = useToast();
  const qc = useQueryClient();
  const nav = useNavigate();
  const merge = useMutation({
    mutationFn: () => api<{ recording: Recording }>('/recordings/merge', {
      method: 'POST', body: { recordingIds: ordered.map((r) => r.id), title: title.trim(), deleteOriginals },
    }),
    onSuccess: ({ recording }) => {
      for (const key of ['recordings', 'recording', 'dashboard', 'storage', 'jobs']) void qc.invalidateQueries({ queryKey: [key] });
      toast('Transcriptions fusionnées', 'ok');
      onClose();
      nav(`/recordings/${recording.id}?tab=transcript`);
    },
  });
  return <Dialog open onClose={() => { if (!merge.isPending) onClose(); }} title="Fusionner des transcriptions">
    <form className="space-y-4" onSubmit={async (event) => {
      event.preventDefault();
      if (merge.isPending || dragging || !title.trim() || ordered.length < 2) return;
      if (deleteOriginals && !await confirm({
        title: 'Fusionner et supprimer les originales ?',
        message: `Après la création de la transcription fusionnée, les ${ordered.length} enregistrements originaux, leurs audios, comptes rendus, fiches, flashcards, ainsi que les quiz et conversations qui les utilisent, seront supprimés définitivement (même ceux portant sur plusieurs enregistrements). Seul le texte des transcriptions sera recopié dans la fusion.`,
        items: ordered.map((r) => r.title), confirmLabel: 'Fusionner et supprimer',
      })) return;
      merge.mutate();
    }}>
      <Field label="Titre de la transcription fusionnée"><Input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} disabled={merge.isPending} /></Field>
      <div>
        <p className="mb-2 text-sm font-medium">Ordre des transcriptions</p>
        <p id="merge-order-help" className="mb-2 text-xs text-muted">Glissez la poignée à six points pour changer l’ordre. Au clavier : flèches haut/bas, Début ou Fin.</p>
        <ol ref={listRef} aria-label="Ordre des transcriptions" className="max-h-64 space-y-2 overflow-y-auto text-sm" onPointerMove={(event) => {
          const active = drag.current;
          if (!active || active.pointerId !== event.pointerId) return;
          const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-merge-id]');
          if (row && listRef.current?.contains(row)) {
            const target = ordered.findIndex((r) => r.id === row.dataset.mergeId);
            if (target >= 0) move(active.id, target);
          }
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientY < rect.top + 30) event.currentTarget.scrollTop -= 12;
          else if (event.clientY > rect.bottom - 30) event.currentTarget.scrollTop += 12;
        }} onPointerUp={() => finishDrag(false)} onPointerCancel={() => finishDrag(true)} onLostPointerCapture={() => finishDrag(true)}>
          {ordered.map((r, index) => <li key={r.id} data-merge-id={r.id} className={`flex items-center gap-2 rounded-lg border p-2 ${dragging === r.id ? 'border-accent bg-accent/10' : 'border-line bg-sunken'}`}>
            <button type="button" aria-label={`Déplacer ${r.title}`} aria-describedby="merge-order-help" disabled={merge.isPending} className="touch-none rounded p-2 text-muted hover:bg-surface focus-visible:outline-2 focus-visible:outline-accent active:cursor-grabbing enabled:cursor-grab" onPointerDown={(event) => {
              if (event.button !== 0 || merge.isPending) return;
              event.preventDefault();
              event.currentTarget.focus();
              drag.current = { id: r.id, pointerId: event.pointerId, original: [...ordered] };
              setDragging(r.id);
              listRef.current?.setPointerCapture?.(event.pointerId);
            }} onKeyDown={(event) => {
              const target = event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 1 : event.key === 'Home' ? 0 : event.key === 'End' ? ordered.length - 1 : null;
              if (target === null) return;
              event.preventDefault();
              if (target >= 0 && target < ordered.length) move(r.id, target);
            }}><GripVertical className="size-4" aria-hidden /></button>
            <span className="w-5 shrink-0 tabular-nums text-muted" aria-hidden>{index + 1}.</span><span className="min-w-0 break-words">{r.title}</span>
          </li>)}
        </ol>
        <p role="status" className="sr-only">{announcement}</p>
      </div>
      <p className="text-xs text-muted">Les textes seront ajoutés dans cet ordre, avec des horodatages continus. La fusion ne consomme pas de quota IA. Les audios et les documents générés ne sont pas assemblés.</p>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={deleteOriginals} disabled={merge.isPending} onChange={(e) => setDeleteOriginals(e.target.checked)} className="mt-1" /><span>Supprimer les {ordered.length} originales après la fusion</span></label>
      {!deleteOriginals && <p className="text-xs text-muted">Les {ordered.length} transcriptions originales seront conservées en plus de la fusionnée.</p>}
      {deleteOriginals && <p className="text-xs text-warn">La suppression des originales et de leurs fichiers associés est définitive. Une confirmation sera demandée.</p>}
      {merge.isError && <p role="alert" className="text-sm text-danger">{errMsg(merge.error)}</p>}
      <div className="flex justify-end gap-2"><Button type="button" onClick={onClose} disabled={merge.isPending}>Annuler</Button><Button type="submit" variant="primary" loading={merge.isPending} disabled={Boolean(dragging) || ordered.length < 2 || !title.trim()}>Fusionner</Button></div>
    </form>
  </Dialog>;
}
