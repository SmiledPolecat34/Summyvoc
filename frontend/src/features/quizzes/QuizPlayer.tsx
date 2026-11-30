import { DocumentSkeleton } from '../../components/LoadingSkeletons';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { Check, RotateCcw, X } from 'lucide-react';
import { api } from '../../services/api';
import type { QuizQ, QuizResult } from '../../services/types';
import { errMsg, fmtDate, fmtPos, useToast } from '../../hooks/core';
import { Button, Input, PageHeader } from '../../components/ui';

interface QuizData { quiz: { id: string; title: string; recordingIds: string[]; params?: { sourceKind?: string }; questions: QuizQ[] }; attempts: { id: string; score: number; total: number; createdAt: string }[] }
interface AttemptRes { attempt: { score: number; total: number }; results: QuizResult[]; weakTopics: { topic: string; misses: number }[] }

export default function QuizPlayer() {
  const { id = '' } = useParams();
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['quiz', id], queryFn: () => api<QuizData>(`/quizzes/${id}`) });
  const [only, setOnly] = useState<string[] | null>(null); // retry only these question ids
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [self, setSelf] = useState<Record<string, boolean>>({});
  const [res, setRes] = useState<AttemptRes | null>(null);

  const submit = useMutation({
    mutationFn: () => {
      const ids = (only ?? q.data!.quiz.questions.map((x) => x.id));
      const body: Record<string, unknown> = {};
      for (const k of ids) body[k] = answers[k] ?? null; // unanswered counts as wrong
      return api<AttemptRes>(`/quizzes/${id}/attempts`, { body: { answers: body, selfGrades: self } });
    },
    onSuccess: (r) => { setRes(r); void qc.invalidateQueries({ queryKey: ['quiz', id] }); void qc.invalidateQueries({ queryKey: ['quizzes'] }); void qc.invalidateQueries({ queryKey: ['dashboard'] }); },
    onError: (e) => toast(errMsg(e), 'error'),
  });

  if (q.isLoading) return <DocumentSkeleton form />;
  if (!q.data) return <p role="alert" className="text-danger">{errMsg(q.error)}</p>;
  const { quiz, attempts } = q.data;
  const questions = only ? quiz.questions.filter((x) => only.includes(x.id)) : quiz.questions;
  const byId = new Map(res?.results.map((r) => [r.id, r]));

  const reset = (ids: string[] | null) => { setOnly(ids); setAnswers({}); setSelf({}); setRes(null); window.scrollTo({ top: 0 }); };
  const optLetter = (i: number) => String.fromCharCode(65 + i);
  const fmtExpected = (qq: QuizQ, e: unknown) => (Array.isArray(e) ? e.map((i) => `${optLetter(i)}. ${qq.options?.[i] ?? ''}`).join(' ; ') : typeof e === 'boolean' ? (e ? 'Vrai' : 'Faux') : String(e));

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title={quiz.title} sub={only ? `Reprise des ${questions.length} question(s) ratée(s)` : `${quiz.questions.length} questions · ${attempts.length} tentative(s)`} actions={<Link to={`/recordings/${quiz.recordingIds[0]}?tab=quiz`}><Button size="sm">Retour</Button></Link>} />

      {res && (
        <div role="status" className="mb-8 rounded-xl border border-line bg-surface p-5">
          <p className="text-3xl font-semibold tabular-nums">{res.attempt.score} / {res.attempt.total}</p>
          <p className="mt-1 text-sm text-muted">{Math.round((res.attempt.score / res.attempt.total) * 100)} % de bonnes réponses</p>
          {res.weakTopics.length > 0 && <p className="mt-3 text-sm"><span className="font-medium">Notions à retravailler :</span> {res.weakTopics.map((w) => `${w.topic} (${w.misses})`).join(', ')}</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            {res.results.some((r) => !r.correct) && <Button variant="primary" onClick={() => reset(res.results.filter((r) => !r.correct).map((r) => r.id))}><RotateCcw className="size-4" />Refaire les questions ratées</Button>}
            <Button onClick={() => reset(null)}>Tout recommencer</Button>
          </div>
        </div>
      )}

      <ol className="space-y-8">
        {questions.map((qq, n) => {
          const r = byId.get(qq.id);
          const set = (v: unknown) => !res && setAnswers((a) => ({ ...a, [qq.id]: v }));
          const cur = answers[qq.id];
          return (
            <li key={qq.id}>
              <fieldset disabled={Boolean(res)}>
                <legend className="mb-3 text-[15px] font-medium"><span className="mr-2 text-muted">{n + 1}.</span>{qq.question}</legend>
                {(qq.type === 'mcq_single' || qq.type === 'mcq_multi') && (
                  <div className="space-y-1.5">
                    {qq.options?.map((o, i) => {
                      const checked = qq.type === 'mcq_single' ? cur === i || (Array.isArray(cur) && cur[0] === i) : Array.isArray(cur) && cur.includes(i);
                      const isExpected = r && Array.isArray(r.expected) && (r.expected as number[]).includes(i);
                      return (
                        <label key={i} className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-sm ${isExpected ? 'border-ok bg-ok/5' : checked ? 'border-accent bg-accent-soft' : 'border-line hover:bg-sunken'}`}>
                          <input type={qq.type === 'mcq_single' ? 'radio' : 'checkbox'} name={qq.id} checked={checked} className="mt-0.5 accent-[var(--accent)]"
                            onChange={() => qq.type === 'mcq_single' ? set([i]) : set(Array.isArray(cur) ? (cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i]) : [i])} />
                          <span><span className="mr-1.5 font-medium text-muted">{optLetter(i)}.</span>{o}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
                {qq.type === 'true_false' && (
                  <div className="flex gap-2">{[true, false].map((v) => <label key={String(v)} className={`flex-1 cursor-pointer rounded-lg border px-3 py-2 text-center text-sm ${cur === v ? 'border-accent bg-accent-soft' : 'border-line hover:bg-sunken'} ${r && r.expected === v ? 'border-ok bg-ok/5' : ''}`}><input type="radio" className="sr-only" name={qq.id} checked={cur === v} onChange={() => set(v)} />{v ? 'Vrai' : 'Faux'}</label>)}</div>
                )}
                {(qq.type === 'cloze' || qq.type === 'open') && (
                  <Input value={typeof cur === 'string' ? cur : ''} onChange={(e) => set(e.target.value)} placeholder={qq.type === 'cloze' ? 'Mot manquant' : 'Votre réponse'} aria-label="Réponse" />
                )}
              </fieldset>
              {r && (
                <div className={`mt-3 rounded-lg border p-3 text-sm ${r.correct ? 'border-ok/40 bg-ok/5' : 'border-danger/40 bg-danger/5'}`}>
                  <p className="flex items-center gap-1.5 font-medium">{r.correct ? <><Check className="size-4 text-ok" />Correct</> : <><X className="size-4 text-danger" />Incorrect</>}</p>
                  {(!r.correct || qq.type === 'open') && <p className="mt-1">Réponse attendue : <span className="font-medium">{fmtExpected(qq, r.expected)}</span></p>}
                  {r.explanation && <p className="mt-1 text-muted">{r.explanation}</p>}
                  {r.sourceRef !== null && <Link className="mt-1 inline-block text-xs text-accent underline" to={`/recordings/${quiz.recordingIds[0]}?tab=transcript&t=${Math.floor(r.sourceRef)}`}>Voir le passage ({fmtPos(r.sourceRef, quiz.params?.sourceKind === 'page')})</Link>}
                </div>
              )}
              {qq.type === 'open' && !res && cur ? (
                <label className="mt-2 flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={Boolean(self[qq.id])} onChange={(e) => setSelf((s) => ({ ...s, [qq.id]: e.target.checked }))} className="accent-[var(--accent)]" />Ma réponse est correcte (auto-évaluation : les questions ouvertes ne sont pas corrigées automatiquement)</label>
              ) : null}
            </li>
          );
        })}
      </ol>
      {!res && <div className="mt-8"><Button variant="primary" loading={submit.isPending} onClick={() => submit.mutate()}>Corriger</Button></div>}

      {attempts.length > 0 && (
        <section className="mt-12" aria-label="Historique">
          <h2 className="mb-2 text-sm font-semibold">Historique des tentatives</h2>
          <ul className="divide-y divide-line rounded-lg border border-line bg-surface text-sm">{attempts.map((a) => <li key={a.id} className="flex justify-between px-4 py-2"><span className="text-muted">{fmtDate(a.createdAt)}</span><span className="font-medium tabular-nums">{a.score} / {a.total}</span></li>)}</ul>
        </section>
      )}
    </div>
  );
}
