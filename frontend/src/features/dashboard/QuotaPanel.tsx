import { QuotaSkeleton } from '../../components/LoadingSkeletons';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../services/api';
import type { QuotaModel, QuotaOverview, QuotaReported } from '../../services/types';
import { fmtHour, fmtIn } from '../../hooks/core';
import { Badge } from '../../components/ui';

const unit = (key: string, n: number) => {
  if (!key.startsWith('audio')) return n.toLocaleString('fr-FR');
  const minutes = Math.floor(Math.max(0, n) / 60);
  if (n > 0 && minutes === 0) return '< 1 min';
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`;
};
const quotaLabel = (label: string) => label.replace(/Audio \/ (heure|jour) \(s\)/g, 'Audio / $1');

function ProviderFigures({ r, audio }: { r: QuotaReported | null | undefined; audio: boolean }) {
  return <div className="mt-2 border-t border-line pt-2 text-xs text-muted">
    {r ? <>
      <p className="font-medium text-ink">Mesuré par Groq · dernière réponse à {fmtHour(r.observedAt)}</p>
      {r.remainingRequestsDay !== null && <p>Requêtes / jour restantes : {r.remainingRequestsDay.toLocaleString('fr-FR')} / {r.limitRequestsDay?.toLocaleString('fr-FR') ?? 'limite non fournie'}</p>}
      {r.remainingTokensMinute !== null && <p>Jetons / minute restants : {r.remainingTokensMinute.toLocaleString('fr-FR')} / {r.limitTokensMinute?.toLocaleString('fr-FR') ?? 'limite non fournie'}</p>}
      {r.lastLimitHit && <p>Dernière limite signalée : {r.lastLimitHit}{r.lastLimitAt ? ` (${fmtHour(r.lastLimitAt)})` : ''}</p>}
      {r.blockedUntil && <p className="text-warn">Attente demandée par Groq jusqu’à {fmtHour(r.blockedUntil)}</p>}
      {r.lastError && <details className="mt-1"><summary className="cursor-pointer">Dernier message de Groq</summary><p className="mt-1 break-words font-mono text-[11px]">{r.lastError}</p></details>}
    </> : <p>Aucune mesure Groq attribuable à cette clé pour l’instant ; elle sera disponible après sa prochaine réponse.</p>}
    {audio && <p className="mt-1">Le solde audio n’est pas fourni par les en-têtes Groq enregistrés : les durées ci-dessus restent des estimations locales.</p>}
  </div>;
}

function ModelRow({ m, margin }: { m: QuotaModel; margin: number }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[13px] font-medium">{m.model}</span>
        <Badge tone={m.role === 'primary' ? 'accent' : 'neutral'}>{m.role === 'primary' ? 'Principal' : 'Repli'}</Badge>
        {m.availableNow ? <Badge tone="ok">Disponible</Badge> : <Badge tone="warn">Saturé{m.limiting ? ` : ${quotaLabel(m.limiting)}` : ''}{m.nextAvailableAt ? ` · reprise ${fmtIn(m.nextAvailableAt)} (${fmtHour(m.nextAvailableAt)})` : ''}</Badge>}
      </div>
      {(m.keyCount ?? 1) > 1 && <p className="mt-2 text-xs text-muted">Capacité estimée sur {m.keyCount} clés ; consommation et mesures Groq détaillées par clé ci-dessous.</p>}
      <p className="mt-2 text-xs text-muted">Disponibilité calculée localement avec une marge de sécurité de {Math.round(margin * 100)} %. Le quota restant jusqu’à la limite inclut cette réserve.</p>
      <ul className="mt-3 space-y-2.5">
        {m.windows.map((w) => {
          const pct = Math.min(100, (w.used / Math.max(1, w.limit)) * 100);
          const over = w.used >= w.safeLimit;
          return (
            <li key={w.key} className="text-xs">
              <div className="mb-1 flex justify-between gap-2">
                <span>{quotaLabel(w.label)} <span className="text-muted">· estimé</span></span>
                <span className="tabular-nums text-muted">{unit(w.key, w.used)} / {unit(w.key, w.limit)} · reste {unit(w.key, w.remaining)} · avant marge {unit(w.key, Math.max(0, w.safeLimit - w.used))}{w.resetsAt ? ` · libère ${fmtIn(w.resetsAt)}` : ''}</span>
              </div>
              <div className="relative h-1.5 rounded-full bg-sunken" role="meter" aria-label={quotaLabel(w.label)} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                <div className={`h-full rounded-full ${over ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
                <span className="absolute top-[-2px] h-2.5 w-px bg-ink/50" style={{ left: `${margin * 100}%` }} title={`Marge de sécurité : ${Math.round(margin * 100)} %`} />
              </div>
            </li>
          );
        })}
      </ul>
      {(m.perKey?.length ?? 0) > 1 && (
        <details className="mt-3 text-xs">
          <summary className="cursor-pointer font-medium">Détail par clé ({m.perKey!.length})</summary>
          <ul className="mt-2 space-y-2">
            {m.perKey!.map((k) => (
              <li key={k.label} className="rounded-md bg-sunken px-2.5 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{k.label}</span>
                  {k.invalid ? <Badge tone="danger">Refusée par le fournisseur</Badge> : k.availableNow ? <Badge tone="ok">Disponible</Badge> : <Badge tone="warn">Saturée{k.nextAvailableAt ? ` · reprise ${fmtIn(k.nextAvailableAt)}` : ''}</Badge>}
                </div>
                {k.limiting && <p className="mt-1 text-warn">Motif de l’attente : {quotaLabel(k.limiting)}</p>}
                <p className="mt-2 font-medium text-muted">Estimation locale</p>
                <ul className="mt-1 space-y-1 tabular-nums text-muted">{k.windows.map((w) => <li key={w.key}>{quotaLabel(w.label)} : {unit(w.key, w.used)} / {unit(w.key, w.limit)} · avant marge {unit(w.key, Math.max(0, w.safeLimit - w.used))}</li>)}</ul>
                <ProviderFigures r={k.reported} audio={m.kind === 'transcription'} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {(m.keyCount ?? 1) === 1 && <ProviderFigures r={m.perKey?.[0]?.reported} audio={m.kind === 'transcription'} />}
    </div>
  );
}

/** Shared AI quotas: estimated (from our usage log) vs measured (reported by the provider), plus the queue state. */
export function QuotaPanel() {
  const q = useQuery({ queryKey: ['ai-quotas'], queryFn: () => api<QuotaOverview>('/ai/quotas'), refetchInterval: 15_000 });
  if (q.isLoading || !q.data) return <QuotaSkeleton />;
  const d = q.data;
  const tr = d.models.filter((m) => m.kind === 'transcription');
  const llm = d.models.filter((m) => m.kind === 'llm');
  return (
    <div data-tour="ai-quotas" className="space-y-5">
      <p className="text-sm text-muted">
        Quotas partagés par tous les utilisateurs{(d.keys?.count ?? 1) > 1 ? ` — rotation sur ${d.keys!.count} clés` : ''}. Marge de sécurité : {Math.round(d.margin * 100)} % des limites (repère sur chaque barre). Audio découpé par {Math.round(d.segmentSeconds / 60)} min.
        {' '}File : {d.queue.running} en traitement, {d.queue.queued} en attente, {d.queue.waitingQuota} en pause quota{d.queue.nextResumeAt ? ` (prochaine reprise ${fmtIn(d.queue.nextResumeAt)})` : ''}.
      </p>
      <section><h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Transcription</h3><div className="grid gap-3 lg:grid-cols-2">{tr.map((m) => <ModelRow key={m.model} m={m} margin={d.margin} />)}</div></section>
      <section><h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Génération (comptes rendus, quiz, chat)</h3><div className="grid gap-3 lg:grid-cols-2">{llm.map((m) => <ModelRow key={m.model} m={m} margin={d.margin} />)}</div></section>
    </div>
  );
}
