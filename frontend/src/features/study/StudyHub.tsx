import { CardsSkeleton, ListSkeleton } from '../../components/LoadingSkeletons';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { api } from '../../services/api';
import type { Recording } from '../../services/types';
import { fmtDate } from '../../hooks/core';
import { Button, Dialog, EmptyState, PageHeader, Tabs } from '../../components/ui';
import { QuizGenerator, type QuizListItem } from '../quizzes/QuizTab';
import { FlashcardDeck } from '../flashcards/FlashcardsTab';

export default function StudyHub() {
  const [tab, setTab] = useState<'quizzes' | 'cards'>('quizzes');
  const [creating, setCreating] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const quizzes = useQuery({ queryKey: ['quizzes'], queryFn: () => api<{ quizzes: QuizListItem[] }>('/quizzes') });
  const recs = useQuery({ queryKey: ['recordings', 'completed'], enabled: creating, queryFn: () => api<{ items: Recording[] }>('/recordings?status=COMPLETED&pageSize=100') });

  return (
    <>
      <PageHeader title="Quiz et flashcards" sub="Révisez à partir d’une ou plusieurs transcriptions." actions={<Button variant="primary" onClick={() => setCreating(true)}><Plus className="size-4" />Nouveau quiz</Button>} />
      <Tabs tabs={[{ id: 'quizzes' as const, label: 'Quiz' }, { id: 'cards' as const, label: 'Flashcards à réviser' }]} value={tab} onChange={setTab} />
      <div className="pt-6">
        {tab === 'quizzes' ? (quizzes.isLoading ? <CardsSkeleton /> : quizzes.data?.quizzes.length === 0 ? (
          <EmptyState icon={<Plus />} title="Aucun quiz" action={<Button variant="primary" onClick={() => setCreating(true)}>Créer un quiz</Button>}>Les questions sont générées uniquement à partir de vos transcriptions.</EmptyState>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
            {quizzes.data?.quizzes.map((z) => <li key={z.id}><Link to={`/quizzes/${z.id}`} className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-sunken"><span className="flex-1 truncate font-medium">{z.title}</span><span className="text-xs text-muted">{z.questionCount} q.</span>{z.attempts[0] && <span className="text-xs">{z.attempts[0].score}/{z.attempts[0].total}</span>}<span className="text-xs text-muted">{fmtDate(z.createdAt)}</span></Link></li>)}
          </ul>
        )) : <FlashcardDeck dueOnly />}
      </div>
      <Dialog open={creating} onClose={() => setCreating(false)} title="Nouveau quiz" wide>
        <p className="mb-2 text-sm font-medium">Sources ({picked.length} sélectionnée(s))</p>
        <div className="mb-5 max-h-40 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
          {recs.isLoading ? <ListSkeleton kind="sources" rows={3} /> : recs.data?.items.length === 0 ? <p className="p-2 text-sm text-muted">Aucune transcription terminée.</p> : recs.data?.items.map((r) => (
            <label key={r.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-sunken"><input type="checkbox" className="accent-[var(--accent)]" checked={picked.includes(r.id)} onChange={() => setPicked((p) => (p.includes(r.id) ? p.filter((x) => x !== r.id) : [...p, r.id].slice(0, 10)))} />{r.title}</label>
          ))}
        </div>
        {picked.length > 0 ? <QuizGenerator recordingIds={picked} onDone={() => setCreating(false)} /> : <p className="text-sm text-muted">Sélectionnez au moins une transcription.</p>}
      </Dialog>
    </>
  );
}
