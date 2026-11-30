import { RecordingSkeleton } from '../../components/LoadingSkeletons';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { BookOpen, Download, FileText, GraduationCap, History, LayoutList, MessageSquare, Star, Trash2, ListChecks, Layers, ExternalLink, AlertTriangle } from 'lucide-react';
import { api } from '../../services/api';
import type { DocSummary, ExternalExport, Folder, Job, Recording } from '../../services/types';
import { errMsg, fmtDate, fmtDuration, fmtHour, fmtIn, useToast, fmtLength } from '../../hooks/core';
import { Badge, Button, Input, Progress, Select, StatusBadge, Tabs } from '../../components/ui';
import { useConfirm } from '../../components/Confirm';
import { TranscriptTab } from './TranscriptTab';
import { DocumentTab } from '../documents/DocumentTab';
import { VersionsTab } from '../documents/VersionsTab';
import { QuizTab } from '../quizzes/QuizTab';
import { FlashcardsTab } from '../flashcards/FlashcardsTab';
import { ChatPanel } from '../chat/ChatPanel';
import { ExportsTab } from '../exports/ExportsTab';
import { flatFolders, folderLabel } from '../dashboard/folderTree';
import { fmtBytes } from '../storage/storage';

type Tab = 'overview' | 'transcript' | 'summary' | 'study' | 'quiz' | 'flashcards' | 'chat' | 'versions' | 'exports';
interface Detail { recording: Recording; documents: DocSummary[]; jobs: Job[]; exports: ExternalExport[]; folder: Folder | null; audio?: { bytes: number; expiresAt: string } | null }

const SOURCE: Record<string, string> = { MICROPHONE: 'Microphone', SYSTEM: 'Audio système', TAB: 'Onglet', MIC_SYSTEM: 'Micro + système', IMPORT: 'Import de fichier', DOCUMENT: 'Document PDF' };

