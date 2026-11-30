import type { ReactNode } from 'react';
import { Skeleton } from './ui';

function Loading({ children, label = 'Chargement en cours' }: { children: ReactNode; label?: string }) {
  return <div role="status" aria-label={label} className="min-w-0 max-w-full" aria-busy="true"><span className="sr-only">{label}</span><div aria-hidden="true">{children}</div></div>;
}

export function ListSkeleton({ rows = 4, kind = 'recordings' }: { rows?: number; kind?: 'recordings' | 'folders' | 'jobs' | 'sources' | 'search' | 'users' }) {
  return <Loading label="Chargement de la liste"><div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">{Array.from({ length: rows }, (_, i) => <div key={i} className="flex min-w-0 items-center gap-3 p-3 sm:p-4">
    <Skeleton className={kind === 'sources' ? 'size-4 shrink-0' : 'size-9 shrink-0'} />
    <div className="min-w-0 flex-1 space-y-2"><Skeleton className={`${i % 2 ? 'w-2/3' : 'w-1/2'} max-w-80`} /><div className="flex gap-2"><Skeleton className="h-3 w-20" /><Skeleton className="h-3 w-16" />{kind === 'recordings' && <Skeleton className="hidden h-3 w-16 sm:block" />}</div>{kind === 'jobs' && <Skeleton className="h-1.5 w-full" />}</div>
    {kind !== 'sources' && <Skeleton className="h-5 w-12 shrink-0 sm:w-16" />}
  </div>)}</div></Loading>;
}

export function DocumentSkeleton({ form = false }: { form?: boolean }) {
  return <Loading label="Chargement du document"><div className="space-y-5">{form && <><div className="grid gap-4 sm:grid-cols-2">{[0, 1, 2, 3].map((i) => <div key={i} className="space-y-2"><Skeleton className="h-3 w-28" /><Skeleton className="h-9 w-full" /></div>)}</div><Skeleton className="h-20 w-full" /><Skeleton className="h-9 w-44" /></>}
    <div className="space-y-4 rounded-xl border border-line bg-surface p-4 sm:p-6"><Skeleton className="h-6 w-2/3" />{[0, 1, 2].map((i) => <div key={i} className="space-y-2.5"><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-full" /><Skeleton className={i % 2 ? 'h-4 w-2/3' : 'h-4 w-4/5'} /></div>)}</div>
  </div></Loading>;
}

export function ChatSkeleton() {
  return <Loading label="Chargement des messages"><div className="mx-auto max-w-4xl space-y-5"><div className="ml-auto w-2/3 space-y-2 rounded-2xl bg-accent-soft p-4"><Skeleton className="h-3 w-12" /><Skeleton className="w-full" /></div><div className="space-y-4 rounded-2xl border border-line bg-sunken p-4 sm:p-5"><div className="flex items-center gap-2"><Skeleton className="size-5" /><Skeleton className="h-3 w-12" /></div>{[0, 1, 2].map((i) => <div key={i} className="space-y-2"><Skeleton className="w-full" /><Skeleton className="w-4/5" /></div>)}</div></div></Loading>;
}

export function CardsSkeleton({ count = 2 }: { count?: number }) {
  return <Loading><div className={`grid gap-4 ${count === 1 ? 'max-w-xl' : 'sm:grid-cols-2'}`}>{Array.from({ length: count }, (_, i) => <div key={i} className="space-y-4 rounded-xl border border-line bg-surface p-5"><div className="flex items-center gap-3"><Skeleton className="size-8" /><Skeleton className="w-1/2" /></div><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-3/4" /><Skeleton className="h-9 w-28" /></div>)}</div></Loading>;
}

export function DashboardSkeleton() {
  return <Loading label="Chargement de votre activité"><div className="space-y-8"><div className="grid grid-cols-2 gap-5 border-b border-line pb-8 sm:grid-cols-3 lg:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <div key={i} className="space-y-2"><Skeleton className="h-3 w-20 max-w-full" /><Skeleton className="h-7 w-14" /></div>)}</div><Skeleton className="w-28" /><ListSkeleton rows={3} /><div className="grid gap-6 sm:grid-cols-2"><ListSkeleton rows={2} /><ListSkeleton rows={2} /></div><QuotaSkeleton /></div></Loading>;
}

export function StorageSkeleton() {
  return <Loading label="Chargement du stockage"><div className="space-y-6"><div className="space-y-5 rounded-xl border border-line bg-surface p-5"><div className="flex justify-between gap-4"><div className="space-y-2"><Skeleton className="h-8 w-28" /><Skeleton className="h-3 w-32" /></div><div className="space-y-2"><Skeleton className="h-6 w-24" /><Skeleton className="h-3 w-24" /></div></div><Skeleton className="h-3 w-full" /><div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-4 w-full" />)}</div></div><Skeleton className="h-5 w-44" /><ListSkeleton rows={3} /></div></Loading>;
}

export function QuotaSkeleton() {
  return <Loading label="Chargement des quotas"><div className="grid gap-3 sm:grid-cols-2">{[0, 1].map((i) => <div key={i} className="space-y-5 rounded-xl border border-line bg-surface p-4"><Skeleton className="w-2/3" />{[0, 1, 2, 3].map((j) => <div key={j} className="space-y-2"><div className="flex justify-between"><Skeleton className="h-3 w-1/3" /><Skeleton className="h-3 w-1/4" /></div><Skeleton className="h-1.5 w-full" /></div>)}</div>)}</div></Loading>;
}

export function RecordingSkeleton() {
  return <Loading label="Chargement de l’enregistrement"><div className="space-y-5"><Skeleton className="h-7 w-2/3 max-w-96" /><div className="flex gap-3"><Skeleton className="h-3 w-24" /><Skeleton className="h-3 w-20" /></div><div className="flex flex-wrap gap-3 border-b border-line pb-3">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-7 w-20" />)}</div><DocumentSkeleton /></div></Loading>;
}

export function PageSkeleton({ path }: { path: string }) {
  if (path.startsWith('/chat')) return <div className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)] gap-3 lg:grid-cols-[13rem_minmax(0,1fr)]"><div className="hidden lg:block"><ListSkeleton rows={5} /></div><div className="flex min-h-0 flex-col rounded-2xl border border-line bg-surface p-4"><Skeleton className="mb-6 h-9 w-40" /><div className="min-h-0 flex-1 overflow-hidden"><ChatSkeleton /></div><Skeleton className="mt-5 h-14 w-full shrink-0" /></div></div>;
  if (/^\/recordings\//.test(path)) return <RecordingSkeleton />;
  const header = <div className="mb-6 space-y-2"><Skeleton className="h-7 w-44 max-w-full" /><Skeleton className="h-4 w-64 max-w-full" /></div>;
  return <div className="min-w-0">{header}{path === '/' ? <DashboardSkeleton /> : path === '/storage' ? <StorageSkeleton /> : path === '/folders' ? <ListSkeleton kind="folders" /> : path === '/jobs' ? <ListSkeleton kind="jobs" /> : /recordings|favorites|summaries|study-sheets|admin/.test(path) ? <><Skeleton className="mb-4 h-9 w-80 max-w-full" /><ListSkeleton /></> : /study|integrations/.test(path) ? <CardsSkeleton /> : <DocumentSkeleton form />}</div>;
}
