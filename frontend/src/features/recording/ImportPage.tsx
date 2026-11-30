import { useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, FileAudio, RefreshCw, UploadCloud, X } from 'lucide-react';
import { ACCEPTED_AUDIO_EXTENSIONS, ACCEPTED_DOCUMENT_EXTENSIONS } from '@summyvoc/shared';

const ACCEPTED: readonly string[] = [...ACCEPTED_AUDIO_EXTENSIONS, ...ACCEPTED_DOCUMENT_EXTENSIONS];
import { api } from '../../services/api';
import { cancelUpload, uploadResumable, type UploadConfig } from './chunkedUpload';
import { TranscriptionOptions, useTranscriptionOptions } from './TranscriptionOptions';
import { NotionImportPanel } from '../integrations/NotionImportPanel';
import type { Folder } from '../../services/types';
import { errMsg } from '../../hooks/core';
import { Button, Field, PageHeader, Progress, Select } from '../../components/ui';
import { flatFolders, folderLabel } from '../dashboard/folderTree';

interface Item { id: number; file: File; pct: number; state: 'wait' | 'up' | 'done' | 'error'; error?: string; note?: string; recordingId?: string; fatal?: boolean }
const fmtSize = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2).replace('.', ',')} Go` : `${(b / 1048576).toFixed(1).replace('.', ',')} Mo`);

export default function ImportPage() {
  const [items, setItems] = useState<Item[]>([]);
  const [drag, setDrag] = useState(false);
  const [language, setLanguage] = useState('');
  const [folderId, setFolderId] = useState('');
  const tOpts = useTranscriptionOptions();
  const input = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const folders = useQuery({ queryKey: ['folders'], queryFn: () => api<{ folders: Folder[] }>('/folders') });
  const cfg = useQuery({ queryKey: ['upload-config'], queryFn: () => api<UploadConfig>('/recordings/uploads/config'), staleTime: 300_000 });
  const maxBytes = cfg.data?.maxBytes ?? 100 * 1048576; // the server stays the source of truth
  const aborts = useRef(new Map<number, AbortController>());
  const busy = items.some((i) => i.state === 'up');

  const add = (files: FileList | File[]) => {
    const next: Item[] = [...files].map((file, k) => {
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      const bad = !ACCEPTED.includes(ext) ? `Format .${ext} non pris en charge` : file.size > maxBytes ? `Fichier trop volumineux (max ${fmtSize(maxBytes)})` : undefined;
      return { id: Date.now() + k, file, pct: 0, state: bad ? 'error' : 'wait', error: bad, fatal: Boolean(bad) };
    });
    setItems((l) => [...l, ...next]);
    void run(next.filter((n) => n.state === 'wait'));
  };

  const patch = (id: number, p: Partial<Item>) => setItems((l) => l.map((i) => (i.id === id ? { ...i, ...p } : i)));

  // Sequential on purpose: keeps server disk, memory and AI rate limits under control.
  // Chunked + resumable: a dropped connection retries by itself; after a reload, adding the same file resumes it.
  const run = async (list: Item[]) => {
    for (const it of list) {
      const ctl = new AbortController();
      aborts.current.set(it.id, ctl);
      patch(it.id, { state: 'up', error: undefined, note: undefined });
      try {
        const r = await uploadResumable(it.file, {
          language, folderId, glossary: tOpts.glossary, highQuality: tOpts.highQuality, signal: ctl.signal,
          onProgress: (pct) => patch(it.id, { pct, note: undefined }),
          onRetry: (n, wait) => patch(it.id, { note: `Connexion interrompue : nouvelle tentative dans ${wait} s (essai ${n})… L’envoi reprendra là où il s’est arrêté.` }),
        });
        patch(it.id, { state: 'done', pct: 100, note: undefined, recordingId: r.recordingId });
        void qc.invalidateQueries({ queryKey: ['recordings'] });
      } catch (e) {
        if ((e as Error).name === 'AbortError') patch(it.id, { state: 'error', error: 'Envoi annulé.', note: undefined });
        else patch(it.id, { state: 'error', error: `${errMsg(e)} Votre progression est conservée : cliquez sur « Relancer l’envoi ».`, note: undefined });
      } finally {
        aborts.current.delete(it.id);
      }
    }
  };
  const cancel = (it: Item) => { aborts.current.get(it.id)?.abort(); void cancelUpload(it.file); };
  const retry = (it: Item) => { void run([it]); };

  const onDrop = (e: DragEvent) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) add(e.dataTransfer.files); };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Importer un fichier" sub="Audio ou vidéo : le son est extrait, compressé et transcrit. PDF : le texte est extrait. Ensuite : compte rendu, fiches, quiz, chat IA." />
      <div
        data-tour="import-drop"
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
        className={`flex flex-col items-center rounded-xl border-2 border-dashed px-6 py-14 text-center transition-colors ${drag ? 'border-accent bg-accent-soft' : 'border-line'}`}
      >
        <UploadCloud className="mb-3 size-8 text-muted" aria-hidden />
        <p className="font-medium">Glissez vos fichiers ici</p>
        <p className="mt-1 text-sm text-muted">WAV, MP3, M4A, AAC, OGG, FLAC, WebM, MP4, MOV, PDF · {fmtSize(maxBytes)} max par fichier</p>
        <Button className="mt-4" onClick={() => input.current?.click()}>Parcourir…</Button>
        <input ref={input} type="file" multiple hidden accept={ACCEPTED.map((e) => `.${e}`).join(',')} onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ''; }} />
      </div>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <Field label="Langue du contenu"><Select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={busy}><option value="">Détection automatique</option><option value="fr">Français</option><option value="en">Anglais</option><option value="es">Espagnol</option><option value="de">Allemand</option><option value="it">Italien</option></Select></Field>
        <Field label="Dossier de destination"><Select value={folderId} onChange={(e) => setFolderId(e.target.value)} disabled={busy}><option value="">Aucun</option>{flatFolders(folders.data?.folders ?? []).map((f) => <option key={f.id} value={f.id}>{folderLabel(f)}</option>)}</Select></Field>
      </div>
      <TranscriptionOptions {...tOpts} disabled={busy} />
      {items.filter((i) => i.state === 'error' && !i.fatal).length > 1 && (
        <div className="mt-6"><Button variant="primary" disabled={busy} onClick={() => void run(items.filter((i) => i.state === 'error' && !i.fatal))}><RefreshCw className="size-4" />Tout relancer ({items.filter((i) => i.state === 'error' && !i.fatal).length})</Button></div>
      )}
      <ul className="mt-6 space-y-2">
        {items.map((i) => (
          <li key={i.id} className="rounded-lg border border-line bg-surface p-3">
            <div className="flex items-center gap-3">
              <FileAudio className="size-4 shrink-0 text-muted" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm">{i.file.name}</span>
              <span className="text-xs text-muted">{fmtSize(i.file.size)}</span>
              {i.state === 'done' && <CheckCircle2 className="size-4 text-ok" aria-label="Importé" />}
              {i.state === 'error' && <AlertCircle className="size-4 text-danger" aria-label="Erreur" />}
              {i.state === 'up' && <button type="button" onClick={() => cancel(i)} aria-label={`Annuler l’envoi de ${i.file.name}`} className="rounded-md p-1 text-muted hover:bg-sunken"><X className="size-4" /></button>}
            </div>
            {(i.state === 'up' || i.state === 'wait') && <div className="mt-2"><Progress value={i.pct} label={`Envoi de ${i.file.name}`} /><p className="mt-1 text-xs text-muted">{Math.round(i.pct)} % envoyé</p></div>}
            {i.note && <p role="status" className="mt-1.5 text-xs text-warn">{i.note}</p>}
            {i.state === 'done' && <p className="mt-1.5 text-xs text-muted">Traitement lancé en arrière-plan. <Link className="text-accent underline" to={`/recordings/${i.recordingId}`}>Suivre l’avancement</Link></p>}
            {i.state === 'error' && <><p role="alert" className="mt-1.5 text-xs text-danger">{i.error}</p>{!i.fatal && <Button variant="primary" size="sm" className="mt-2" onClick={() => retry(i)} disabled={busy}><RefreshCw className="size-3.5" />Relancer l’envoi</Button>}</>}
          </li>
        ))}
      </ul>
      <NotionImportPanel className="mt-8" />
      <p className="mt-6 text-xs text-muted">Envoi par morceaux, repris automatiquement après une coupure de connexion. Le fichier est stocké temporairement sur le serveur le temps du traitement, envoyé en segments audio compressés à l’IA pour la transcription, puis supprimé.</p>
    </div>
  );
}
