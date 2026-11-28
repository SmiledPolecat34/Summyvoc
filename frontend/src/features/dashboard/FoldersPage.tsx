import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { FolderClosed, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import type { Folder } from '../../services/types';
import { errMsg, useToast } from '../../hooks/core';
import { Button, EmptyState, Field, Input, PageHeader, Skeleton } from '../../components/ui';

const COLORS = ['#0f766e', '#2563eb', '#7c3aed', '#c2410c', '#be123c', '#4d7c0f', '#64748b'];

export default function FoldersPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [color, setColor] = useState(COLORS[0]!);
  const q = useQuery({ queryKey: ['folders'], queryFn: () => api<{ folders: Folder[] }>('/folders') });
  const create = useMutation({
    mutationFn: () => api('/folders', { body: { name, color } }),
    onSuccess: () => { setName(''); void qc.invalidateQueries({ queryKey: ['folders'] }); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/folders/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['folders'] }),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim()) create.mutate(); };

  return (
    <>
      <PageHeader title="Dossiers" sub="Classez vos enregistrements. Supprimer un dossier ne supprime pas son contenu." />
      <form onSubmit={submit} className="mb-8 flex flex-wrap items-end gap-3">
        <div className="w-64"><Field label="Nouveau dossier"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Projet Alpha" maxLength={80} /></Field></div>
        <div className="flex gap-1.5 pb-2" role="radiogroup" aria-label="Couleur">
          {COLORS.map((c) => <button type="button" key={c} role="radio" aria-checked={color === c} aria-label={c} onClick={() => setColor(c)} className={`size-6 rounded-full ${color === c ? 'ring-2 ring-offset-2 ring-offset-bg ring-ink' : ''}`} style={{ background: c }} />)}
        </div>
        <Button type="submit" variant="primary" loading={create.isPending}>Créer</Button>
      </form>
      {q.isLoading ? <Skeleton className="h-24 w-full" /> : q.data?.folders.length === 0 ? (
        <EmptyState icon={<FolderClosed />} title="Aucun dossier">Créez votre premier dossier pour organiser vos transcriptions.</EmptyState>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {q.data?.folders.map((f) => (
            <li key={f.id} className="flex items-center gap-3 px-4 py-3">
              <span className="size-3 rounded-full" style={{ background: f.color }} aria-hidden />
              <Link to={`/recordings?folderId=${f.id}`} className="flex-1 font-medium hover:underline">{f.name}</Link>
              <span className="text-xs text-muted">{f._count?.recordings ?? 0} enregistrement(s)</span>
              <button aria-label={`Supprimer ${f.name}`} onClick={() => window.confirm(`Supprimer le dossier « ${f.name} » ? Les enregistrements sont conservés.`) && remove.mutate(f.id)} className="rounded-md p-1.5 text-muted hover:bg-sunken hover:text-danger"><Trash2 className="size-4" /></button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
