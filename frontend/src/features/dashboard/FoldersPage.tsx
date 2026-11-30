import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { FolderClosed, FolderPlus, Pencil, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import type { Folder } from '../../services/types';
import { errMsg, useToast } from '../../hooks/core';
import { Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Skeleton } from '../../components/ui';
import { useConfirm } from '../../components/Confirm';
import { descendantIds, flatFolders, folderLabel, FOLDER_MAX_DEPTH, subtreeHeight } from './folderTree';

const COLORS = ['#0f766e', '#2563eb', '#7c3aed', '#c2410c', '#be123c', '#4d7c0f', '#64748b'];

function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="flex gap-1.5" role="radiogroup" aria-label="Couleur">
      {COLORS.map((c) => <button type="button" key={c} role="radio" aria-checked={value === c} aria-label={c} onClick={() => onChange(c)} className={`size-6 rounded-full ${value === c ? 'ring-2 ring-offset-2 ring-offset-bg ring-ink' : ''}`} style={{ background: c }} />)}
    </div>
  );
}

export default function FoldersPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState(COLORS[0]!);
  const [parentId, setParentId] = useState('');
  const [editing, setEditing] = useState<Folder | null>(null);
  const [edit, setEdit] = useState({ name: '', color: COLORS[0]!, parentId: '' });
  const q = useQuery({ queryKey: ['folders'], queryFn: () => api<{ folders: Folder[] }>('/folders') });
  const folders = useMemo(() => q.data?.folders ?? [], [q.data]);
  const flat = useMemo(() => flatFolders(folders), [folders]); // dans l'ordre d'affichage, avec la profondeur
  const total = useMemo(() => new Map(flat.map((f) => [f.id, descendantIds(folders, f.id).reduce((a, id) => a + (folders.find((x) => x.id === id)?._count?.recordings ?? 0), 0)])), [flat, folders]);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['folders'] }); void qc.invalidateQueries({ queryKey: ['recordings'] }); };

  const create = useMutation({
    mutationFn: () => api('/folders', { body: { name: name.trim(), color, parentId: parentId || null } }),
    onSuccess: () => { setName(''); refresh(); toast(parentId ? 'Sous-dossier créé' : 'Dossier créé', 'ok'); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const save = useMutation({
    mutationFn: (f: Folder) => api(`/folders/${f.id}`, { method: 'PATCH', body: { name: edit.name.trim(), color: edit.color, parentId: edit.parentId || null } }),
    onSuccess: () => { setEditing(null); refresh(); toast('Dossier modifié', 'ok'); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/folders/${id}`, { method: 'DELETE' }),
    onSuccess: () => { refresh(); toast('Dossier supprimé', 'ok'); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim()) create.mutate(); };

  const open = (f: Folder) => { setEditing(f); setEdit({ name: f.name, color: f.color, parentId: f.parentId ?? '' }); };
  // Destinations possibles pour un déplacement : pas le dossier lui-même ni ses sous-dossiers, et sans dépasser la profondeur maximale.
  const targets = (f: Folder) => {
    const banned = new Set(descendantIds(folders, f.id));
    const h = subtreeHeight(folders, f.id);
    return flat.filter((x) => !banned.has(x.id) && x.depth + 1 + h <= FOLDER_MAX_DEPTH);
  };
  const askDelete = async (f: Folder) => {
    const kids = folders.filter((x) => x.parentId === f.id).length;
    const recs = f._count?.recordings ?? 0;
    const up = f.parentId ? `le dossier « ${folders.find((x) => x.id === f.parentId)?.name ?? 'parent'} »` : 'la racine (sans dossier)';
    const ok = await confirm({
      title: `Supprimer le dossier « ${f.name} » ?`,
      message: <>Seul le dossier est supprimé. Ses {kids} sous-dossier{kids > 1 ? 's' : ''} et ses {recs} enregistrement{recs > 1 ? 's' : ''} sont conservés : ils remontent dans {up}.</>,
      confirmLabel: 'Supprimer le dossier',
    });
    if (ok) remove.mutate(f.id);
  };

  return (
    <>
      <PageHeader title="Dossiers" sub="Classez vos enregistrements, avec des sous-dossiers à volonté. Supprimer un dossier ne supprime pas son contenu." />
      <form onSubmit={submit} className="mb-8 flex flex-wrap items-end gap-3">
        <div className="w-64"><Field label="Nouveau dossier"><Input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} placeholder="Projet Alpha" maxLength={80} /></Field></div>
        <div className="w-60">
          <Field label="Placer dans">
            <Select value={parentId} onChange={(e) => setParentId(e.target.value)} aria-label="Dossier parent">
              <option value="">Racine (aucun dossier parent)</option>
              {flat.filter((f) => f.depth + 1 < FOLDER_MAX_DEPTH).map((f) => <option key={f.id} value={f.id}>{folderLabel(f)}</option>)}
            </Select>
          </Field>
        </div>
        <div className="pb-2"><ColorPicker value={color} onChange={setColor} /></div>
        <Button type="submit" variant="primary" loading={create.isPending} disabled={!name.trim()}>{parentId ? 'Créer le sous-dossier' : 'Créer'}</Button>
      </form>
      {q.isLoading ? <Skeleton className="h-24 w-full" /> : flat.length === 0 ? (
        <EmptyState icon={<FolderClosed />} title="Aucun dossier">Créez votre premier dossier pour organiser vos transcriptions.</EmptyState>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface" aria-label="Arborescence des dossiers">
          {flat.map((f) => (
            <li key={f.id} className="flex items-center gap-3 py-3 pr-4" style={{ paddingLeft: `${1 + f.depth * 1.5}rem` }}>
              {f.depth > 0 && <span className="text-muted" aria-hidden>↳</span>}
              <span className="size-3 shrink-0 rounded-full" style={{ background: f.color }} aria-hidden />
              <Link to={`/recordings?folderId=${f.id}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{f.name}</Link>
              <span className="hidden text-xs text-muted sm:inline">
                {f._count?.recordings ?? 0} enregistrement(s){(total.get(f.id) ?? 0) !== (f._count?.recordings ?? 0) && <> · {total.get(f.id)} avec sous-dossiers</>}
              </span>
              {f.depth + 1 < FOLDER_MAX_DEPTH && (
                <button aria-label={`Créer un sous-dossier dans ${f.name}`} title="Créer un sous-dossier" onClick={() => { setParentId(f.id); nameRef.current?.focus(); nameRef.current?.scrollIntoView?.({ block: 'center' }); }} className="rounded-md p-1.5 text-muted hover:bg-sunken hover:text-ink"><FolderPlus className="size-4" /></button>
              )}
              <button aria-label={`Modifier ${f.name}`} title="Renommer ou déplacer" onClick={() => open(f)} className="rounded-md p-1.5 text-muted hover:bg-sunken hover:text-ink"><Pencil className="size-4" /></button>
              <button aria-label={`Supprimer ${f.name}`} onClick={() => void askDelete(f)} className="rounded-md p-1.5 text-muted hover:bg-sunken hover:text-danger"><Trash2 className="size-4" /></button>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={editing !== null} onClose={() => setEditing(null)} title="Modifier le dossier">
        {editing && (
          <form onSubmit={(e) => { e.preventDefault(); if (edit.name.trim()) save.mutate(editing); }} className="space-y-4">
            <Field label="Nom"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} maxLength={80} autoFocus /></Field>
            <Field label="Déplacer dans">
              <Select value={edit.parentId} onChange={(e) => setEdit({ ...edit, parentId: e.target.value })} aria-label="Nouveau dossier parent">
                <option value="">Racine (aucun dossier parent)</option>
                {targets(editing).map((f) => <option key={f.id} value={f.id}>{folderLabel(f)}</option>)}
              </Select>
            </Field>
            <ColorPicker value={edit.color} onChange={(c) => setEdit({ ...edit, color: c })} />
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setEditing(null)}>Annuler</Button>
              <Button type="submit" variant="primary" loading={save.isPending} disabled={!edit.name.trim()}>Enregistrer</Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}
