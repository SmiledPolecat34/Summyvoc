import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Copy, Download, ExternalLink } from 'lucide-react';
import { api } from '../../services/api';
import type { ExternalExport } from '../../services/types';
import { errMsg, useToast } from '../../hooks/core';
import { useRunJob } from '../../hooks/jobs';
import { Button, EmptyState, Field, Select } from '../../components/ui';
import type { QuizListItem } from '../quizzes/QuizTab';

type Content = 'full' | 'transcript' | 'summary' | 'study' | 'quiz';
const CONTENT: [Content, string][] = [['full', 'Document complet'], ['transcript', 'Transcription uniquement'], ['summary', 'Compte rendu uniquement'], ['study', 'Fiche de révision'], ['quiz', 'Quiz']];
const FORMATS: ['pdf' | 'docx' | 'md' | 'txt' | 'srt', string, string][] = [['pdf', 'PDF', 'Mise en page professionnelle'], ['docx', 'Word', 'Modifiable'], ['md', 'Markdown', 'Notion, Obsidian, GitHub'], ['txt', 'Texte brut', 'Sans mise en forme'], ['srt', 'Sous-titres SRT', 'Transcription horodatée']];

export function ExportsTab({ recordingId, title, ready }: { recordingId: string; title: string; ready: boolean }) {
  const toast = useToast();
  const [content, setContent] = useState<Content>('full');
  const [timestamps, setTimestamps] = useState(true);
  const [references, setReferences] = useState(true);
  const [corrections, setCorrections] = useState(true);
  const [quizId, setQuizId] = useState('');
  const [busy, setBusy] = useState('');

  const quizzes = useQuery({ queryKey: ['quizzes'], queryFn: () => api<{ quizzes: QuizListItem[] }>('/quizzes') });
  const mine = quizzes.data?.quizzes.filter((q) => q.recordingIds.includes(recordingId)) ?? [];
  const integ = useQuery({ queryKey: ['integrations'], queryFn: () => api<{ integrations: { provider: string; config: { destinationId?: string; destinationTitle?: string } }[]; available: { notion: { configured: boolean } } }>('/integrations') });
  const detail = useQuery({ queryKey: ['recording', recordingId], queryFn: () => api<{ exports: ExternalExport[] }>(`/recordings/${recordingId}`) });
  const notion = integ.data?.integrations.find((i) => i.provider === 'notion');
  const notionJob = useRunJob(() => { void detail.refetch(); toast('Page Notion à jour', 'ok'); });

  const download = async (format: string) => {
    setBusy(format);
    try {
      const params = new URLSearchParams({ format, content, timestamps: String(timestamps), references: String(references), corrections: String(corrections), ...(quizId && content === 'quiz' && { quizId }) });
      const res = await fetch(`/api/recordings/${recordingId}/export?${params}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? `Erreur ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `${title.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 60) || 'export'}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) { toast(errMsg(e), 'error'); } finally { setBusy(''); }
  };
  const copyTranscript = async () => {
    try {
      const res = await fetch(`/api/recordings/${recordingId}/export?format=txt&content=transcript&timestamps=${timestamps}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('Export impossible');
      await navigator.clipboard.writeText(await res.text());
      toast('Transcription copiée', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  };

  if (!ready) return <EmptyState icon={<Download />} title="Disponible après la transcription" />;
  const notionLinks = detail.data?.exports.filter((e) => e.provider === 'notion') ?? [];

  return (
    <div className="max-w-2xl space-y-8">
      <section className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Contenu"><Select value={content} onChange={(e) => setContent(e.target.value as Content)}>{CONTENT.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          {content === 'quiz' && mine.length > 1 && <Field label="Quiz"><Select value={quizId} onChange={(e) => setQuizId(e.target.value)}><option value="">Le plus récent</option>{mine.map((q) => <option key={q.id} value={q.id}>{q.title}</option>)}</Select></Field>}
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={timestamps} onChange={(e) => setTimestamps(e.target.checked)} className="accent-[var(--accent)]" />Horodatages dans la transcription</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={references} onChange={(e) => setReferences(e.target.checked)} className="accent-[var(--accent)]" />Références aux sources [hh:mm:ss]</label>
          {content === 'quiz' || content === 'full' ? <label className="flex items-center gap-2"><input type="checkbox" checked={corrections} onChange={(e) => setCorrections(e.target.checked)} className="accent-[var(--accent)]" />Quiz avec correction</label> : null}
        </div>
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {FORMATS.map(([f, label, hint]) => (
            <li key={f} className="flex items-center gap-3 px-4 py-2.5"><div className="flex-1"><p className="text-sm font-medium">{label}</p><p className="text-xs text-muted">{hint}{f === 'srt' ? ' (ignore le choix du contenu)' : ''}</p></div><Button size="sm" loading={busy === f} onClick={() => void download(f)}><Download className="size-3.5" />Télécharger</Button></li>
          ))}
        </ul>
      </section>

      <section>
        <h3 className="mb-2 text-sm font-semibold">Notion</h3>
        {!integ.data?.available.notion.configured ? <p className="text-sm text-muted">Notion n’est pas configuré sur ce serveur.</p> : !notion ? <p className="text-sm text-muted">Non connecté. <Link to="/integrations" className="text-accent underline">Connecter Notion</Link></p> : (
          <div className="space-y-3">
            <p className="text-sm text-muted">Destination : {notion.config.destinationTitle ?? <Link to="/integrations" className="text-accent underline">à choisir</Link>}. Un nouvel export met à jour la même page.</p>
            <div className="flex flex-wrap gap-2">{CONTENT.map(([v, l]) => <Button key={v} size="sm" loading={notionJob.running} disabled={!notion.config.destinationId} onClick={() => void notionJob.start(() => api(`/recordings/${recordingId}/notion/export`, { body: { content: v } }))}>{l}</Button>)}</div>
            {notionLinks.map((e) => <a key={e.contentKind} href={e.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 text-sm text-accent hover:underline"><ExternalLink className="size-3.5" />Ouvrir dans Notion — {CONTENT.find(([k]) => k === e.contentKind)?.[1] ?? e.contentKind}</a>)}
          </div>
        )}
      </section>

      <section>
        <h3 className="mb-2 text-sm font-semibold">NotebookLM (import manuel)</h3>
        <p className="mb-3 text-sm text-muted">Google ne fournit pas d’API pour les comptes NotebookLM personnels : il n’y a donc pas de connexion automatique. Exportez la transcription (PDF, Markdown ou TXT), puis ajoutez-la comme source dans un carnet.</p>
        <ol className="mb-3 list-decimal space-y-1 pl-5 text-sm text-muted"><li>Téléchargez la transcription en PDF ou Markdown ci-dessus (ou copiez le texte).</li><li>Ouvrez NotebookLM et créez ou ouvrez un carnet.</li><li>« Ajouter une source » → importer le fichier, ou « Texte copié » pour coller.</li></ol>
        <div className="flex gap-2"><Button size="sm" onClick={() => void copyTranscript()}><Copy className="size-3.5" />Copier la transcription</Button><a href="https://notebooklm.google.com/" target="_blank" rel="noopener noreferrer"><Button size="sm"><ExternalLink className="size-3.5" />Ouvrir NotebookLM</Button></a></div>
      </section>
    </div>
  );
}
