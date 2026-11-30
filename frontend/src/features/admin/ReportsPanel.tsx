import { ListSkeleton, CardsSkeleton } from '../../components/LoadingSkeletons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { REPORT_TYPE_LABELS, type ReportType } from '@summyvoc/shared';
import { api } from '../../services/api';
import { errMsg, fmtDate, useToast } from '../../hooks/core';
import { Badge, Button } from '../../components/ui';
import { CopyText } from '../../components/CopyText';

interface AdminReport {
  id: string; type: ReportType; message: string; userAgent: string; emailStatus: 'PENDING' | 'SENT' | 'FAILED' | 'NOT_CONFIGURED'; emailError: string | null;
  createdAt: string; user: { name: string; email: string };
}

const STATUS: Record<AdminReport['emailStatus'], { tone: 'ok' | 'warn' | 'danger' | 'neutral'; label: string }> = {
  SENT: { tone: 'ok', label: 'E-mail envoyé' },
  FAILED: { tone: 'danger', label: 'E-mail échoué' },
  NOT_CONFIGURED: { tone: 'warn', label: 'E-mail non configuré' },
  PENDING: { tone: 'neutral', label: 'En attente' },
};

interface MailState { configured: boolean; hasKey: boolean; hasRecipient: boolean; to: string | null; from: string; usesTestSender: boolean }

/** Service d'e-mail : état, aide à la configuration pas à pas et envoi d'un message de test. */
export function EmailStatusCard() {
  const toast = useToast();
  const q = useQuery({ queryKey: ['admin-email'], queryFn: () => api<MailState>('/admin/email') });
  const test = useMutation({
    mutationFn: () => api<{ ok: boolean; error?: string }>('/admin/email/test', { body: {} }),
    onSuccess: (r) => toast(r.ok ? 'E-mail de test envoyé : vérifiez votre boîte de réception (et les spams)' : (r.error ?? 'Envoi impossible'), r.ok ? 'ok' : 'error'),
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const m = q.data;
  if (q.isError) return null; // l'état est une aide : son absence ne doit pas gêner la liste des signalements
  if (q.isLoading || !m) return <CardsSkeleton />;
  return (
    <div className="mb-4 rounded-lg border border-line bg-surface p-4 text-sm" aria-label="Service e-mail">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Service e-mail</span>
        <Badge tone={m.configured ? 'ok' : 'warn'}>{m.configured ? 'Configuré' : 'Non configuré'}</Badge>
        {m.configured && <span className="text-xs text-muted">Les signalements sont envoyés à {m.to}</span>}
        <Button size="sm" className="ml-auto" disabled={!m.configured} loading={test.isPending} onClick={() => test.mutate()}>Envoyer un e-mail de test</Button>
      </div>
      {m.configured && m.usesTestSender && <p className="mt-2 text-xs text-muted">Expéditeur de test Resend : l’envoi ne fonctionne que vers l’adresse du compte Resend. Pour écrire à une autre adresse, vérifiez un domaine dans Resend puis changez <code>REPORT_FROM_EMAIL</code>.</p>}
      {!m.configured && (
        <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-muted">
          <li>Créez un compte gratuit sur <b className="text-ink">resend.com</b> avec l’adresse qui doit recevoir les messages.</li>
          <li>Menu <b className="text-ink">API Keys</b> → <b className="text-ink">Create API Key</b> (droit « Sending access »), puis copiez la clé <code>re_…</code>.</li>
          <li>Sur Render (<b className="text-ink">Environment</b>), ajoutez <code>RESEND_API_KEY</code>{m.hasKey ? ' (déjà présente)' : ''} et <code>REPORT_TO_EMAIL</code>{m.hasRecipient ? ' (déjà présente)' : ''} : la même adresse que le compte Resend.</li>
          <li>Redéployez, revenez ici et cliquez sur « Envoyer un e-mail de test », puis sur « Renvoyer l’e-mail » pour les signalements en attente.</li>
        </ol>
      )}
    </div>
  );
}

/** Signalements écrits par les utilisateurs (reçus aussi par e-mail sur l'adresse de l'administrateur). */
export function ReportsPanel() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['admin-reports'], queryFn: () => api<{ reports: AdminReport[] }>('/admin/reports') });
  const resend = useMutation({
    mutationFn: (id: string) => api<{ status: AdminReport['emailStatus'] }>(`/admin/reports/${id}/resend`, { body: {} }),
    onSuccess: (r) => { toast(r.status === 'SENT' ? 'E-mail renvoyé' : 'L’envoi a échoué : voir le détail', r.status === 'SENT' ? 'ok' : 'error'); void qc.invalidateQueries({ queryKey: ['admin-reports'] }); },
    onError: (e) => toast(errMsg(e), 'error'),
  });

  return (
    <section className="mt-10" aria-label="Signalements">
      <h2 className="mb-3 text-sm font-semibold">Signalements des utilisateurs</h2>
      <EmailStatusCard />
      {q.isLoading ? <ListSkeleton rows={3} /> : !q.data?.reports.length ? (
        <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">Aucun signalement pour le moment.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {q.data.reports.map((r) => {
            const st = STATUS[r.emailStatus];
            return (
              <li key={r.id} className="min-w-0 p-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="accent">{REPORT_TYPE_LABELS[r.type]}</Badge>
                  <span className="font-medium">{r.user.name}</span>
                  <CopyText text={r.user.email} className="text-xs text-muted" />
                  <span className="text-xs text-muted">· {fmtDate(r.createdAt)}</span>
                  <span className="ml-auto flex items-center gap-2">
                    <Badge tone={st.tone}>{st.label}</Badge>
                    {r.emailStatus !== 'SENT' && <Button size="sm" loading={resend.isPending && resend.variables === r.id} onClick={() => resend.mutate(r.id)}>Renvoyer l’e-mail</Button>}
                  </span>
                </div>
                <p className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{r.message}</p>
                {r.emailError && <p className="mt-1 text-xs text-danger">{r.emailError}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
