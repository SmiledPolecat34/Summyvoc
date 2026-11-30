import { ListSkeleton, ChatSkeleton } from '../../components/LoadingSkeletons';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { History, Layers, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import { Button, Dialog, Field, Input } from '../../components/ui';
import { BrandMark } from '../../components/BrandLogo';
import { errMsg, useToast } from '../../hooks/core';
import { ChatPanel } from './ChatPanel';
import { SourcePicker } from './SourcePicker';
import { useConfirm } from '../../components/Confirm';

interface Conv { id: string; title: string; recordingIds: string[]; initialRecordingIds?: string[] }

export default function ChatPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [picked, setPicked] = useState<string[]>([]);
  const [showSources, setShowSources] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [renaming, setRenaming] = useState<Conv | null>(null);
  const [title, setTitle] = useState('');
  const convs = useQuery({ queryKey: ['chat-conversations'], queryFn: () => api<{ conversations: Conv[] }>('/chat/conversations') });
  const del = useMutation({
    mutationFn: (cid: string) => api(`/chat/conversations/${cid}`, { method: 'DELETE' }),
    onSuccess: (_d, cid) => { void qc.invalidateQueries({ queryKey: ['chat-conversations'] }); if (cid === id) nav('/chat'); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const active = convs.data?.conversations.find((c) => c.id === id);
  const update = useMutation({
    mutationFn: ({ id: cid, ...body }: { id: string; title?: string; recordingIds?: string[] }) => api<{ conversation: Conv }>(`/chat/conversations/${cid}`, { method: 'PATCH', body }),
    onSuccess: ({ conversation }) => {
      qc.setQueryData<{ conversations: Conv[] }>(['chat-conversations'], (old) => old ? { conversations: old.conversations.map((c) => c.id === conversation.id ? conversation : c) } : old);
      void qc.invalidateQueries({ queryKey: ['conversations'] });
      void qc.invalidateQueries({ queryKey: ['conversation', conversation.id] });
      setRenaming(null); setShowSources(false);
      toast('Discussion mise à jour', 'ok');
    },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const openSources = () => { if (active) setPicked(active.recordingIds); setShowSources(true); };
  const rename = (c: Conv) => { setShowHistory(false); setRenaming(c); setTitle(c.title); };

  const startNew = () => { setPicked([]); setShowHistory(false); nav('/chat'); };
  const history = <div className="min-w-0 space-y-1">
    <Button size="sm" className="mb-3 w-full" onClick={startNew}><Plus className="size-4 shrink-0" />Nouvelle conversation</Button>
    {convs.isLoading ? <ListSkeleton rows={4} kind="sources" /> : convs.isError ? <p role="alert" className="text-sm text-danger">{errMsg(convs.error)}</p> : !convs.data?.conversations.length ? <p className="px-2 text-sm text-muted">Aucune conversation.</p> : convs.data.conversations.map((c) => (
      <div key={c.id} className={`group flex min-w-0 items-center rounded-lg ${c.id === id ? 'bg-accent-soft' : 'hover:bg-sunken'}`}>
        <button onClick={() => { setShowHistory(false); nav(`/chat/${c.id}`); }} title={c.title} className="min-w-0 flex-1 truncate px-2.5 py-2.5 text-left text-sm">{c.title}</button>
        <button onClick={() => rename(c)} aria-label={`Renommer ${c.title}`} className="shrink-0 rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink"><Pencil className="size-3.5" /></button>
        <button disabled={del.isPending} onClick={async () => { if (await confirm({ title: 'Supprimer cette conversation ?', message: 'Les messages de cette conversation seront supprimés définitivement.', items: [c.title], confirmLabel: 'Supprimer' })) del.mutate(c.id); }} aria-label={`Supprimer ${c.title}`} className="shrink-0 rounded-md p-2 text-muted hover:bg-surface hover:text-danger"><Trash2 className="size-3.5" /></button>
      </div>
    ))}
  </div>;
  return <div className="grid h-full min-h-0 min-w-0 grid-rows-[minmax(0,1fr)] gap-3 lg:grid-cols-[13rem_minmax(0,1fr)]">
    <aside aria-label="Conversations" className="hidden min-h-0 min-w-0 overflow-y-auto rounded-xl border border-line bg-surface p-3 lg:block">{history}</aside>
    <section aria-label="Discussion avec Sumi" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-surface">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-3 sm:px-5">
        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto sm:flex-1"><BrandMark className="size-9" />
        <div className="min-w-0"><h1 className="font-semibold">Sumi</h1><p className="truncate text-xs text-muted" title={active?.title}>{active?.title ?? 'Votre assistant Summyvoc · réponses avec sources'}</p></div></div>
        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
        <Button size="sm" className="lg:hidden" onClick={() => setShowHistory(true)} aria-label="Afficher les conversations"><History className="size-4" /></Button>
        {(!id || active) && <Button data-tour="chat-sources" size="sm" onClick={openSources}><Layers className="size-4 shrink-0" /><span>{id ? `${active!.recordingIds.length} source${active!.recordingIds.length > 1 ? 's' : ''}` : picked.length ? `${picked.length} source${picked.length > 1 ? 's' : ''}` : 'Choisir les sources'}</span></Button>}
        {active && <Button size="sm" onClick={() => rename(active)} aria-label="Renommer cette discussion"><Pencil className="size-4" /></Button>}
        <Button size="sm" onClick={startNew} aria-label="Nouvelle conversation" className="lg:hidden"><Plus className="size-4" /></Button>
        </div>
      </header>
      <div className="min-h-0 min-w-0 flex-1 px-3 sm:px-5">
        {id && !active ? (convs.isLoading ? <div className="pt-5"><ChatSkeleton /></div> : <p role="alert" className="py-6 text-sm text-muted">{convs.isError ? 'Impossible de charger cette conversation.' : 'Conversation introuvable.'}</p>) : <ChatPanel key={id ?? picked.join(',')} fullHeight showHistory={false} recordingIds={active?.recordingIds ?? picked} conversationId={id} disabled={!id && picked.length === 0} onConversation={(cid) => nav(`/chat/${cid}`, { replace: true })} />}
      </div>
    </section>
    <Dialog open={showSources} onClose={() => setShowSources(false)} title="Sources de Sumi" wide>
      <SourcePicker value={picked} onChange={setPicked} locked={active ? active.initialRecordingIds?.length ? active.initialRecordingIds : active.recordingIds : []} />
      <div className="flex justify-end"><Button variant="primary" loading={update.isPending} onClick={() => active ? update.mutate({ id: active.id, recordingIds: picked }) : setShowSources(false)}>{active ? `Enregistrer les sources (${picked.length})` : `Utiliser ces sources (${picked.length})`}</Button></div>
    </Dialog>
    <Dialog open={showHistory} onClose={() => setShowHistory(false)} title="Conversations avec Sumi"><div className="max-h-[65dvh] min-w-0 overflow-y-auto">{history}</div></Dialog>
    <Dialog open={Boolean(renaming)} onClose={() => setRenaming(null)} title="Renommer la discussion"><form onSubmit={(e) => { e.preventDefault(); if (renaming && title.trim()) update.mutate({ id: renaming.id, title: title.trim() }); }} className="space-y-4"><Field label="Nom de la discussion"><Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} /></Field><div className="flex flex-wrap justify-end gap-2"><Button type="button" onClick={() => setRenaming(null)}>Annuler</Button><Button type="submit" variant="primary" loading={update.isPending} disabled={!title.trim()}>Enregistrer</Button></div></form></Dialog>
  </div>;
}
