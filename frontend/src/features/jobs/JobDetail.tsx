import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { api, ApiError } from '../../services/api';
import type { Job } from '../../services/types';
import { errMsg, fmtHour, fmtIn, useToast } from '../../hooks/core';
import { Button, Dialog, Progress, StatusBadge } from '../../components/ui';

export const JOB_LABEL: Record<string, string> = {
  TRANSCRIBE: 'Transcription', GENERATE_DOCUMENT: 'Génération de document', GENERATE_QUIZ: 'Génération du quiz',
  GENERATE_FLASHCARDS: 'Génération des flashcards', NOTION_EXPORT: 'Export Notion', NOTION_IMPORT: 'Import Notion',
};
const DEFAULT_STEP: Record<string, string> = {
  TRANSCRIBE: 'Transcription de l’audio', GENERATE_DOCUMENT: 'Génération par l’IA', GENERATE_QUIZ: 'Génération des questions',
  GENERATE_FLASHCARDS: 'Création des cartes', NOTION_EXPORT: 'Envoi vers Notion', NOTION_IMPORT: 'Lecture de la page Notion',
};

export type JobRow = Job & { attempts?: number; maxAttempts?: number; updatedAt?: string; recording?: { id: string; title: string; status: string } | null };
export const jobStep = (j: JobRow) => (j.result as { step?: string } | null | undefined)?.step ?? (j.status === 'QUEUED' ? 'En attente de son tour' : DEFAULT_STEP[j.type] ?? '');

const TERMINAL = ['COMPLETED', 'FAILED', 'CANCELED'];

/** Étapes de préparation (sauvegarde, extraction du son, découpage) : lourdes, et la barre n'avance pas pendant ce temps. */
export const isPreparing = (j: JobRow) => /^(Préparation|Sauvegarde)/.test((j.result as { step?: string } | null | undefined)?.step ?? '');

/**
 * Estimated remaining time from the pace so far (clearly an estimate: not shown at the very start).
 * Pas d'estimation quand elle serait trompeuse : pendant la préparation (la barre est immobile alors que le temps passe), ni
 * après une pause ou une erreur transitoire (le temps écoulé depuis la création inclut des heures d'attente du quota).
 */
function estimate(j: JobRow): string | null {
  if (j.status !== 'RUNNING' || j.progress < 8 || !j.createdAt) return null;
  if (isPreparing(j) || j.error) return null;
  // Freeze the estimate between server updates: polling alone is not evidence of slower processing.
  const elapsed = (new Date(j.updatedAt ?? j.createdAt).getTime() - new Date(j.createdAt).getTime()) / 1000;
  const left = (elapsed / j.progress) * (100 - j.progress);
  if (!Number.isFinite(left) || left < 5) return 'quelques secondes';
  return left < 90 ? `≈ ${Math.round(left)} s` : `≈ ${Math.round(left / 60)} min`;
}

export function JobDetail({ jobId, onClose }: { jobId: string | null; onClose: () => void }) {
  return (
    <Dialog open={jobId !== null} onClose={onClose} title="Détail du traitement" wide>
      {jobId && <JobBody jobId={jobId} />}
    </Dialog>
  );
}

