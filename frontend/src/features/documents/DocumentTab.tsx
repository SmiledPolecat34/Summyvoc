import { DocumentSkeleton } from '../../components/LoadingSkeletons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Eye, EyeOff, Pencil, RefreshCw, Sparkles } from 'lucide-react';
import { SUMMARY_KINDS, resolveGenerationPreferences, type GenerationPreferences } from '@summyvoc/shared';
import { ApiError, api } from '../../services/api';
import type { Doc } from '../../services/types';
import { errMsg, useAuth, useToast } from '../../hooks/core';
import { useRunJob } from '../../hooks/jobs';
import { Button, Dialog, EmptyState, Field, Input, JobProgress, Select, Textarea } from '../../components/ui';
import { Markdown } from '../../components/Markdown';
import { DocEditor } from './DocEditor';
import { hasAnswers, hideAnswers } from './answers';
import { KIND_LABEL } from './generationLabels';

type DocumentTabProps = { recordingId: string; type: 'SUMMARY' | 'STUDY_SHEET'; ready: boolean };
export function DocumentTab(props: DocumentTabProps) {
  const { me, loading } = useAuth();
  if (loading) return <DocumentSkeleton form />;
  return <DocumentContent key={`${me?.user.id}:${props.recordingId}:${props.type}`} {...props} defaults={resolveGenerationPreferences(me?.user.preferences?.generation)} />;
}

