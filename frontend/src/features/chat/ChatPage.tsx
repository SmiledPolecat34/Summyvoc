import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import { Button, PageHeader, Skeleton } from '../../components/ui';
import { ChatPanel } from './ChatPanel';
import { SourcePicker } from './SourcePicker';
import { useConfirm } from '../../components/Confirm';

interface Conv { id: string; title: string; recordingIds: string[] }

export default function ChatPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [picked, setPicked] = useState<string[]>([]);
  const convs = useQuery({ queryKey: ['chat-conversations'], queryFn: () => api<{ conversations: Conv[] }>('/chat/conversations') });
  const del = useMutation({
    mutationFn: (cid: string) => api(`/chat/conversations/${cid}`, { method: 'DELETE' }),
    onSuccess: (_d, cid) => { void qc.invalidateQueries({ queryKey: ['chat-conversations'] }); if (cid === id) nav('/chat'); },
  });
  const active = convs.data?.conversations.find((c) => c.id === id);

  return (
    <>
      <PageHeader title="Chat IA" sub="Discutez avec un fichier, plusieurs fichiers ou des dossiers entiers. Chaque réponse cite ses sources." actions={id ? <Button onClick={() => nav('/chat')}><Plus className="size-4" />Nouvelle conversation</Button> : undefined} />
      <div className="grid gap-8 md:grid-cols-[15rem_1fr]">
        <aside aria-label="Conversations" className="space-y-1">
          {convs.isLoading ? <Skeleton className="h-20 w-full" /> : convs.data?.conversations.length === 0 ? <p className="text-sm text-muted">Aucune conversation.</p> : convs.data?.conversations.map((c) => (
            <div key={c.id} className={`group flex items-center rounded-lg ${c.id === id ? 'bg-accent-soft' : 'hover:bg-sunken'}`}>
              <button onClick={() => nav(`/chat/${c.id}`)} className="min-w-0 flex-1 truncate px-2.5 py-2 text-left text-sm">{c.title}</button>
              <button onClick={async () => { if (await confirm({ title: 'Supprimer cette conversation ?', message: 'Les messages de cette conversation seront supprimés définitivement.', items: [c.title], confirmLabel: 'Supprimer' })) del.mutate(c.id); }} aria-label={`Supprimer ${c.title}`} className="p-1.5 text-muted opacity-0 hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"><Trash2 className="size-3.5" /></button>
            </div>
          ))}
        </aside>
        <section>
          {id && active ? <ChatPanel key={id} recordingIds={active.recordingIds} conversationId={id} /> : id ? <Skeleton className="h-40 w-full" /> : (
            <>
              <SourcePicker value={picked} onChange={setPicked} />
              {picked.length > 0 && <ChatPanel key={picked.join(',')} recordingIds={picked} onConversation={(cid) => nav(`/chat/${cid}`, { replace: true })} />}
            </>
          )}
        </section>
      </div>
    </>
  );
}
