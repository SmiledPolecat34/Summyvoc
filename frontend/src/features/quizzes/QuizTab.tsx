import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ListChecks, Sparkles } from 'lucide-react';
import { QUESTION_TYPES, type QuestionType } from '@summyvoc/shared';
import { api } from '../../services/api';
import { fmtDate } from '../../hooks/core';
import { useRunJob } from '../../hooks/jobs';
import { Button, EmptyState, Field, Input, Progress, Select } from '../../components/ui';

export interface QuizListItem { id: string; title: string; recordingIds: string[]; createdAt: string; questionCount: number; attempts: { score: number; total: number }[] }
export const TYPE_LABEL: Record<QuestionType, string> = { mcq_single: 'QCM (une réponse)', mcq_multi: 'QCM (plusieurs réponses)', true_false: 'Vrai / faux', open: 'Question ouverte', cloze: 'Texte à trous' };

export function QuizGenerator({ recordingIds, onDone }: { recordingIds: string[]; onDone?: () => void }) {
  const qc = useQueryClient();
  const [count, setCount] = useState(10);
  const [difficulty, setDifficulty] = useState('medium');
  const [types, setTypes] = useState<QuestionType[]>(['mcq_single', 'true_false']);
  const [topic, setTopic] = useState('');
  const [language, setLanguage] = useState('français');
  const job = useRunJob(() => { void qc.invalidateQueries({ queryKey: ['quizzes'] }); onDone?.(); });
  const toggle = (t: QuestionType) => setTypes((l) => (l.includes(t) ? l.filter((x) => x !== t) : [...l, t]));
  return (
    <div className="max-w-2xl space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Nombre de questions"><Input type="number" min={1} max={30} value={count} onChange={(e) => setCount(Math.max(1, Math.min(30, Number(e.target.value) || 1)))} /></Field>
        <Field label="Difficulté"><Select value={difficulty} onChange={(e) => setDifficulty(e.target.value)}><option value="easy">Facile</option><option value="medium">Moyen</option><option value="hard">Difficile</option></Select></Field>
        <Field label="Langue"><Input value={language} onChange={(e) => setLanguage(e.target.value)} maxLength={40} /></Field>
      </div>
      <Field label="Sujet ciblé (optionnel)"><Input value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={200} placeholder="Ex. : le budget" /></Field>
      <fieldset><legend className="mb-1.5 text-[13px] font-medium">Types de questions</legend>
        <div className="flex flex-wrap gap-2">{QUESTION_TYPES.map((t) => <label key={t} className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-sm ${types.includes(t) ? 'border-accent bg-accent-soft' : 'border-line'}`}><input type="checkbox" className="sr-only" checked={types.includes(t)} onChange={() => toggle(t)} />{TYPE_LABEL[t]}</label>)}</div>
      </fieldset>
      {job.running && <Progress value={job.progress || 20} label="Génération du quiz" />}
      <Button variant="primary" loading={job.running} disabled={types.length === 0} onClick={() => void job.start(() => api('/quizzes/generate', { body: { recordingIds, count, difficulty, types, topic: topic || undefined, language } }))}><Sparkles className="size-4" />Générer un quiz</Button>
    </div>
  );
}

export function QuizTab({ recordingId, ready }: { recordingId: string; ready: boolean }) {
  const q = useQuery({ queryKey: ['quizzes'], queryFn: () => api<{ quizzes: QuizListItem[] }>('/quizzes') });
  const mine = q.data?.quizzes.filter((z) => z.recordingIds.includes(recordingId)) ?? [];
  if (!ready) return <EmptyState icon={<ListChecks />} title="Disponible après la transcription">Les questions s’appuient uniquement sur le contenu transcrit.</EmptyState>;
  return (
    <div className="space-y-8">
      {mine.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {mine.map((z) => (
            <li key={z.id}><Link to={`/quizzes/${z.id}`} className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-sunken"><span className="flex-1 truncate font-medium">{z.title}</span><span className="text-xs text-muted">{z.questionCount} questions</span>{z.attempts[0] && <span className="text-xs">Dernier : {z.attempts[0].score}/{z.attempts[0].total}</span>}<span className="text-xs text-muted">{fmtDate(z.createdAt)}</span></Link></li>
          ))}
        </ul>
      )}
      <div><h3 className="mb-3 text-sm font-semibold">{mine.length ? 'Générer un autre quiz' : 'Générer un quiz'}</h3><QuizGenerator recordingIds={[recordingId]} /></div>
    </div>
  );
}
