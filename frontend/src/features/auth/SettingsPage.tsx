import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { isPredictablePassword } from '@summyvoc/shared';
import { api } from '../../services/api';
import { errMsg, useAuth, useTheme, useToast } from '../../hooks/core';
import { Check, X } from 'lucide-react';
import { Button, Dialog, Field, PageHeader, Select, PasswordInput } from '../../components/ui';
import { useConfirm } from '../../components/Confirm';
import { GenerationPreferencesPanel } from './GenerationPreferencesPanel';

export default function SettingsPage() {
  const { me, refresh, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const toast = useToast();
  const confirm = useConfirm();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [danger, setDanger] = useState<'purge' | 'delete' | null>(null);
  const [confirmPw, setConfirmPw] = useState('');

  const change = useMutation({
    mutationFn: () => api('/auth/change-password', { body: { currentPassword: current, newPassword: next } }),
    onSuccess: async () => { toast('Mot de passe modifié', 'ok'); setCurrent(''); setNext(''); setAgain(''); await refresh(); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const logoutAll = useMutation({
    mutationFn: () => api('/auth/logout-all', { method: 'POST', body: {} }),
    onSuccess: async () => { await refresh(); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const erase = useMutation({
    mutationFn: () => (danger === 'purge' ? api('/auth/me/purge-data', { body: { password: confirmPw } }) : api('/auth/me', { method: 'DELETE', body: { password: confirmPw } })),
    onSuccess: async () => { setDanger(null); setConfirmPw(''); if (danger === 'delete') await logout().catch(() => undefined); else toast('Toutes vos données ont été supprimées', 'ok'); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const rules = [
    { ok: next.length >= 12, label: '12 caractères minimum' },
    { ok: /[A-Z]/.test(next), label: 'Une majuscule' },
    { ok: /[a-z]/.test(next), label: 'Une minuscule' },
    { ok: /\d/.test(next), label: 'Un chiffre' },
    { ok: next.length > 0 && !isPredictablePassword(next), label: 'Pas de suite évidente (qwerty, 123456, password…)' },
    { ok: next.length > 0 && next !== current, label: 'Différent du mot de passe actuel' },
    { ok: next.length > 0 && next === again, label: 'Les deux saisies sont identiques' },
  ];
  const valid = current.length > 0 && rules.every((r) => r.ok);
  const submit = (e: FormEvent) => { e.preventDefault(); if (valid) change.mutate(); };

  return (
    <div className="max-w-xl">
      <PageHeader title="Paramètres" />
      {me?.user.mustChangePassword && <p role="alert" className="mb-6 rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">Votre mot de passe a été défini par un administrateur : choisissez le vôtre pour continuer.</p>}

      <section className="mb-10">
        <h2 className="mb-3 font-semibold">Apparence</h2>
        <Field label="Thème"><Select value={theme} onChange={(e) => setTheme(e.target.value as 'light' | 'dark' | 'system')}><option value="system">Selon le système</option><option value="light">Clair</option><option value="dark">Sombre</option></Select></Field>
      </section>

      {me && <GenerationPreferencesPanel key={me.user.id} saved={me.user.preferences?.generation} />}

      <section className="mb-10">
        <h2 className="mb-3 font-semibold">Mot de passe</h2>
        <form onSubmit={submit} className="space-y-3">
          <Field label="Mot de passe actuel"><PasswordInput autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
          <Field label="Nouveau mot de passe"><PasswordInput autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} /></Field>
          <Field label="Retapez le nouveau mot de passe" hint={again.length > 0 && again !== next ? undefined : 'Pour être sûr de ne pas avoir fait de faute de frappe.'}>
            <PasswordInput autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} aria-invalid={again.length > 0 && again !== next} />
          </Field>
          {again.length > 0 && again !== next && <p role="alert" className="-mt-1 text-xs text-danger">Les deux mots de passe ne sont pas identiques.</p>}
          <ul className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2" aria-label="Règles du mot de passe">
            {rules.map((r) => <li key={r.label} className={`flex items-center gap-1.5 ${r.ok ? 'text-ok' : 'text-muted'}`}>{r.ok ? <Check className="size-3.5" aria-hidden /> : <X className="size-3.5" aria-hidden />}{r.label}</li>)}
          </ul>
          <Button type="submit" variant="primary" loading={change.isPending} disabled={!valid}>Modifier</Button>
        </form>
        <div className="mt-5 border-t border-line pt-4">
          <p className="mb-2 text-sm text-muted">Un appareil perdu ou une session oubliée ? Fermez toutes vos sessions : vous devrez vous reconnecter partout, y compris ici.</p>
          <Button size="sm" loading={logoutAll.isPending} onClick={async () => { if (await confirm({ title: 'Se déconnecter partout ?', message: 'Toutes vos sessions seront fermées, y compris celle-ci. Vous devrez vous reconnecter sur chaque appareil.', confirmLabel: 'Se déconnecter partout', tone: 'neutral' })) logoutAll.mutate(); }}>Se déconnecter partout</Button>
        </div>
      </section>

      <section className="mb-10">
        <h2 className="mb-3 font-semibold">Confidentialité</h2>
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
          <li>L’audio est envoyé à l’IA le temps de la transcription, en segments compressés, puis supprimé du serveur. Aucun audio ni vidéo n’est conservé.</li>
          <li>Le texte des transcriptions est envoyé à l’IA pour les comptes rendus, fiches, quiz et le chat.</li>
          <li>Si vous connectez <strong className="text-ink">Notion</strong>, les contenus que vous exportez lui sont envoyés. Le jeton est chiffré.</li>
          <li>Les administrateurs voient des statistiques d’usage, jamais le contenu de vos enregistrements.</li>
          <li>Informez toujours les participants avant d’enregistrer une conversation.</li>
        </ul>
        <p className="mt-3 text-sm"><Link className="text-accent underline" to="/legal/privacy">Politique de confidentialité</Link> · <Link className="text-accent underline" to="/legal/terms">Conditions</Link> · <Link className="text-accent underline" to="/legal/recording">Information des participants</Link> · <Link className="text-accent underline" to="/legal/cookies">Cookies</Link></p>
      </section>

      <section>
        <h2 className="mb-3 font-semibold text-danger">Zone sensible</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="danger" onClick={() => setDanger('purge')}>Supprimer toutes mes données</Button>
          <Button variant="danger" onClick={() => setDanger('delete')}>Supprimer mon compte</Button>
        </div>
      </section>

      <Dialog open={danger !== null} onClose={() => setDanger(null)} title={danger === 'purge' ? 'Supprimer toutes mes données' : 'Supprimer mon compte'}>
        <p className="mb-3 text-sm">{danger === 'purge' ? 'Enregistrements, transcriptions, documents, quiz, flashcards, conversations et intégrations seront supprimés définitivement. Votre compte est conservé.' : 'Votre compte et toutes vos données seront supprimés définitivement.'} Cette action est irréversible.</p>
        <Field label="Confirmez avec votre mot de passe"><PasswordInput value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} autoComplete="current-password" /></Field>
        <div className="mt-4 flex justify-end gap-2"><Button onClick={() => setDanger(null)}>Annuler</Button><Button variant="danger" disabled={!confirmPw} loading={erase.isPending} onClick={() => erase.mutate()}>Supprimer définitivement</Button></div>
      </Dialog>
    </div>
  );
}
