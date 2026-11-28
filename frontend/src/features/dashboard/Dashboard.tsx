import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowRight, Mic, Plug, Star, Upload } from 'lucide-react';
import { api } from '../../services/api';
import type { Job, Quota, Recording } from '../../services/types';
import { fmtDate, fmtDuration, fmtIn, useAuth } from '../../hooks/core';
import { QuotaPanel } from './QuotaPanel';
import { Badge, Button, EmptyState, PageHeader, Skeleton, StatusBadge } from '../../components/ui';

interface Dash {
  counts: { recordings: number; totalSeconds: number; summaries: number; studySheets: number; quizzes: number; flashcards: number };
  learning: { attempts: number; accuracy: number | null; flashcardsDue: number };
  recent: Recording[]; favorites: Recording[]; jobs: (Job & { recordingId: string })[];
  integrations: { provider: string; workspaceName: string | null; status: string }[]; quota: Quota;
}

const Stat = ({ label, value, hint }: { label: string; value: string | number; hint?: string }) => (
  <div className="py-1">
    <dt className="text-xs text-muted">{label}</dt>
    <dd className="mt-0.5 text-2xl font-semibold tabular-nums tracking-tight">{value}</dd>
    {hint && <p className="text-xs text-muted">{hint}</p>}
  </div>
);

const JOB_LABEL: Record<string, string> = { TRANSCRIBE: 'Transcription', GENERATE_DOCUMENT: 'Génération de document', GENERATE_QUIZ: 'Génération du quiz', GENERATE_FLASHCARDS: 'Génération des flashcards', NOTION_EXPORT: 'Export Notion' };

export default function Dashboard() {
  const { me } = useAuth();
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api<Dash>('/dashboard'), refetchInterval: (s) => (s.state.data?.jobs.some((j) => j.status !== 'FAILED') ? 4000 : false) });
  const d = q.data;

  return (
    <>
      <PageHeader title={`Bonjour ${me?.user.name.split(' ')[0] ?? ''}`} sub="Votre activité en un coup d’œil." actions={<><Link to="/import"><Button><Upload className="size-4" />Importer</Button></Link><Link to="/record"><Button variant="primary"><Mic className="size-4" />Enregistrer</Button></Link></>} />
      {q.isLoading || !d ? (
        <div className="space-y-4"><Skeleton className="h-16 w-full" /><Skeleton className="h-48 w-full" /></div>
      ) : (
        <div className="space-y-10">
          <dl className="grid grid-cols-2 gap-x-8 gap-y-4 border-b border-line pb-8 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Enregistrements" value={d.counts.recordings} />
            <Stat label="Durée transcrite" value={fmtDuration(d.counts.totalSeconds)} />
            <Stat label="Comptes rendus" value={d.counts.summaries} />
            <Stat label="Fiches" value={d.counts.studySheets} />
            <Stat label="Quiz" value={d.counts.quizzes} hint={d.learning.accuracy === null ? 'Aucune tentative' : `${Math.round(d.learning.accuracy * 100)} % de réussite`} />
            <Stat label="Flashcards" value={d.counts.flashcards} hint={`${d.learning.flashcardsDue} à réviser`} />
          </dl>

          {d.jobs.length > 0 && (
            <section aria-label="Traitements">
              <h2 className="mb-3 text-sm font-semibold">Traitements</h2>
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                {d.jobs.map((j) => (
                  <li key={j.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <span className="flex-1">{JOB_LABEL[j.type] ?? j.type}</span>
                    {j.status === 'FAILED' ? <span className="max-w-xs truncate text-xs text-danger">{j.error}</span> : j.status === 'WAITING_QUOTA' ? <span className="text-xs text-warn">reprise {fmtIn(j.runAfter)}</span> : <span className="text-xs text-muted">{j.progress} %</span>}
                    <StatusBadge status={j.status} />
                    {j.recordingId && <Link className="text-accent" to={`/recordings/${j.recordingId}`} aria-label="Ouvrir"><ArrowRight className="size-4" /></Link>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-label="Récents">
            <div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">Récents</h2><Link to="/recordings" className="text-xs text-accent">Tout voir</Link></div>
            {d.recent.length === 0 ? (
              <EmptyState icon={<Mic />} title="Aucun enregistrement" action={<Link to="/record"><Button variant="primary">Premier enregistrement</Button></Link>}>Enregistrez une réunion, un cours, ou importez un fichier audio ou vidéo.</EmptyState>
            ) : (
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                {d.recent.map((r) => (
                  <li key={r.id}>
                    <Link to={`/recordings/${r.id}`} className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-sunken">
                      {r.favorite && <Star className="size-3.5 fill-current text-warn" aria-label="Favori" />}
                      <span className="min-w-0 flex-1 truncate font-medium">{r.title}</span>
                      <span className="hidden text-xs text-muted sm:inline">{fmtDuration(r.durationSec)}</span>
                      <span className="text-xs text-muted">{fmtDate(r.createdAt)}</span>
                      <StatusBadge status={r.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Quotas du service d’IA"><h2 className="mb-3 text-sm font-semibold">Quotas du service d’IA</h2><QuotaPanel /></section>

          <div className="grid gap-10 md:grid-cols-2">
            <section aria-label="Favoris">
              <h2 className="mb-3 text-sm font-semibold">Favoris</h2>
              {d.favorites.length === 0 ? <p className="text-sm text-muted">Marquez un enregistrement d’une étoile pour le retrouver ici.</p> : (
                <ul className="space-y-1">{d.favorites.map((r) => <li key={r.id}><Link to={`/recordings/${r.id}`} className="block truncate rounded-md px-2 py-1.5 text-sm hover:bg-sunken">{r.title}</Link></li>)}</ul>
              )}
            </section>
            <section aria-label="Intégrations et quotas">
              <h2 className="mb-3 text-sm font-semibold">Intégrations</h2>
              {d.integrations.length === 0 ? <p className="flex items-center gap-2 text-sm text-muted"><Plug className="size-4" />Aucune intégration connectée. <Link to="/integrations" className="text-accent">Configurer</Link></p> : d.integrations.map((i) => <p key={i.provider} className="text-sm"><Badge tone="ok">Connecté</Badge> <span className="ml-1 capitalize">{i.provider}</span> <span className="text-muted">{i.workspaceName}</span></p>)}
              <h2 className="mb-2 mt-6 text-sm font-semibold">Votre allocation du jour</h2>
              <p className="text-sm text-muted">Transcription : {Math.round(d.quota.used.audioMinutes)} / {d.quota.limits.dailyAudioMinutes} min · Requêtes IA : {d.quota.used.llmRequests} / {d.quota.limits.dailyLlmRequests}</p>
            </section>
          </div>
        </div>
      )}
    </>
  );
}