function DocumentContent({ recordingId, type, ready, defaults }: DocumentTabProps & { defaults: GenerationPreferences }) {
  const qc = useQueryClient();
  const toast = useToast();
  const isSummary = type === 'SUMMARY';
  const q = useQuery({ queryKey: ['documents', recordingId], queryFn: () => api<{ documents: Doc[] }>(`/recordings/${recordingId}/documents`) });
  const doc = q.data?.documents.find((d) => d.type === type);

  const selectedDefaults = isSummary ? defaults.summary : defaults.studySheet;
  const [kind, setKind] = useState<string>(defaults.summary.kind);
  const [language, setLanguage] = useState(selectedDefaults.language);
  const [length, setLength] = useState<string>(defaults.summary.length);
  const [tone, setTone] = useState<string>(defaults.summary.tone);
  const [level, setLevel] = useState<string>(defaults.studySheet.level);
  const [instructions, setInstructions] = useState(selectedDefaults.instructions);
  const [editing, setEditing] = useState(false);
  const [showAnswers, setShowAnswers] = useState(true);
  const [draft, setDraft] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [section, setSection] = useState<string | null>(null);
  const [sectionHint, setSectionHint] = useState('');

  const refresh = () => { void qc.invalidateQueries({ queryKey: ['documents', recordingId] }); void qc.invalidateQueries({ queryKey: ['versions'] }); void qc.invalidateQueries({ queryKey: ['recording', recordingId] }); };
  const job = useRunJob(() => { refresh(); setEditing(false); });

  const generate = async (force = false) => {
    try {
      await job.start(() => api(`/recordings/${recordingId}/documents/generate`, { body: { type, kind, language, length, tone, level, instructions, force } }));
      setConfirm(false);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'EDITED') setConfirm(true);
    }
  };

  const save = useMutation({
    mutationFn: (md: string) => api<{ document: Doc }>(`/documents/${doc!.id}`, { method: 'PUT', body: { contentMd: md } }),
    onSuccess: () => { refresh(); setEditing(false); toast('Modifications enregistrées', 'ok'); },
    onError: (e) => toast(errMsg(e), 'error'),
  });

  // Autosave while editing (debounced) — versions are coalesced server-side.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (!editing || !doc || draft === doc.contentMd) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => save.mutate(draft), 4000);
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, editing]);

  const headings = useMemo(() => (doc?.contentMd.match(/^## .+$/gm) ?? []).map((h) => h.slice(3).trim()), [doc?.contentMd]);

  if (q.isLoading) return <DocumentSkeleton form />;
  if (!ready) return <EmptyState icon={<Sparkles />} title="Disponible après la transcription">La génération s’appuie sur le texte transcrit.</EmptyState>;

  const options = (
    <div className="grid gap-3 sm:grid-cols-2">
      {isSummary ? (
        <>
          <Field label="Type de compte rendu"><Select value={kind} onChange={(e) => setKind(e.target.value)}>{SUMMARY_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</Select></Field>
          <Field label="Longueur"><Select value={length} onChange={(e) => setLength(e.target.value)}><option value="short">Court</option><option value="medium">Moyen</option><option value="long">Détaillé</option></Select></Field>
          <Field label="Ton"><Select value={tone} onChange={(e) => setTone(e.target.value)}><option value="neutral">Neutre</option><option value="formal">Formel</option><option value="casual">Décontracté</option><option value="pedagogical">Pédagogique</option></Select></Field>
        </>
      ) : (
        <Field label="Niveau de détail"><Select value={level} onChange={(e) => setLevel(e.target.value)}><option value="concise">Synthétique</option><option value="intermediate">Intermédiaire</option><option value="in-depth">Approfondi</option></Select></Field>
      )}
      <Field label="Langue de sortie"><Input value={language} onChange={(e) => setLanguage(e.target.value)} maxLength={40} /></Field>
      <div className="sm:col-span-2"><Field label="Instructions personnalisées (optionnel)" hint="Ex. : « insiste sur les risques », « tutoiement », « tableau des actions »."><Textarea rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={2000} /></Field></div>
    </div>
  );

  if (!doc) {
    return (
      <div className="max-w-2xl space-y-5">
        <p className="text-sm text-muted">{isSummary ? 'Le compte rendu est généré uniquement à partir de la transcription ; rien n’est inventé.' : 'La fiche est structurée selon le sujet détecté dans la transcription.'} Le texte est envoyé à l’IA.</p>
        {options}
        <JobProgress job={job} label="Génération" />
        <Button variant="primary" onClick={() => void generate()} loading={job.running}><Sparkles className="size-4" />{isSummary ? 'Générer le compte rendu' : 'Générer la fiche'}</Button>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {editing ? (
          <>
            <Button variant="primary" size="sm" loading={save.isPending} onClick={() => save.mutate(draft)}><Check className="size-3.5" />Enregistrer</Button>
            <Button size="sm" onClick={() => { setEditing(false); }}>Fermer l’éditeur</Button>
            <span className="text-xs text-muted">{save.isPending ? 'Enregistrement…' : 'Enregistrement automatique'}</span>
          </>
        ) : (
          <Button size="sm" onClick={() => { setDraft(doc.contentMd); setEditing(true); }}><Pencil className="size-3.5" />Modifier</Button>
        )}
        <span className="text-xs text-muted">v{doc.version}{doc.userEdited ? ' · modifié manuellement' : ''}</span>
        <details className="ml-auto text-sm">
          <summary className="inline-flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-sunken"><RefreshCw className="size-3.5" />Régénérer</summary>
          <div className="absolute z-10 mt-1 w-[min(32rem,calc(100vw-2.5rem))] rounded-xl border border-line bg-surface p-4 shadow-lg">
            {options}
            <div className="mt-3 flex items-center gap-2"><Button variant="primary" size="sm" loading={job.running} onClick={() => void generate()}>Régénérer tout le document</Button><span className="text-xs text-muted">Une version est toujours conservée.</span></div>
            {headings.length > 0 && (
              <div className="mt-4 border-t border-line pt-3">
                <p className="mb-1.5 text-xs font-medium text-muted">Ou régénérer une seule section</p>
                <div className="flex flex-wrap gap-1.5">{headings.map((h) => <button key={h} onClick={() => setSection(h)} className="rounded-md border border-line px-2 py-1 text-xs hover:bg-sunken">{h}</button>)}</div>
              </div>
            )}
          </div>
        </details>
      </div>

      <div className="mb-4 empty:hidden"><JobProgress job={job} label="Génération" /></div>
      {!editing && type === 'STUDY_SHEET' && hasAnswers(doc.contentMd) && (
        <div className="mb-4"><Button size="sm" onClick={() => setShowAnswers((v) => !v)} aria-pressed={showAnswers}>{showAnswers ? <><EyeOff className="size-3.5" />Masquer les corrigés</> : <><Eye className="size-3.5" />Afficher les corrigés</>}</Button></div>
      )}
      {editing ? <DocEditor value={draft} onChange={setDraft} /> : <Markdown>{type === 'STUDY_SHEET' && !showAnswers ? hideAnswers(doc.contentMd) : doc.contentMd}</Markdown>}

      <Dialog open={confirm} onClose={() => setConfirm(false)} title="Écraser vos modifications ?">
        <p className="text-sm">Ce document contient des modifications manuelles. La régénération les remplacera, mais l’ancienne version restera disponible dans l’historique.</p>
        <div className="mt-4 flex justify-end gap-2"><Button onClick={() => setConfirm(false)}>Conserver mon texte</Button><Button variant="danger" onClick={() => void generate(true)} loading={job.running}>Régénérer quand même</Button></div>
      </Dialog>
      <Dialog open={section !== null} onClose={() => setSection(null)} title={`Régénérer « ${section} »`}>
        <Field label="Consigne pour cette section (optionnel)"><Textarea rows={3} value={sectionHint} onChange={(e) => setSectionHint(e.target.value)} maxLength={1000} /></Field>
        <p className="mt-2 text-xs text-muted">Seule cette section est remplacée ; le reste du document, y compris vos modifications, est conservé.</p>
        <div className="mt-4 flex justify-end gap-2"><Button onClick={() => setSection(null)}>Annuler</Button>
          <Button variant="primary" loading={job.running} onClick={() => { void job.start(() => api(`/documents/${doc.id}/regenerate-section`, { body: { heading: section, instructions: sectionHint || undefined } })).then(() => setSection(null)); }}>Régénérer la section</Button></div>
      </Dialog>
    </div>
  );
}
