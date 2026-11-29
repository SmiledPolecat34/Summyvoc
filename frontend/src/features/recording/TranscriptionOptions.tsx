import { useEffect, useState } from 'react';
import { Field, Textarea } from '../../components/ui';

const KEY = 'sv-glossary';

/** Options de transcription partagées par « Nouvel enregistrement » et « Importer ». Le glossaire est mémorisé sur cet appareil. */
export function useTranscriptionOptions() {
  const [glossary, setGlossary] = useState(() => { try { return localStorage.getItem(KEY) ?? ''; } catch { return ''; } });
  const [highQuality, setHighQuality] = useState(false);
  useEffect(() => { try { localStorage.setItem(KEY, glossary); } catch { /* stockage indisponible : simplement pas mémorisé */ } }, [glossary]);
  return { glossary, setGlossary, highQuality, setHighQuality };
}

type Opts = ReturnType<typeof useTranscriptionOptions>;

export function TranscriptionOptions({ glossary, setGlossary, highQuality, setHighQuality, disabled }: Opts & { disabled?: boolean }) {
  return (
    <div className="mt-4 space-y-3">
      <Field label="Mots à reconnaître (optionnel)" hint="Noms propres, sigles, jargon : un par ligne ou séparés par des virgules. L’IA les orthographie correctement dans la transcription.">
        <Textarea rows={2} maxLength={500} value={glossary} onChange={(e) => setGlossary(e.target.value)} disabled={disabled} placeholder="Ex. : Kubernetes, Jean-Étienne, OKR" />
      </Field>
      <label className="flex cursor-pointer items-start gap-2.5 text-sm">
        <input type="checkbox" checked={highQuality} onChange={(e) => setHighQuality(e.target.checked)} disabled={disabled} className="mt-1 size-4 accent-[var(--accent)]" />
        <span>Qualité maximale <span className="text-muted">— modèle le plus précis : plus lent et consomme plus de quota de transcription.</span></span>
      </label>
    </div>
  );
}
