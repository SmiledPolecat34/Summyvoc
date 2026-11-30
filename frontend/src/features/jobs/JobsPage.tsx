import { ListSkeleton } from '../../components/LoadingSkeletons';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Activity } from 'lucide-react';
import { api } from '../../services/api';
import { fmtDate, fmtIn } from '../../hooks/core';
import { EmptyState, PageHeader, ProgressMini, StatusBadge } from '../../components/ui';
import { JOB_LABEL, JobDetail, jobStep, type JobRow } from './JobDetail';

/** One clickable row, shared by the dashboard and the Traitements page. */
export function JobItem({ j, onOpen }: { j: JobRow; onOpen: (id: string) => void }) {
  const active = ['QUEUED', 'RUNNING', 'WAITING_QUOTA'].includes(j.status);
  return (
    <li>
      <button onClick={() => onOpen(j.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-sunken" aria-label={`Voir le détail : ${JOB_LABEL[j.type] ?? j.type}`}>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{JOB_LABEL[j.type] ?? j.type}{j.recording ? <span className="font-normal text-muted"> · {j.recording.title}</span> : null}</span>
          <span className="block truncate text-xs text-muted">
            {j.status === 'WAITING_QUOTA' ? `Quota atteint, reprise ${fmtIn(j.runAfter)}` : j.status === 'FAILED' ? (j.error ?? 'Échec') : j.status === 'COMPLETED' ? `Terminé ${j.createdAt ? `· ${fmtDate(j.createdAt)}` : ''}` : jobStep(j)}
          </span>
          {active && <span className="mt-1.5 block max-w-xs"><ProgressMini value={j.progress} /></span>}
        </span>
        {active && <span className="text-xs tabular-nums text-muted">{j.progress} %</span>}
        <StatusBadge status={j.status} />
        <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
      </button>
    </li>
  );
}

export default function JobsPage() {
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['jobs', 'all'],
    queryFn: () => api<{ jobs: JobRow[] }>('/jobs?limit=50').then((r) => r.jobs),
    refetchInterval: (s) => (s.state.data?.some((j) => ['QUEUED', 'RUNNING', 'WAITING_QUOTA'].includes(j.status)) ? 2000 : 10_000),
  });
  return (
    <>
      <PageHeader title="Traitements" sub="Transcriptions, générations et exports. Cliquez sur un traitement pour voir où il en est, en direct." />
      {q.isLoading ? <ListSkeleton kind="jobs" /> : q.data?.length === 0 ? (
        <EmptyState icon={<Activity />} title="Aucun traitement">Les transcriptions et générations lancées apparaîtront ici.</EmptyState>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">{q.data?.map((j) => <JobItem key={j.id} j={j} onOpen={setOpen} />)}</ul>
      )}
      <JobDetail jobId={open} onClose={() => setOpen(null)} />
    </>
  );
}
