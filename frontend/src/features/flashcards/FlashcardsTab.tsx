import { CardsSkeleton } from '../../components/LoadingSkeletons';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Layers, Sparkles } from 'lucide-react';
import { api } from '../../services/api';
import type { Flashcard } from '../../services/types';
import { errMsg, useToast } from '../../hooks/core';
import { useRunJob } from '../../hooks/jobs';
import { Button, EmptyState, JobProgress, Progress } from '../../components/ui';

export function FlashcardDeck({ recordingId, dueOnly }: { recordingId?: string; dueOnly?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const params = new URLSearchParams({ ...(recordingId && { recordingId }), ...(dueOnly && { due: 'true' }) });
  const q = useQuery({ queryKey: ['flashcards', params.toString()], queryFn: () => api<{ cards: Flashcard[] }>(`/flashcards?${params}`) });
  const [idx, setIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [done, setDone] = useState(0);
  const review = useMutation({
    mutationFn: ({ id, known }: { id: string; known: boolean }) => api(`/flashcards/${id}/review`, { body: { known } }),
    onSuccess: () => { setDone((d) => d + 1); setFlipped(false); setIdx((i) => i + 1); void qc.invalidateQueries({ queryKey: ['dashboard'] }); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const cards = useMemo(() => q.data?.cards ?? [], [q.data]);
  const mastered = cards.filter((c) => c.box >= 3).length;

  if (q.isLoading) return <CardsSkeleton count={1} />;
  const card = cards[idx];
  if (!card) return cards.length ? (
    <div className="max-w-xl rounded-xl border border-line bg-surface p-8 text-center"><p className="text-lg font-semibold">Session terminée</p><p className="mt-1 text-sm text-muted">{done} carte(s) révisée(s). {mastered} maîtrisée(s) sur {cards.length}.</p><Button className="mt-4" onClick={() => { setIdx(0); setDone(0); void q.refetch(); }}>Recommencer</Button></div>
  ) : <EmptyState icon={<Layers />} title={dueOnly ? 'Rien à réviser aujourd’hui' : 'Aucune flashcard'}>{dueOnly ? 'Revenez plus tard : les cartes réapparaissent selon votre progression.' : 'Générez des flashcards depuis un enregistrement.'}</EmptyState>;

  return (
    <div className="max-w-xl">
      <div className="mb-3 flex items-center justify-between text-xs text-muted"><span>Carte {idx + 1} / {cards.length}</span><span>Maîtrisées : {mastered}</span></div>
      <Progress value={(idx / cards.length) * 100} label="Progression" />
      <button onClick={() => setFlipped((f) => !f)} aria-label={flipped ? 'Voir le recto' : 'Voir le verso'} className="mt-4 grid min-h-56 w-full place-items-center rounded-xl border border-line bg-surface p-8 text-center transition-colors hover:bg-sunken [perspective:800px]">
        <span key={String(flipped)} className="animate-[fadein_.18s_ease-out]">
          <span className="mb-2 block text-xs uppercase tracking-wider text-muted">{flipped ? 'Réponse' : 'Question'}</span>
          <span className="text-lg font-medium">{flipped ? card.back : card.front}</span>
        </span>
      </button>
      <div className="mt-4 flex gap-2">
        {!flipped ? <Button className="flex-1" onClick={() => setFlipped(true)}>Retourner</Button> : (
          <><Button className="flex-1" variant="danger" loading={review.isPending} onClick={() => review.mutate({ id: card.id, known: false })}>À revoir</Button><Button className="flex-1" variant="primary" loading={review.isPending} onClick={() => review.mutate({ id: card.id, known: true })}>Je savais</Button></>
        )}
      </div>
      <style>{'@keyframes fadein{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}'}</style>
    </div>
  );
}

export function FlashcardsTab({ recordingId, ready }: { recordingId: string; ready: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['flashcards', new URLSearchParams({ recordingId }).toString()], queryFn: () => api<{ cards: Flashcard[] }>(`/flashcards?recordingId=${recordingId}`) });
  const job = useRunJob(() => void qc.invalidateQueries({ queryKey: ['flashcards'] }));
  if (!ready) return <EmptyState icon={<Layers />} title="Disponible après la transcription" />;
  return (
    <div className="space-y-6">
      <JobProgress job={job} label="Génération des flashcards" />
      <Button variant={q.data?.cards.length ? 'secondary' : 'primary'} loading={job.running} onClick={() => void job.start(() => api(`/recordings/${recordingId}/flashcards/generate`, { body: {} }))}><Sparkles className="size-4" />{q.data?.cards.length ? 'Ajouter des cartes' : 'Générer des flashcards'}</Button>
      <FlashcardDeck recordingId={recordingId} />
    </div>
  );
}
