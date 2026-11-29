import { useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, FileAudio, UploadCloud } from 'lucide-react';
import { ACCEPTED_AUDIO_EXTENSIONS } from '@summyvoc/shared';
import { api, uploadWithProgress } from '../../services/api';
import type { Folder } from '../../services/types';
import { errMsg } from '../../hooks/core';
import { Button, Field, PageHeader, Progress, Select } from '../../components/ui';

interface Item { id: number; file: File; pct: number; state: 'wait' | 'up' | 'done' | 'error'; error?: string; recordingId?: string }
const MAX_MB = 200; // mirrors the server default; the server remains the source of truth

export default function ImportPage() {
  const [items, setItems] = useState<Item[]>([]);
  const [drag, setDrag] = useState(false);
  const [language, setLanguage] = useState('');
  const [folderId, setFolderId] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const folders = useQuery({ queryKey: ['folders'], queryFn: () => api<{ folders: Folder[] }>('/folders') });
  const busy = items.some((i) => i.state === 'up');

  const add = (files: FileList | File[]) => {
    const next: Item[] = [...files].map((file, k) => {
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      const bad = !(ACCEPTED_AUDIO_EXTENSIONS as readonly string[]).includes(ext) ? `Format .${ext} non pris en charge` : file.size > MAX_MB * 1024 * 1024 ? `Fichier trop volumineux (max ${MAX_MB} Mo)` : undefined;
      return { id: Date.now() + k, file, pct: 0, state: bad ? 'error' : 'wait', error: bad };
    });
    setItems((l) => [...l, ...next]);
    void run(next.filter((n) => n.state === 'wait'));
  };

  const patch = (id: number, p: Partial<Item>) => setItems((l) => l.map((i) => (i.id === id ? { ...i, ...p } : i)));

  // Sequential on purpose: keeps server memory and AI rate limits under control.
  const run = async (list: Item[]) => {
    for (const it of list) {
      patch(it.id, { state: 'up' });
      const form = new FormData();
      if (language) form.append('language', language);
      if (folderId) form.append('folderId', folderId);
      form.append('file', it.file);
      try {
        const r = await uploadWithProgress<{ recording: { id: string } }>('/recordings/import', form, (pct) => patch(it.id, { pct }));
        patch(it.id, { state: 'done', pct: 100, recordingId: r.recording.id });
        void qc.invalidateQueries({ queryKey: ['recordings'] });
      } catch (e) {
        patch(it.id, { state: 'error', error: errMsg(e) });
      }
    }
  };

  const onDrop = (e: DragEvent) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) add(e.dataTransfer.files); };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Importer un fichier" sub="L’audio est extrait (la vidéo est ignorée), compressé et transcrit par segments." />
      <div
        data-tour="import-drop"
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
        className={`flex flex-col items-center rounded-xl border-2 border-dashed px-6 py-14 text-center transition-colors ${drag ? 'border-accent bg-accent-soft' : 'border-line'}`}
      >
        <UploadCloud className="mb-3 size-8 text-muted" aria-hidden />
        <p className="font-medium">Glissez vos fichiers ici</p>
        <p className="mt-1 text-sm text-muted">WAV, MP3, M4A, AAC, OGG, FLAC, WebM, MP4, MOV · {MAX_MB} Mo max par fichier</p>
        <Button className="mt-4" onClick={() => input.current?.click()}>Parcourir…</Button>
        <input ref={input} type="file" multiple hidden accept={ACCEPTED_AUDIO_EXTENSIONS.map((e) => `.${e}`).join(',')} onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ''; }} />
      </div>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <Field label="Langue du contenu"><Select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={busy}><option value="">Détection automatique</option><option value="fr">Français</option><option value="en">Anglais</option><option value="es">Espagnol</option><option value="de">Allemand</option><option value="it">Italien</option></Select></Field>
        <Field label="Dossier de destination"><Select value={folderId} onChange={(e) => setFolderId(e.target.value)} disabled={busy}><option value="">Aucun</option>{folders.data?.folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>
      </div>
      <ul className="mt-6 space-y-2">
        {items.map((i) => (
          <li key={i.id} className="rounded-lg border border-line bg-surface p-3">
            <div className="flex items-center gap-3">
              <FileAudio className="size-4 shrink-0 text-muted" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm">{i.file.name}</span>
              <span className="text-xs text-muted">{(i.file.size / 1048576).toFixed(1)} Mo</span>
              {i.state === 'done' && <CheckCircle2 className="size-4 text-ok" aria-label="Importé" />}
              {i.state === 'error' && <AlertCircle className="size-4 text-danger" aria-label="Erreur" />}
            </div>
            {(i.state === 'up' || i.state === 'wait') && <div className="mt-2"><Progress value={i.pct} label={`Envoi de ${i.file.name}`} /></div>}
            {i.state === 'done' && <p className="mt-1.5 text-xs text-muted">Transcription lancée en arrière-plan. <Link className="text-accent underline" to={`/recordings/${i.recordingId}`}>Suivre l’avancement</Link></p>}
            {i.state === 'error' && <p role="alert" className="mt-1.5 text-xs text-danger">{i.error}</p>}
          </li>
        ))}
      </ul>
      <p className="mt-6 text-xs text-muted">Le fichier est stocké temporairement sur le serveur le temps du traitement, envoyé en segments audio compressés à l’IA pour la transcription, puis supprimé.</p>
    </div>
  );
}