function JobBody({ jobId }: { jobId: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [now, setNow] = useState(0);
  void now;
  const q = useQuery({
    queryKey: ['job-detail', jobId],
    queryFn: () => api<{ job: JobRow }>(`/jobs/${jobId}`).then((r) => r.job),
    // Live: refreshed every 1.5 s until the job reaches a final state.
    refetchInterval: (query) => (query.state.data && TERMINAL.includes(query.state.data.status) ? false : 1500),
  });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['job-detail', jobId] }); void qc.invalidateQueries({ queryKey: ['jobs'] }); void qc.invalidateQueries({ queryKey: ['dashboard'] }); setNow(Date.now()); };
  const resume = useMutation({ mutationFn: () => api(`/jobs/${jobId}/resume`, { method: 'POST' }), onSuccess: refresh, onError: (e) => toast(errMsg(e), 'error') });
  const retry = useMutation({
    mutationFn: () => api<{ job: Job }>(`/jobs/${jobId}/retry`, { method: 'POST' }),
    onSuccess: () => { toast('Traitement relancé', 'ok'); refresh(); },
    onError: (e) => toast(e instanceof ApiError && e.code === 'FILE_LOST' ? e.message : errMsg(e), 'error'),
  });

  const j = q.data;
  if (!j) return <p className="text-sm text-muted">{q.isError ? errMsg(q.error) : 'Chargement…'}</p>;
  const paused = j.status === 'WAITING_QUOTA';
  const failed = j.status === 'FAILED';
  const live = !TERMINAL.includes(j.status);
  const eta = estimate(j);
  const done = (j.result as { donePieces?: number; totalPieces?: number } | null | undefined) ?? {};

  return (
    <div className="space-y-5" aria-live="polite">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-semibold">{JOB_LABEL[j.type] ?? j.type}</h3>
          <StatusBadge status={j.status} />
          {live && <span className="inline-flex items-center gap-1 text-xs text-muted"><span className="size-1.5 animate-pulse rounded-full bg-accent" aria-hidden />mise à jour en direct</span>}
        </div>
        {j.recording && <Link to={`/recordings/${j.recording.id}`} className="mt-1 inline-flex items-center gap-1 text-sm text-accent hover:underline"><ExternalLink className="size-3.5" />{j.recording.title}</Link>}
      </div>

      <div>
        <div className="mb-1.5 flex justify-between text-sm"><span className="font-medium">{j.status === 'COMPLETED' ? 'Terminé' : jobStep(j)}</span><span className="tabular-nums text-muted">{j.progress} %</span></div>
        <Progress value={j.progress} label="Avancement du traitement" />
        <p className="mt-1.5 text-xs text-muted">
          {done.totalPieces ? `Morceaux d’audio transcrits : ${done.donePieces ?? 0} sur ${done.totalPieces}. ` : ''}
          {eta ? `Temps restant estimé : ${eta}.` : ''}
          {j.status === 'RUNNING' && isPreparing(j) ? 'Étape de préparation : elle peut durer plusieurs minutes pour un long enregistrement, surtout après un redémarrage du serveur. L’avancement global reste inchangé pendant cette étape ; les morceaux déjà transcrits sont conservés.' : ''}
        </p>
      </div>

      {paused && (
        <div role="status" className="rounded-lg border border-warn/40 bg-warn/5 p-3.5 text-sm">
          <p className="font-medium text-warn">En pause : quota du service d’IA atteint</p>
          <p className="mt-1 text-muted">{j.error}</p>
          <p className="mt-1">Reprise automatique <strong>{fmtIn(j.runAfter)}</strong>{j.runAfter ? ` (vers ${fmtHour(j.runAfter)})` : ''}. Ce qui est déjà fait est conservé.</p>
          <Button size="sm" className="mt-3" loading={resume.isPending} onClick={() => resume.mutate()}><RefreshCw className="size-3.5" />Reprendre maintenant</Button>
        </div>
      )}
      {failed && (
        <div role="alert" className="rounded-lg border border-danger/40 bg-danger/5 p-3.5 text-sm">
          <p className="font-medium text-danger">Échec définitif</p>
          <p className="mt-1 break-words text-muted">{j.error ?? 'Erreur inconnue'}</p>
          <p className="mt-1 text-xs text-muted">Les parties déjà traitées sont conservées : une relance repart de là.</p>
          <Button size="sm" className="mt-3" loading={retry.isPending} onClick={() => retry.mutate()}><RefreshCw className="size-3.5" />Relancer</Button>
        </div>
      )}
      {!paused && !failed && j.error && live && <p className="text-xs text-warn">Dernière erreur transitoire : {j.error} (nouvelle tentative automatique).</p>}

      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 border-t border-line pt-4 text-xs">
        <div><dt className="text-muted">Créé</dt><dd>{j.createdAt ? new Date(j.createdAt).toLocaleString('fr-FR') : '—'}</dd></div>
        <div><dt className="text-muted">Dernière activité</dt><dd>{j.updatedAt ? new Date(j.updatedAt).toLocaleString('fr-FR') : '—'}</dd></div>
        <div><dt className="text-muted">Tentatives</dt><dd>{j.attempts ?? 0} / {j.maxAttempts ?? 3}</dd></div>
        <div><dt className="text-muted">Référence</dt><dd className="font-mono">{j.id.slice(-8)}</dd></div>
      </dl>
    </div>
  );
}
