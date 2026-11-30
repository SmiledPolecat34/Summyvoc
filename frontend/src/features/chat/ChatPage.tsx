import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { History, Layers, Plus, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import { Button, Dialog, Skeleton } from '../../components/ui';
import { BrandMark } from '../../components/BrandLogo';
import { errMsg, useToast } from '../../hooks/core';
import { ChatPanel } from './ChatPanel';
import { SourcePicker } from './SourcePicker';
import { useConfirm } from '../../components/Confirm';

interface Conv { id: string; title: string; recordingIds: string[] }

export default function ChatPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [picked, setPicked] = useState<string[]>([]);
  const [showSources, setShowSources] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const convs = useQuery({ queryKey: ['chat-conversations'], queryFn: () => api<{ conversations: Conv[] }>('/chat/conversations') });
  const del = useMutation({
    mutationFn: (cid: string) => api(`/chat/conversations/${cid}`, { method: 'DELETE' }),
    onSuccess: (_d, cid) => { void qc.invalidateQueries({ queryKey: ['chat-conversations'] }); if (cid === id) nav('/chat'); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const active = convs.data?.conversations.find((c) => c.id === id);

  const startNew = () => { setPicked([]); setShowHistory(false); nav('/chat'); };
  const history = <div className="min-w-0 space-y-1">
    <Button size="sm" className="mb-3 w-full" onClick={startNew}><Plus className="size-4 shrink-0" />Nouvelle conversation</Button>
    {convs.isLoading ? <Skeleton className="h-20 w-full" /> : convs.isError ? <p role="alert" className="text-sm text-danger">{errMsg(convs.error)}</p> : !convs.data?.conversations.length ? <p className="px-2 text-sm text-muted">Aucune conversation.</p> : convs.data.conversations.map((c) => (
      <div key={c.id} className={`group flex min-w-0 items-center rounded-lg ${c.id === id ? 'bg-accent-soft' : 'hover:bg-sunken'}`}>
        <button onClick={() => { setShowHistory(false); nav(`/chat/${c.id}`); }} title={c.title} className="min-w-0 flex-1 truncate px-2.5 py-2.5 text-left text-sm">{c.title}</button>
        <button disabled={del.isPending} onClick={async () => { if (await confirm({ title: 'Supprimer cette conversation ?', message: 'Les messages de cette conversation seront supprimés définitivement.', items: [c.title], confirmLabel: 'Supprimer' })) del.mutate(c.id); }} aria-label={`Supprimer ${c.title}`} className="shrink-0 rounded-md p-2 text-muted hover:bg-surface hover:text-danger"><Trash2 className="size-3.5" /></button>
      </div>
    ))}
  </div>;
  return <div className="grid h-full min-h-0 min-w-0 gap-3 lg:grid-cols-[13rem_minmax(0,1fr)]">
    <aside aria-label="Conversations" className="hidden min-h-0 min-w-0 overflow-y-auto rounded-xl border border-line bg-surface p-3 lg:block">{history}</aside>
    <section aria-label="Discussion avec Sumi" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-surface">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-3 sm:px-5">
        <BrandMark className="size-9" />
        <div className="min-w-0 flex-1"><h1 className="font-semibold">Sumi</h1><p className="text-xs text-muted">Votre assistant Summyvoc · réponses avec sources</p></div>
        <Button size="sm" className="lg:hidden" onClick={() => setShowHistory(true)} aria-label="Afficher les conversations"><History className="size-4" /></Button>
        {!id && <Button data-tour="chat-sources" size="sm" onClick={() => setShowSources(true)}><Layers className="size-4" /><span>{picked.length ? `${picked.length} source${picked.length > 1 ? 's' : ''}` : 'Choisir les sources'}</span></Button>}
        {id && active && <span className="text-xs text-muted">{active.recordingIds.length} source(s)</span>}
        <Button size="sm" onClick={startNew} aria-label="Nouvelle conversation" className="lg:hidden"><Plus className="size-4" /></Button>
      </header>
      <div className="min-h-0 min-w-0 flex-1 px-3 sm:px-5">
        {id && !active ? (convs.isLoading ? <Skeleton className="mt-5 h-40 w-full" /> : <p role="alert" className="py-6 text-sm text-muted">{convs.isError ? 'Impossible de charger cette conversation.' : 'Conversation introuvable.'}</p>) : <ChatPanel key={id ?? picked.join(',')} fullHeight showHistory={false} recordingIds={active?.recordingIds ?? picked} conversationId={id} disabled={!id && picked.length === 0} onConversation={(cid) => nav(`/chat/${cid}`, { replace: true })} />}
      </div>
    </section>
    <Dialog open={showSources} onClose={() => setShowSources(false)} title="Sources de Sumi" wide>
      <SourcePicker value={picked} onChange={setPicked} />
      <div className="flex justify-end"><Button variant="primary" onClick={() => setShowSources(false)}>Utiliser ces sources ({picked.length})</Button></div>
    </Dialog>
    <Dialog open={showHistory} onClose={() => setShowHistory(false)} title="Conversations avec Sumi"><div className="max-h-[65dvh] min-w-0 overflow-y-auto">{history}</div></Dialog>
  </div>;
}
