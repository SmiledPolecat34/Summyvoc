import { useQuery } from '@tanstack/react-query';
import { api } from '../../services/api';
import type { QuotaModel, QuotaOverview } from '../../services/types';
import { fmtHour, fmtIn } from '../../hooks/core';
import { Badge, Skeleton } from '../../components/ui';

const unit = (key: string, n: number) => (key.startsWith('audio') ? `${Math.round(n / 60)} min` : n.toLocaleString('fr-FR'));

function ModelRow({ m, margin }: { m: QuotaModel; margin: number }) {
  const r = m.reported;
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[13px] font-medium">{m.model}</span>
        <Badge tone={m.role === 'primary' ? 'accent' : 'neutral'}>{m.role === 'primary' ? 'Principal' : 'Repli'}</Badge>
        {m.availableNow ? <Badge tone="ok">Disponible</Badge> : <Badge tone="warn">Saturé{m.limiting ? ` : ${m.limiting}` : ''}{m.nextAvailableAt ? ` · reprise ${fmtIn(m.nextAvailableAt)} (${fmtHour(m.nextAvailableAt)})` : ''}</Badge>}
      </div>
      <ul className="mt-3 space-y-2.5">
        {m.windows.map((w) => {
          const pct = Math.min(100, (w.used / Math.max(1, w.limit)) * 100);
          const over = w.used >= w.safeLimit;
          return (
            <li key={w.key} className="text-xs">
              <div className="mb-1 flex justify-between gap-2">
                <span>{w.label} <span className="text-muted">· estimé</span></span>
                <span className="tabular-nums text-muted">{unit(w.key, w.used)} / {unit(w.key, w.limit)} · reste {unit(w.key, w.remaining)}{w.resetsAt ? ` · libère ${fmtIn(w.resetsAt)}` : ''}</span>
              </div>
              <div className="relative h-1.5 rounded-full bg-sunken" role="meter" aria-label={w.label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                <div className={`h-full rounded-full ${over ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
                <span className="absolute top-[-2px] h-2.5 w-px bg-ink/50" style={{ left: `${margin * 100}%` }} title={`Marge de sécurité : ${Math.round(margin * 100)} %`} />
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 border-t border-line pt-2.5 text-xs">
        {r ? (
          <p className="text-muted">
            <span className="font-medium text-ink">Mesuré par le fournisseur</span> ({fmtHour(r.observedAt)}) :
            {r.remainingRequestsDay !== null && <> requêtes/jour {r.remainingRequestsDay}/{r.limitRequestsDay}</>}
            {r.remainingTokensMinute !== null && <> · jetons/min {r.remainingTokensMinute}/{r.limitTokensMinute}</>}
            {r.lastLimitHit && <> · dernière limite atteinte : <span className="text-warn">{r.lastLimitHit}</span>{r.lastLimitAt ? ` (${fmtHour(r.lastLimitAt)})` : ''}</>}
            {r.blockedUntil && <> · bloqué jusqu’à {fmtHour(r.blockedUntil)}</>}
          </p>
        ) : <p className="text-muted">Aucune valeur mesurée pour l’instant : seules les estimations ci-dessus sont disponibles (elles ignorent l’usage de la même clé hors Summyvoc).</p>}
        {r?.lastError && <details className="mt-1 text-muted"><summary className="cursor-pointer">Dernier message du fournisseur</summary><p className="mt-1 break-words font-mono text-[11px]">{r.lastError}</p></details>}
      </div>
    </div>
  );
}

/** Shared AI quotas: estimated (from our usage log) vs measured (reported by the provider), plus the queue state. */
export function QuotaPanel() {
  const q = useQuery({ queryKey: ['ai-quotas'], queryFn: () => api<QuotaOverview>('/ai/quotas'), refetchInterval: 15_000 });
  if (q.isLoading || !q.data) return <Skeleton className="h-40 w-full" />;
  const d = q.data;
  const tr = d.models.filter((m) => m.kind === 'transcription');
  const llm = d.models.filter((m) => m.kind === 'llm');
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        Quotas partagés par tous les utilisateurs. Marge de sécurité : {Math.round(d.margin * 100)} % des limites (repère sur chaque barre). Audio découpé par {Math.round(d.segmentSeconds / 60)} min.
        {' '}File : {d.queue.running} en traitement, {d.queue.queued} en attente, {d.queue.waitingQuota} en pause quota{d.queue.nextResumeAt ? ` (prochaine reprise ${fmtIn(d.queue.nextResumeAt)})` : ''}.
      </p>
      <section><h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Transcription</h3><div className="grid gap-3 lg:grid-cols-2">{tr.map((m) => <ModelRow key={m.model} m={m} margin={d.margin} />)}</div></section>
      <section><h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Génération (comptes rendus, quiz, chat)</h3><div className="grid gap-3 lg:grid-cols-2">{llm.map((m) => <ModelRow key={m.model} m={m} margin={d.margin} />)}</div></section>
    </div>
  );
}
