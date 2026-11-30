import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { SUMMARY_KINDS, resolveGenerationPreferences, type GenerationPreferences } from '@summyvoc/shared';
import { api } from '../../services/api';
import { errMsg, useAuth, useToast } from '../../hooks/core';
import { Button, Field, Input, Select, Textarea } from '../../components/ui';
import { KIND_LABEL } from '../documents/generationLabels';

export function GenerationPreferencesPanel({ saved }: { saved: unknown }) {
  const [prefs, setPrefs] = useState(() => resolveGenerationPreferences(saved));
  const { refresh } = useAuth();
  const toast = useToast();
  const summary = (patch: Partial<GenerationPreferences['summary']>) => setPrefs((p) => ({ ...p, summary: { ...p.summary, ...patch } }));
  const study = (patch: Partial<GenerationPreferences['studySheet']>) => setPrefs((p) => ({ ...p, studySheet: { ...p.studySheet, ...patch } }));
  const save = useMutation({
    mutationFn: () => api('/auth/preferences', { method: 'PATCH', body: { generation: prefs } }),
    onSuccess: async () => { await refresh(); toast('Préférences de génération enregistrées', 'ok'); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  return <section data-tour="generation-preferences" className="mb-10" aria-labelledby="generation-preferences-heading">
    <h2 id="generation-preferences-heading" className="mb-2 font-semibold">Préférences de génération</h2>
    <p className="mb-4 text-sm text-muted">Vos choix préremplissent les nouvelles générations et restent modifiables pour chaque document. Les documents existants restent inchangés.</p>
    <form className="space-y-5" onSubmit={(event) => { event.preventDefault(); if (!save.isPending) save.mutate(); }}>
      <fieldset className="space-y-3" disabled={save.isPending}>
        <legend className="mb-2 text-sm font-medium">Comptes rendus</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Type de compte rendu"><Select value={prefs.summary.kind} onChange={(e) => summary({ kind: e.target.value as GenerationPreferences['summary']['kind'] })}>{SUMMARY_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</Select></Field>
          <Field label="Longueur"><Select value={prefs.summary.length} onChange={(e) => summary({ length: e.target.value as GenerationPreferences['summary']['length'] })}><option value="short">Court</option><option value="medium">Moyen</option><option value="long">Détaillé</option></Select></Field>
          <Field label="Ton"><Select value={prefs.summary.tone} onChange={(e) => summary({ tone: e.target.value as GenerationPreferences['summary']['tone'] })}><option value="neutral">Neutre</option><option value="formal">Formel</option><option value="casual">Décontracté</option><option value="pedagogical">Pédagogique</option></Select></Field>
          <Field label="Langue des comptes rendus"><Input required minLength={2} maxLength={40} value={prefs.summary.language} onChange={(e) => summary({ language: e.target.value })} /></Field>
        </div>
        <Field label="Instructions par défaut des comptes rendus"><Textarea rows={2} maxLength={2000} value={prefs.summary.instructions} onChange={(e) => summary({ instructions: e.target.value })} /></Field>
      </fieldset>
      <fieldset className="space-y-3" disabled={save.isPending}>
        <legend className="mb-2 text-sm font-medium">Fiches de révision</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Niveau de détail"><Select value={prefs.studySheet.level} onChange={(e) => study({ level: e.target.value as GenerationPreferences['studySheet']['level'] })}><option value="concise">Synthétique</option><option value="intermediate">Intermédiaire</option><option value="in-depth">Approfondi</option></Select></Field>
          <Field label="Langue des fiches"><Input required minLength={2} maxLength={40} value={prefs.studySheet.language} onChange={(e) => study({ language: e.target.value })} /></Field>
        </div>
        <Field label="Instructions par défaut des fiches"><Textarea rows={2} maxLength={2000} value={prefs.studySheet.instructions} onChange={(e) => study({ instructions: e.target.value })} /></Field>
      </fieldset>
      <div className="flex flex-wrap gap-2"><Button type="submit" variant="primary" loading={save.isPending}>Enregistrer les préférences</Button><Button type="button" disabled={save.isPending} onClick={() => setPrefs(resolveGenerationPreferences({}))}>Rétablir les valeurs par défaut</Button></div>
    </form>
  </section>;
}