export default function RecordingPage() {
  const { id = '' } = useParams();
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get('tab') as Tab) || 'overview';
  const setTab = (t: Tab) => setSp({ tab: t }, { replace: true });
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [tagInput, setTagInput] = useState('');

  const q = useQuery({
    queryKey: ['recording', id],
    queryFn: () => api<Detail>(`/recordings/${id}`),
    refetchInterval: (s) => (['PROCESSING', 'UPLOADED', 'QUOTA_WAIT'].includes(s.state.data?.recording.status ?? '') ? 2500 : false),
  });
  const folders = useQuery({ queryKey: ['folders'], queryFn: () => api<{ folders: Folder[] }>('/folders') });
  const update = useMutation({
    mutationFn: (body: Partial<Recording>) => api(`/recordings/${id}`, { method: 'PATCH', body }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['recording', id] }); void qc.invalidateQueries({ queryKey: ['recordings'] }); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const remove = useMutation({
    mutationFn: () => api(`/recordings/${id}`, { method: 'DELETE' }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['recordings'] }); nav('/recordings'); },
  });

  if (q.isLoading) return <RecordingSkeleton />;
  if (q.isError || !q.data) return <p role="alert" className="text-danger">{errMsg(q.error)}</p>;
  const { recording: r, documents, jobs, exports, audio } = q.data;
  const done = r.status === 'COMPLETED';
  const activeJob = jobs.find((j) => j.status === 'RUNNING' || j.status === 'QUEUED');
  const notion = exports.filter((e) => e.provider === 'notion');

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: 'overview', label: 'Vue d’ensemble', icon: <LayoutList className="size-4" /> },
    { id: 'transcript', label: r.source === 'DOCUMENT' ? 'Texte' : 'Transcription', icon: <FileText className="size-4" /> },
    { id: 'summary', label: 'Compte rendu', icon: <BookOpen className="size-4" /> },
    { id: 'study', label: 'Fiche', icon: <GraduationCap className="size-4" /> },
    { id: 'quiz', label: 'Quiz', icon: <ListChecks className="size-4" /> },
    { id: 'flashcards', label: 'Flashcards', icon: <Layers className="size-4" /> },
    { id: 'chat', label: 'Sumi', icon: <MessageSquare className="size-4" /> },
    { id: 'versions', label: 'Versions', icon: <History className="size-4" /> },
    { id: 'exports', label: 'Exports', icon: <Download className="size-4" /> },
  ];

  return (
    <div className={tab === 'chat' ? 'flex h-full min-h-0 min-w-0 flex-col' : 'min-w-0'}>
      <header className={tab === 'chat' ? 'mb-2 shrink-0' : 'mb-5'}>
        <div className="flex items-start gap-2">
          <input
            defaultValue={r.title} key={r.title} aria-label="Titre" maxLength={200}
            onBlur={(e) => e.target.value.trim() && e.target.value !== r.title && update.mutate({ title: e.target.value.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            className="min-w-0 flex-1 rounded-md bg-transparent px-1 py-0.5 text-xl font-semibold tracking-tight hover:bg-sunken focus:bg-sunken"
          />
          <button onClick={() => update.mutate({ favorite: !r.favorite })} aria-label={r.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'} aria-pressed={r.favorite} className="rounded-md p-2 text-muted hover:bg-sunken"><Star className={`size-5 ${r.favorite ? 'fill-current text-warn' : ''}`} /></button>
          <button onClick={async () => { if (await confirm({ title: 'Supprimer définitivement cet enregistrement ?', message: 'La transcription, les comptes rendus, fiches, flashcards, quiz, conversations et exports associés seront supprimés. Cette action est irréversible.', items: [r.title], confirmLabel: 'Supprimer définitivement' })) remove.mutate(); }} aria-label="Supprimer" className="rounded-md p-2 text-muted hover:bg-sunken hover:text-danger"><Trash2 className="size-5" /></button>
        </div>
        <div className={`mt-1 flex-wrap items-center gap-x-3 gap-y-1.5 px-1 text-sm text-muted ${tab === 'chat' ? 'hidden md:flex' : 'flex'}`}>
          <span>{fmtDate(r.createdAt)}</span><span>{fmtLength(r)}</span><span>{r.source === 'DOCUMENT' && r.metadata.origin === 'notion' ? 'Page Notion' : SOURCE[r.source] ?? r.source}</span>
          {r.language && <span className="uppercase">{r.language}</span>}
          <StatusBadge status={r.status} awaitingFile={Boolean(r.metadata.needsReimport)} />
          {notion.map((e) => <a key={e.contentKind} href={e.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline"><ExternalLink className="size-3.5" />Ouvrir dans Notion ({e.contentKind})</a>)}
        </div>
      </header>

      {(r.status === 'PROCESSING' || r.status === 'UPLOADED') && (
        <div className="mb-5 rounded-lg border border-line bg-surface p-4" role="status">
          <p className="mb-2 text-sm font-medium">Transcription en cours…</p>
          <Progress value={activeJob?.progress ?? 3} label="Progression de la transcription" />
          <p className="mt-2 text-xs text-muted">Le texte apparaît par tranches de 10 minutes. Vous pouvez quitter cette page.</p>
        </div>
      )}
      {r.status === 'QUOTA_WAIT' && <QuotaBanner r={r} onDone={() => void qc.invalidateQueries({ queryKey: ['recording', id] })} />}
      {r.status === 'FAILED' && <FailedBanner r={r} onDone={() => void qc.invalidateQueries({ queryKey: ['recording', id] })} />}

      <div data-tour="rec-tabs" className={tab === 'chat' ? 'max-h-20 min-w-0 max-w-full shrink-0 overflow-x-hidden overflow-y-auto md:max-h-none' : 'min-w-0 max-w-full'}><Tabs tabs={tabs} value={tab} onChange={setTab} /></div>
      <div className={tab === 'chat' ? 'min-h-0 min-w-0 flex-1 pt-2' : 'min-w-0 pt-6'}>
        {tab === 'overview' && (
          <div className="grid min-w-0 gap-8 md:grid-cols-[minmax(0,1fr)_16rem]">
            <div className="space-y-5 text-sm">
              <p className="text-muted">{done ? 'Générez un compte rendu, une fiche, un quiz ou discutez avec le contenu depuis les onglets ci-dessus.' : 'Les outils IA sont disponibles dès que la transcription est terminée.'}</p>
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                {[['Compte rendu', 'summary', documents.find((d) => d.type === 'SUMMARY')], ['Fiche de révision', 'study', documents.find((d) => d.type === 'STUDY_SHEET')]].map(([label, t, d]) => (
                  <li key={String(t)}><button onClick={() => setTab(t as Tab)} className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-sunken"><span>{String(label)}</span>{d ? <Badge tone="ok">v{(d as DocSummary).version}{(d as DocSummary).userEdited ? ' · modifié' : ''}</Badge> : <Badge>Non généré</Badge>}</button></li>
                ))}
              </ul>
              {audio && <AudioPanel recordingId={id} audio={audio} />}
            </div>
            <aside className="space-y-4 text-sm">
              <label className="block"><span className="mb-1 block text-xs font-medium text-muted">Dossier</span>
                <Select value={r.folderId ?? ''} onChange={(e) => update.mutate({ folderId: e.target.value || null })}><option value="">Aucun</option>{flatFolders(folders.data?.folders ?? []).map((f) => <option key={f.id} value={f.id}>{folderLabel(f)}</option>)}</Select></label>
              <div><span className="mb-1 block text-xs font-medium text-muted">Tags</span>
                <div className="mb-2 flex flex-wrap gap-1.5">{r.tags.map((t) => <button key={t} onClick={() => update.mutate({ tags: r.tags.filter((x) => x !== t) })} className="rounded-md bg-sunken px-2 py-0.5 text-xs hover:line-through" aria-label={`Retirer le tag ${t}`}>#{t}</button>)}</div>
                <Input value={tagInput} onChange={(e) => setTagInput(e.target.value)} placeholder="Ajouter un tag…" maxLength={40} onKeyDown={(e) => { if (e.key === 'Enter' && tagInput.trim()) { update.mutate({ tags: [...new Set([...r.tags, tagInput.trim().toLowerCase()])] }); setTagInput(''); } }} /></div>
            </aside>
          </div>
        )}
        {tab === 'transcript' && <TranscriptTab recordingId={id} isDoc={r.source === 'DOCUMENT'} ready={done} startAt={Number(sp.get('t') ?? 0) || undefined} />}
        {tab === 'summary' && <DocumentTab recordingId={id} type="SUMMARY" ready={done} />}
        {tab === 'study' && <DocumentTab recordingId={id} type="STUDY_SHEET" ready={done} />}
        {tab === 'quiz' && <QuizTab recordingId={id} ready={done} />}
        {tab === 'flashcards' && <FlashcardsTab recordingId={id} ready={done} />}
        {tab === 'chat' && <ChatPanel fullHeight recordingIds={[id]} disabled={!done} />}
        {tab === 'versions' && <VersionsTab recordingId={id} />}
        {tab === 'exports' && <ExportsTab recordingId={id} title={r.title} ready={done} />}
      </div>
    </div>
  );
}

/** Audio conservé dans le cloud après la transcription : téléchargeable, supprimable à tout moment, supprimé automatiquement à l'échéance. */
function AudioPanel({ recordingId, audio }: { recordingId: string; audio: { bytes: number; expiresAt: string } }) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const del = useMutation({
    mutationFn: () => api(`/recordings/${recordingId}/audio`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('Audio supprimé : la transcription est conservée', 'ok');
      void qc.invalidateQueries({ queryKey: ['recording', recordingId] });
      void qc.invalidateQueries({ queryKey: ['storage'] });
    },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const ask = async () => {
    if (await confirm({ title: 'Supprimer l’audio ?', message: <>Le fichier audio ({fmtBytes(audio.bytes)}) sera supprimé du cloud. La transcription et tout ce qui en découle sont <b>conservés</b>, mais vous ne pourrez plus télécharger l’audio.</>, confirmLabel: 'Supprimer l’audio' })) del.mutate();
  };
  return (
    <section aria-label="Audio conservé" className="rounded-lg border border-line bg-surface p-4">
      <h2 className="font-medium">Audio conservé · {fmtBytes(audio.bytes)}</h2>
      <p className="mt-1 text-muted">Supprimé automatiquement le {fmtDate(audio.expiresAt)}. Vous pouvez le télécharger ou le supprimer avant.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <a href={`/api/recordings/${recordingId}/audio`} className="inline-flex min-h-8 items-center gap-2 whitespace-nowrap rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-sunken"><Download className="size-4" aria-hidden />Télécharger l’audio</a>
        <Button size="sm" loading={del.isPending} onClick={() => void ask()}><Trash2 className="size-4" aria-hidden />Supprimer l’audio</Button>
      </div>
    </section>
  );
}

function QuotaBanner({ r, onDone }: { r: Recording; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const resume = async () => {
    setBusy(true);
    try { await api(`/recordings/${r.id}/retry`, { method: 'POST' }); onDone(); } catch (e) { toast(errMsg(e), 'error'); } finally { setBusy(false); }
  };
  const at = r.metadata.resumeAt;
  return (
    <div role="status" className="mb-5 rounded-lg border border-warn/40 bg-warn/5 p-4 text-sm">
      <p className="font-medium text-warn">Quota du service d’IA atteint : transcription en pause</p>
      <p className="mt-1 text-muted">
        Reprise automatique {at ? `${fmtIn(at)} (vers ${fmtHour(at)})` : 'dès que le quota se libère'}{r.metadata.quotaReason ? ` — limite : ${r.metadata.quotaReason}` : ''}.
        Les morceaux déjà transcrits sont conservés ; seul le reste sera traité. Vous pouvez fermer cette page, mais laissez l’application ouverte dans un onglet.
      </p>
      <Button size="sm" className="mt-3" loading={busy} onClick={() => void resume()}>Reprendre maintenant</Button>
    </div>
  );
}

function FailedBanner({ r, onDone }: { r: Recording; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    try { await api(`/recordings/${r.id}/retry`, { method: 'POST' }); onDone(); } catch (e) { toast(errMsg(e), 'error'); } finally { setBusy(false); }
  };
  const reimport = async (file: File) => {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await api<{ resumed?: boolean }>(`/recordings/${r.id}/reimport`, { form });
      toast(res.resumed ? 'Fichier reconnu : la transcription reprend là où elle s’était arrêtée' : 'Fichier reçu : la transcription redémarre', 'ok');
      onDone();
    } catch (e) { toast(errMsg(e), 'error'); } finally { setBusy(false); }
  };
  // Fichier temporaire perdu (redémarrage ou mise en veille du serveur) : l'enregistrement attend le fichier, il n'est pas définitivement perdu.
  if (r.metadata.needsReimport) {
    const kept = r.metadata.keptSec ?? 0;
    return (
      <div role="status" className="mb-5 flex gap-3 rounded-lg border border-warn/40 bg-warn/5 p-4 text-sm">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" />
        <div className="flex-1">
          <p className="font-medium text-warn">En attente du fichier audio</p>
          <p className="mt-1 text-muted">
            Le fichier temporaire a disparu du serveur (redémarrage ou mise en veille). {kept > 0 ? `Les ${fmtDuration(kept)} déjà transcrites sont conservées. ` : ''}
            Renvoyez le même fichier : la transcription reprend automatiquement{kept > 0 ? ' à la suite' : ''}, sans autre action.
          </p>
          <label className="mt-3 inline-block">
            <input type="file" hidden onChange={(e) => e.target.files?.[0] && void reimport(e.target.files[0])} />
            <span className={`inline-flex h-8 cursor-pointer items-center rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-sunken ${busy ? 'opacity-50' : ''}`}>Renvoyer le fichier audio</span>
          </label>
        </div>
      </div>
    );
  }
  return (
    <div role="alert" className="mb-5 flex gap-3 rounded-lg border border-danger/40 bg-danger/5 p-4 text-sm">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" />
      <div className="flex-1">
        <p className="font-medium text-danger">La transcription a échoué</p>
        <p className="mt-1 text-muted">{r.metadata.error ?? 'Erreur inconnue.'}</p>
        <Button size="sm" className="mt-3" loading={busy} onClick={() => void retry()}>Relancer la transcription</Button>
      </div>
    </div>
  );
}
