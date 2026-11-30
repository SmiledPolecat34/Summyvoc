import { ListSkeleton } from '../../components/LoadingSkeletons';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../services/api';
import { errMsg, useAuth, useToast } from '../../hooks/core';
import { CredentialsCard, generatePassword } from './credentials';
import { QuotaPanel } from '../dashboard/QuotaPanel';
import { ReportsPanel } from './ReportsPanel';
import { CopyText } from '../../components/CopyText';
import { useConfirm } from '../../components/Confirm';
import { Badge, Button, Dialog, Field, Input, PageHeader, Select } from '../../components/ui';

interface AdminUser {
  id: string; name: string; email: string; role: 'ADMIN' | 'USER'; active: boolean;
  effectiveLimits: { dailyAudioMinutes: number; dailyLlmRequests: number; storageMb: number; cloudMb: number }; usageToday: { audioMinutes: number; llmRequests: number }; _count: { recordings: number };
}
interface Stats { totals: { users: number; recordings: number; documents: number }; jobs: Record<string, number>; usage30d: { user: string; kind: string; model: string; requests: number; audioMinutes: number; inputTokens: number; outputTokens: number }[] }

export default function AdminPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const { me } = useAuth();
  const users = useQuery({ queryKey: ['admin-users'], queryFn: () => api<{ users: AdminUser[] }>('/admin/users') });
  const stats = useQuery({ queryKey: ['admin-stats'], queryFn: () => api<Stats>('/admin/stats') });
  const [creating, setCreating] = useState(false);
  const [issued, setIssued] = useState<{ name: string; email: string; password: string } | null>(null);
  const [form, setForm] = useState({ name: '', email: '', password: generatePassword(), role: 'USER' });
  const [limits, setLimits] = useState<AdminUser | null>(null);
  const [lim, setLim] = useState({ audio: 120, llm: 200, storage: 100, cloud: 500 });
  const [reset, setReset] = useState<AdminUser | null>(null);
  const [newPw, setNewPw] = useState('');

  const done = (msg: string) => { toast(msg, 'ok'); void qc.invalidateQueries({ queryKey: ['admin-users'] }); void qc.invalidateQueries({ queryKey: ['admin-stats'] }); };
  const create = useMutation({ mutationFn: () => api('/admin/users', { body: form }), onSuccess: () => { done('Compte créé'); setIssued({ name: form.name, email: form.email, password: form.password }); setCreating(false); setForm({ name: '', email: '', password: generatePassword(), role: 'USER' }); }, onError: (e) => toast(errMsg(e), 'error') });
  const patch = useMutation({ mutationFn: ({ id, body }: { id: string; body: object }) => api(`/admin/users/${id}`, { method: 'PATCH', body }), onSuccess: () => { done('Compte mis à jour'); setLimits(null); }, onError: (e) => toast(errMsg(e), 'error') });
  const remove = useMutation({ mutationFn: (id: string) => api(`/admin/users/${id}`, { method: 'DELETE' }), onSuccess: () => done('Compte supprimé'), onError: (e) => toast(errMsg(e), 'error') });
  const doReset = useMutation({ mutationFn: () => api(`/admin/users/${reset!.id}/reset-password`, { body: { password: newPw } }), onSuccess: () => { done('Mot de passe réinitialisé'); setIssued({ name: reset!.name, email: reset!.email, password: newPw }); setReset(null); setNewPw(''); }, onError: (e) => toast(errMsg(e), 'error') });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };

  return (
    <>
      <PageHeader title="Administration" sub="Comptes, limites et consommation. Le contenu des utilisateurs n’est pas accessible ici." actions={<Button variant="primary" onClick={() => setCreating(true)}>Créer un compte</Button>} />
      {stats.data && (
        <dl className="mb-8 grid grid-cols-3 gap-6 border-b border-line pb-6 text-sm sm:grid-cols-6">
          {[['Comptes', stats.data.totals.users], ['Enregistrements', stats.data.totals.recordings], ['Documents', stats.data.totals.documents], ['Jobs en file', (stats.data.jobs.QUEUED ?? 0) + (stats.data.jobs.RUNNING ?? 0)], ['Jobs en échec', stats.data.jobs.FAILED ?? 0], ['Terminés', stats.data.jobs.COMPLETED ?? 0]].map(([l, v]) => <div key={String(l)}><dt className="text-xs text-muted">{l}</dt><dd className="text-xl font-semibold tabular-nums">{v}</dd></div>)}
        </dl>
      )}
      {users.isLoading ? <ListSkeleton kind="users" /> : (
        <div className="min-w-0 max-w-full overflow-hidden rounded-lg border border-line bg-surface">
          <table className="responsive-table w-full text-sm">
            <thead><tr className="border-b border-line text-left text-xs text-muted"><th className="px-4 py-2 font-medium">Utilisateur</th><th className="px-2 py-2 font-medium">Rôle</th><th className="px-2 py-2 font-medium">Aujourd’hui</th><th className="px-2 py-2 font-medium">Limites / jour</th><th className="px-4 py-2" /></tr></thead>
            <tbody className="divide-y divide-line">
              {users.data?.users.map((u) => (
                <tr key={u.id} className={u.active ? '' : 'opacity-60'}>
                  <td data-label="Utilisateur" className="px-4 py-2.5"><p className="font-medium">{u.name}{!u.active && <span className="ml-2"><Badge tone="warn">Désactivé</Badge></span>}</p><p className="text-xs text-muted"><CopyText text={u.email} />{' '}· {u._count.recordings} enreg.</p></td>
                  <td data-label="Rôle" className="px-2"><Badge tone={u.role === 'ADMIN' ? 'accent' : 'neutral'}>{u.role}</Badge></td>
                  <td data-label="Aujourd’hui" className="px-2 text-xs text-muted">{Math.round(u.usageToday.audioMinutes)} min · {u.usageToday.llmRequests} req.</td>
                  <td data-label="Limites / jour" className="px-2 text-xs text-muted">{u.effectiveLimits.dailyAudioMinutes} min · {u.effectiveLimits.dailyLlmRequests} req. · {u.effectiveLimits.storageMb} Mo · cloud {u.effectiveLimits.cloudMb} Mo</td>
                  <td data-label="Actions" className="px-4 text-right"><div className="flex flex-wrap justify-end gap-1">
                    <Button size="sm" variant="ghost" onClick={() => { setLimits(u); setLim({ audio: u.effectiveLimits.dailyAudioMinutes, llm: u.effectiveLimits.dailyLlmRequests, storage: u.effectiveLimits.storageMb, cloud: u.effectiveLimits.cloudMb }); }}>Limites</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setReset(u); setNewPw(generatePassword()); }}>Mot de passe</Button>
                    {u.id !== me?.user.id && <Button size="sm" variant="ghost" onClick={() => patch.mutate({ id: u.id, body: { active: !u.active } })}>{u.active ? 'Désactiver' : 'Réactiver'}</Button>}
                    {u.id !== me?.user.id && <Button size="sm" variant="ghost" className="text-danger" onClick={async () => { if (await confirm({ title: 'Supprimer ce compte ?', message: <>Le compte <b>{u.email}</b> sera supprimé définitivement, avec tous ses enregistrements, documents, quiz et conversations. Cette action est irréversible.</>, confirmLabel: 'Supprimer définitivement' })) remove.mutate(u.id); }}>Supprimer</Button>}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <section className="mt-10"><h2 className="mb-3 text-sm font-semibold">Quotas du service d’IA</h2><QuotaPanel /></section>
      {stats.data && stats.data.usage30d.length > 0 && (
        <section className="mt-10"><h2 className="mb-3 text-sm font-semibold">Consommation API (30 jours)</h2>
          <div className="min-w-0 max-w-full overflow-hidden rounded-lg border border-line bg-surface"><table className="responsive-table w-full text-sm"><thead><tr className="border-b border-line text-left text-xs text-muted"><th className="px-4 py-2 font-medium">Utilisateur</th><th className="px-2 font-medium">Type</th><th className="px-2 font-medium">Modèle</th><th className="px-2 font-medium">Requêtes</th><th className="px-2 font-medium">Audio</th><th className="px-4 font-medium">Jetons (in/out)</th></tr></thead>
            <tbody className="divide-y divide-line">{stats.data.usage30d.map((u, i) => <tr key={i}><td data-label="Utilisateur" className="px-4 py-2">{u.user}</td><td data-label="Type" className="px-2">{u.kind}</td><td data-label="Modèle" className="px-2 font-mono text-xs">{u.model}</td><td data-label="Requêtes" className="px-2 tabular-nums">{u.requests}</td><td data-label="Audio" className="px-2 tabular-nums">{u.audioMinutes ? `${u.audioMinutes} min` : '—'}</td><td data-label="Jetons (in/out)" className="px-4 tabular-nums text-muted">{u.inputTokens} / {u.outputTokens}</td></tr>)}</tbody></table></div>
          <p className="mt-2 text-xs text-muted">Les quotas du service d’IA sont globaux à la clé API : ces limites par utilisateur servent à répartir l’usage entre vous.</p>
        </section>
      )}

      <ReportsPanel />

      <Dialog open={creating} onClose={() => setCreating(false)} title="Créer un compte">
        <form onSubmit={submit} className="space-y-3">
          <Field label="Nom"><Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="E-mail"><Input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Mot de passe temporaire" hint="Généré aléatoirement. L’utilisateur devra le changer à la première connexion."><div className="flex gap-2"><Input type="text" required minLength={12} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="off" className="font-mono" /><Button type="button" onClick={() => setForm({ ...form, password: generatePassword() })}>Régénérer</Button></div></Field>
          <Field label="Rôle"><Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="USER">Utilisateur</option><option value="ADMIN">Administrateur</option></Select></Field>
          <div className="flex justify-end pt-2"><Button type="submit" variant="primary" loading={create.isPending}>Créer</Button></div>
        </form>
      </Dialog>
      <Dialog open={issued !== null} onClose={() => setIssued(null)} title="Identifiants à transmettre" wide>
        {issued && <CredentialsCard {...issued} />}
      </Dialog>
      <Dialog open={limits !== null} onClose={() => setLimits(null)} title={`Limites — ${limits?.name}`}>
        <div className="space-y-3">
          <Field label="Minutes de transcription par jour"><Input type="number" min={0} value={lim.audio} onChange={(e) => setLim({ ...lim, audio: Number(e.target.value) })} /></Field>
          <Field label="Requêtes IA par jour"><Input type="number" min={0} value={lim.llm} onChange={(e) => setLim({ ...lim, llm: Number(e.target.value) })} /></Field>
          <Field label="Stockage (Mo)"><Input type="number" min={0} value={lim.storage} onChange={(e) => setLim({ ...lim, storage: Number(e.target.value) })} /></Field>
          <Field label="Stockage cloud de l’audio (Mo)" hint="Audio en attente de traitement dans le cloud. Au-delà, ses nouveaux imports sont bloqués tant qu’il n’a pas libéré de la place."><Input type="number" min={0} value={lim.cloud} onChange={(e) => setLim({ ...lim, cloud: Number(e.target.value) })} /></Field>
          <div className="flex justify-end"><Button variant="primary" loading={patch.isPending} onClick={() => patch.mutate({ id: limits!.id, body: { limits: { dailyAudioMinutes: lim.audio, dailyLlmRequests: lim.llm, storageMb: lim.storage, cloudMb: lim.cloud } } })}>Enregistrer</Button></div>
        </div>
      </Dialog>
      <Dialog open={reset !== null} onClose={() => setReset(null)} title={`Réinitialiser — ${reset?.name}`}>
        <Field label="Nouveau mot de passe temporaire" hint="Généré aléatoirement. Les sessions de l’utilisateur seront fermées ; il devra le changer."><div className="flex gap-2"><Input value={newPw} onChange={(e) => setNewPw(e.target.value)} autoComplete="off" className="font-mono" /><Button type="button" onClick={() => setNewPw(generatePassword())}>Régénérer</Button></div></Field>
        <div className="mt-4 flex justify-end"><Button variant="primary" loading={doReset.isPending} disabled={newPw.length < 12} onClick={() => doReset.mutate()}>Réinitialiser</Button></div>
      </Dialog>
    </>
  );
}
