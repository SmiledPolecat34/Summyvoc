import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { REPORT_TYPE_LABELS, type ReportType } from '@summyvoc/shared';
import { api } from '../../services/api';
import { errMsg, fmtDate, useToast } from '../../hooks/core';
import { Badge, Button, Skeleton } from '../../components/ui';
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
      {q.isLoading ? <Skeleton className="h-24 w-full" /> : !q.data?.reports.length ? (
        <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">Aucun signalement pour le moment.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {q.data.reports.map((r) => {
            const st = STATUS[r.emailStatus];
            return (
              <li key={r.id} className="p-4 text-sm">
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
                <p className="mt-2 whitespace-pre-wrap">{r.message}</p>
                {r.emailError && <p className="mt-1 text-xs text-danger">{r.emailError}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
