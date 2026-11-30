import { StorageSkeleton } from '../../components/LoadingSkeletons';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { CheckSquare, Download, HardDrive, Square, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import { errMsg, fmtDate, fmtDuration, useToast } from '../../hooks/core';
import { Badge, Button, EmptyState, PageHeader, Select } from '../../components/ui';
import { useConfirm } from '../../components/Confirm';
import { fmtBytes, type CloudSummary, type StorageSummary } from './storage';

interface StorageRecording {
  id: string; title: string; source: string; status: string; durationSec: number; createdAt: string; folderName: string | null;
  transcriptBytes: number; documentBytes: number; flashcardBytes: number; totalBytes: number;
}
interface StorageData extends StorageSummary { recordings: StorageRecording[]; cloud?: CloudSummary }

const PARTS: { key: keyof StorageSummary['breakdown']; label: string; color: string }[] = [
  { key: 'transcripts', label: 'Transcriptions', color: 'bg-accent' },
  { key: 'documents', label: 'Comptes rendus et fiches', color: 'bg-sky-500' },
  { key: 'flashcards', label: 'Flashcards', color: 'bg-violet-500' },
  { key: 'quizzes', label: 'Quiz', color: 'bg-amber-500' },
  { key: 'chats', label: 'Sumi', color: 'bg-rose-500' },
  { key: 'other', label: 'Autres (titres, index)', color: 'bg-slate-400' },
];

type Sort = 'size' | 'recent' | 'old';

export default function StoragePage() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ['storage'], queryFn: () => api<StorageData>('/storage') });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<Sort>('size');

  const refresh = () => { void qc.invalidateQueries({ queryKey: ['storage'] }); void qc.invalidateQueries({ queryKey: ['storage-summary'] }); void qc.invalidateQueries({ queryKey: ['recordings'] }); void qc.invalidateQueries({ queryKey: ['dashboard'] }); };
  const del = useMutation({
    mutationFn: (ids: string[]) => api<{ deleted: number }>('/storage/recordings/delete', { body: { ids } }),
    onSuccess: (r) => { toast(`${r.deleted} enregistrement(s) supprimé(s)`, 'ok'); setSelected(new Set()); refresh(); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const release = useMutation({
    mutationFn: (ids?: string[]) => api<{ released: number; skipped: number }>('/storage/cloud/release', { body: ids ? { ids } : {} }),
    onSuccess: (r) => {
      toast(r.released ? `${r.released} fichier(s) audio supprimé(s) du cloud${r.skipped ? ` · ${r.skipped} en cours de traitement conservé(s)` : ''}` : 'Rien à libérer : ces fichiers sont en cours de traitement', r.released ? 'ok' : 'error');
      refresh();
    },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const purge = useMutation({
    mutationFn: (what: 'quizzes' | 'chats' | 'versions') => api('/storage/purge', { body: { what } }),
    onSuccess: () => { toast('Espace libéré', 'ok'); refresh(); },
    onError: (e) => toast(errMsg(e), 'error'),
  });

  const list = useMemo(() => {
    const items = [...(q.data?.recordings ?? [])];
    if (sort === 'recent') items.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
    if (sort === 'old') items.sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
    return items;
  }, [q.data, sort]);

  const d = q.data;
  const pct = d ? Math.min(100, (d.usedBytes / Math.max(1, d.quotaBytes)) * 100) : 0;
  const selectedBytes = list.filter((r) => selected.has(r.id)).reduce((a, r) => a + r.totalBytes, 0);
  const allSelected = list.length > 0 && list.every((r) => selected.has(r.id));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const confirmDelete = async (ids: string[]) => {
    const chosen = list.filter((r) => ids.includes(r.id));
    const everything = chosen.length === list.length && list.length > 1;
    const ok = await confirm({
      title: everything ? 'Supprimer TOUS vos enregistrements ?' : `Supprimer ${chosen.length} enregistrement${chosen.length > 1 ? 's' : ''} ?`,
      message: <>Vous allez supprimer définitivement <b>{chosen.length} enregistrement{chosen.length > 1 ? 's' : ''}</b> ({fmtBytes(chosen.reduce((a, r) => a + r.totalBytes, 0))}) avec leurs transcriptions, comptes rendus, fiches, flashcards, quiz, conversations et exports. <b>Cette action est irréversible.</b></>,
      items: chosen.map((r) => r.title),
      confirmLabel: 'Supprimer définitivement',
      ...(everything ? { requireText: 'SUPPRIMER' } : {}),
    });
    if (ok) del.mutate(ids);
  };
  const confirmRelease = async (items: { recordingId: string; title: string; bytes: number }[], all: boolean) => {
    const ok = await confirm({
      title: all ? 'Libérer tout le stockage cloud ?' : 'Supprimer ce fichier audio du cloud ?',
      message: <>Vous allez supprimer du cloud <b>{items.length} fichier{items.length > 1 ? 's' : ''} audio</b> ({fmtBytes(items.reduce((a, i) => a + i.bytes, 0))}). Vos enregistrements et leurs transcriptions sont <b>conservés</b>, mais vous ne pourrez plus télécharger l’audio, et une transcription interrompue ne pourra reprendre qu’en renvoyant le fichier.</>,
      items: items.map((i) => i.title),
      confirmLabel: 'Supprimer du cloud',
    });
    if (ok) release.mutate(all ? undefined : items.map((i) => i.recordingId));
  };
  const confirmPurge = async (w: 'quizzes' | 'chats' | 'versions', title: string, message: string) => {
    if (await confirm({ title, message: <>{message} <b>Cette action est irréversible.</b></>, confirmLabel: 'Supprimer définitivement' })) purge.mutate(w);
  };

  return (
    <>
      <PageHeader title="Stockage" sub="Espace utilisé par vos transcriptions, documents et révisions. Votre audio est conservé 7 jours au plus après la transcription (section Stockage cloud), puis supprimé automatiquement." />
      {q.isLoading || !d ? <StorageSkeleton /> : (
        <>
          <section className="rounded-xl border border-line bg-surface p-5" aria-label="Utilisation du stockage">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-3xl font-semibold tabular-nums">{fmtBytes(d.usedBytes)}</p>
                <p className="text-sm text-muted">utilisés sur {fmtBytes(d.quotaBytes)}</p>
              </div>
              <div className="text-right">
                <p className="text-xl font-semibold tabular-nums">{fmtBytes(d.remainingBytes)}</p>
                <p className="text-sm text-muted">restants ({Math.round(100 - pct)} %)</p>
              </div>
            </div>
            <div role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Stockage utilisé" className="mt-4 flex h-3 overflow-hidden rounded-full bg-sunken">
              {PARTS.map((p) => {
                const w = (d.breakdown[p.key] / Math.max(1, d.quotaBytes)) * 100;
                return w > 0 ? <div key={p.key} className={p.color} style={{ width: `${w}%` }} title={`${p.label} : ${fmtBytes(d.breakdown[p.key])}`} /> : null;
              })}
            </div>
            <ul className="mt-4 grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {PARTS.map((p) => (
                <li key={p.key} className="flex items-center gap-2"><span className={`size-2.5 rounded-sm ${p.color}`} aria-hidden /><span className="text-muted">{p.label}</span><span className="ml-auto tabular-nums">{fmtBytes(d.breakdown[p.key])}</span></li>
              ))}
            </ul>
            {pct >= 80 && <p role="status" className={`mt-4 rounded-lg border p-3 text-sm ${pct >= 95 ? 'border-danger/40 bg-danger/5 text-danger' : 'border-warn/40 bg-warn/5 text-warn'}`}>{pct >= 100 ? 'Stockage plein : vous ne pouvez plus créer d’enregistrement tant que vous n’avez pas libéré de la place.' : 'Le stockage se remplit. Supprimez des enregistrements ou videz des éléments ci-dessous.'}</p>}
          </section>

          {d.cloud?.enabled && (() => {
            const c = d.cloud;
            const cpct = Math.min(100, (c.usedBytes / Math.max(1, c.limitBytes)) * 100);
            const freeable = c.items.filter((i) => !i.busy);
            return (
              <section className="mt-6 rounded-xl border border-line bg-surface p-5" aria-label="Stockage cloud">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold">Stockage cloud (audio conservé)</h2>
                    <p className="mt-1 max-w-xl text-sm text-muted">Votre audio est conservé dans le cloud pour le réécouter ou le télécharger, puis <b>supprimé automatiquement {c.retentionDays} jours au plus après la transcription</b>. Vous pouvez le supprimer avant, quand vous voulez.</p>
                  </div>
                  <div className="text-right">
                    <p className="text-xl font-semibold tabular-nums">{fmtBytes(c.usedBytes)}</p>
                    <p className="text-sm text-muted">sur {fmtBytes(c.limitBytes)}</p>
                  </div>
                </div>
                <div role="progressbar" aria-valuenow={Math.round(cpct)} aria-valuemin={0} aria-valuemax={100} aria-label="Stockage cloud utilisé" className="mt-4 h-3 overflow-hidden rounded-full bg-sunken">
                  <div className={cpct >= 95 ? 'h-full bg-danger' : cpct >= 80 ? 'h-full bg-warn' : 'h-full bg-accent'} style={{ width: `${cpct}%` }} />
                </div>
                {cpct >= 80 && (
                  <p role="status" className={`mt-4 rounded-lg border p-3 text-sm ${cpct >= 100 ? 'border-danger/40 bg-danger/5 text-danger' : 'border-warn/40 bg-warn/5 text-warn'}`}>
                    {cpct >= 100 ? 'Limite atteinte : vos nouveaux imports sont bloqués tant que vous n’avez pas supprimé ces fichiers du cloud.' : 'Vous approchez de la limite : supprimez les fichiers dont vous n’avez plus besoin, sinon vos nouveaux imports seront bloqués.'}
                  </p>
                )}
                {c.serviceUsedPct >= 80 && <p role="status" className="mt-3 text-xs text-muted">Le stockage audio partagé du service est rempli à {c.serviceUsedPct} % : libérer vos fichiers aide tout le monde.</p>}
                {c.items.length === 0 ? (
                  <p className="mt-4 text-sm text-muted">Aucun fichier audio conservé dans le cloud.</p>
                ) : (
                  <>
                    <ul className="mt-4 divide-y divide-line rounded-lg border border-line">
                      {c.items.map((i) => (
                        <li key={i.recordingId} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                          <span className="min-w-0 flex-1">
                            <Link to={`/recordings/${i.recordingId}`} className="block truncate font-medium hover:underline">{i.title}</Link>
                            <span className="text-xs text-muted">{i.busy ? 'Traitement en cours : suppressible une fois la transcription terminée' : i.downloadable ? `Supprimé automatiquement le ${fmtDate(i.expiresAt)}` : i.awaitingFile ? 'En attente du fichier audio' : i.status === 'FAILED' ? 'Échec de la transcription' : 'Non terminé'}</span>
                          </span>
                          <span className="tabular-nums text-muted">{fmtBytes(i.bytes)}</span>
                          {i.downloadable && <a href={`/api/recordings/${i.recordingId}/audio`} className="inline-flex min-h-8 items-center gap-2 whitespace-nowrap rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-sunken"><Download className="size-4" aria-hidden />Télécharger</a>}
                          <Button size="sm" disabled={i.busy || release.isPending} onClick={() => void confirmRelease([i], false)}><Trash2 className="size-4" />Supprimer</Button>
                        </li>
                      ))}
                    </ul>
                    <div className="mt-3">
                      <Button size="sm" variant="primary" disabled={freeable.length === 0} loading={release.isPending} onClick={() => void confirmRelease(freeable, true)}>Tout libérer ({fmtBytes(freeable.reduce((a, i) => a + i.bytes, 0))})</Button>
                    </div>
                  </>
                )}
              </section>
            );
          })()}

          <section className="mt-6 rounded-xl border border-line bg-surface p-5" aria-label="Libérer de l’espace">
            <h2 className="text-sm font-semibold">Libérer de l’espace sans supprimer d’enregistrement</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" loading={purge.isPending} onClick={() => void confirmPurge('versions', 'Supprimer l’historique des versions ?', 'Les anciennes versions de vos comptes rendus et fiches seront supprimées. La version actuelle de chaque document est conservée.')}>Supprimer l’historique des versions</Button>
              <Button size="sm" loading={purge.isPending} onClick={() => void confirmPurge('quizzes', 'Vider tous vos quiz ?', `Tous vos quiz et leurs résultats (${fmtBytes(d.breakdown.quizzes)}) seront supprimés. Vos enregistrements ne sont pas touchés.`)} disabled={d.breakdown.quizzes === 0}>Vider les quiz ({fmtBytes(d.breakdown.quizzes)})</Button>
              <Button size="sm" loading={purge.isPending} onClick={() => void confirmPurge('chats', 'Vider toutes vos conversations ?', `Toutes vos conversations de Sumi (${fmtBytes(d.breakdown.chats)}) seront supprimées. Vos enregistrements ne sont pas touchés.`)} disabled={d.breakdown.chats === 0}>Vider les chats ({fmtBytes(d.breakdown.chats)})</Button>
            </div>
          </section>

          <section className="mt-6" aria-label="Enregistrements">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold">Enregistrements ({list.length}){selected.size > 0 && <span className="ml-2 font-normal text-muted">{selected.size} sélectionné{selected.size > 1 ? 's' : ''} · {fmtBytes(selectedBytes)}</span>}</h2>
              <div className="flex flex-wrap items-center gap-2">
                <Select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Trier" className="w-44">
                  <option value="size">Plus volumineux d’abord</option><option value="recent">Plus récents d’abord</option><option value="old">Plus anciens d’abord</option>
                </Select>
                <Button size="sm" disabled={list.length === 0} onClick={() => setSelected(allSelected ? new Set() : new Set(list.map((r) => r.id)))} aria-pressed={allSelected}>
                  {allSelected ? <Square className="size-4" /> : <CheckSquare className="size-4" />}{allSelected ? 'Tout désélectionner' : `Tout sélectionner (${list.length})`}
                </Button>
                <Button size="sm" variant="primary" disabled={selected.size === 0} loading={del.isPending} onClick={() => void confirmDelete([...selected])}>
                  <Trash2 className="size-4" />Supprimer{selected.size ? ` (${selected.size})` : ''}
                </Button>
              </div>
            </div>
            {list.length === 0 ? (
              <EmptyState icon={<HardDrive />} title="Aucun enregistrement">Vos enregistrements apparaîtront ici avec l’espace qu’ils occupent.</EmptyState>
            ) : (
              <div className="min-w-0 max-w-full overflow-hidden rounded-lg border border-line bg-surface">
                <table className="responsive-table selectable-table w-full text-sm">
                  <thead><tr className="border-b border-line text-left text-xs text-muted">
                    <th className="w-10 px-4 py-2"><span className="md:hidden">Tout sélectionner</span><input type="checkbox" aria-label="Tout sélectionner" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(list.map((r) => r.id)))} /></th>
                    <th className="px-2 py-2 font-medium">Titre</th><th className="px-2 font-medium">Date</th><th className="px-2 font-medium">Durée</th><th className="px-2 font-medium">Contenu</th><th className="px-4 text-right font-medium">Taille</th>
                  </tr></thead>
                  <tbody className="divide-y divide-line">
                    {list.map((r) => (
                      <tr key={r.id} className={selected.has(r.id) ? 'bg-accent-soft/40' : ''}>
                        <td data-label="Sélection" className="px-4 py-2.5"><input type="checkbox" aria-label={`Sélectionner ${r.title}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} /></td>
                        <td data-label="Titre" className="max-w-[22rem] px-2"><Link to={`/recordings/${r.id}`} className="block truncate font-medium hover:underline">{r.title}</Link>{r.folderName && <span className="text-xs text-muted">{r.folderName}</span>}</td>
                        <td data-label="Date" className="px-2 text-muted">{fmtDate(r.createdAt)}</td>
                        <td data-label="Durée" className="px-2 text-muted">{r.durationSec ? fmtDuration(r.durationSec) : '—'}</td>
                        <td data-label="Contenu" className="px-2 text-xs text-muted">{fmtBytes(r.transcriptBytes)} transcr.{r.documentBytes > 0 && <> · {fmtBytes(r.documentBytes)} docs</>}{r.flashcardBytes > 0 && <> · {fmtBytes(r.flashcardBytes)} cartes</>}{r.status !== 'COMPLETED' && <span className="ml-2"><Badge tone={r.status === 'FAILED' ? 'danger' : 'neutral'}>{r.status === 'FAILED' ? 'Échec' : 'En cours'}</Badge></span>}</td>
                        <td data-label="Taille" className="px-4 text-right tabular-nums">{fmtBytes(r.totalBytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-2 text-xs text-muted">Les tailles correspondent au contenu texte stocké (hors index internes de la base). Supprimer un enregistrement efface aussi sa transcription, ses documents, ses flashcards et ses exports.</p>
          </section>
        </>
      )}
    </>
  );
}
