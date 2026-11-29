import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { MessageSquare, Plus, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
import type { Recording } from '../../services/types';
import { Button, EmptyState, PageHeader, Skeleton } from '../../components/ui';
import { ChatPanel } from './ChatPanel';

interface Conv { id: string; title: string; recordingIds: string[] }

export default function ChatPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [picked, setPicked] = useState<string[]>([]);
  const convs = useQuery({ queryKey: ['chat-conversations'], queryFn: () => api<{ conversations: Conv[] }>('/chat/conversations') });
  const recs = useQuery({ queryKey: ['recordings', 'completed'], queryFn: () => api<{ items: Recording[] }>('/recordings?status=COMPLETED&pageSize=100') });
  const del = useMutation({
    mutationFn: (cid: string) => api(`/chat/conversations/${cid}`, { method: 'DELETE' }),
    onSuccess: (_d, cid) => { void qc.invalidateQueries({ queryKey: ['chat-conversations'] }); if (cid === id) nav('/chat'); },
  });
  const active = convs.data?.conversations.find((c) => c.id === id);
  const toggle = (rid: string) => setPicked((p) => (p.includes(rid) ? p.filter((x) => x !== rid) : [...p, rid].slice(0, 10)));

  return (
    <>
      <PageHeader title="Chat IA" sub="Discutez avec un ou plusieurs enregistrements. Chaque réponse cite ses sources." actions={id ? <Button onClick={() => nav('/chat')}><Plus className="size-4" />Nouvelle conversation</Button> : undefined} />
      <div className="grid gap-8 md:grid-cols-[15rem_1fr]">
        <aside aria-label="Conversations" className="space-y-1">
          {convs.isLoading ? <Skeleton className="h-20 w-full" /> : convs.data?.conversations.length === 0 ? <p className="text-sm text-muted">Aucune conversation.</p> : convs.data?.conversations.map((c) => (
            <div key={c.id} className={`group flex items-center rounded-lg ${c.id === id ? 'bg-accent-soft' : 'hover:bg-sunken'}`}>
              <button onClick={() => nav(`/chat/${c.id}`)} className="min-w-0 flex-1 truncate px-2.5 py-2 text-left text-sm">{c.title}</button>
              <button onClick={() => window.confirm('Supprimer cette conversation ?') && del.mutate(c.id)} aria-label={`Supprimer ${c.title}`} className="p-1.5 text-muted opacity-0 hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"><Trash2 className="size-3.5" /></button>
            </div>
          ))}
        </aside>
        <section>
          {id && active ? <ChatPanel key={id} recordingIds={active.recordingIds} conversationId={id} /> : id ? <Skeleton className="h-40 w-full" /> : (
            <>
              <p className="mb-2 text-sm font-medium">Choisissez les sources ({picked.length}/10)</p>
              {recs.isLoading ? <Skeleton className="h-32 w-full" /> : recs.data?.items.length === 0 ? <EmptyState icon={<MessageSquare />} title="Aucune transcription terminée">Enregistrez ou importez un fichier pour pouvoir en discuter.</EmptyState> : (
                <div className="mb-5 max-h-56 space-y-1 overflow-y-auto rounded-lg border border-line bg-surface p-2">
                  {recs.data?.items.map((r) => <label key={r.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-sunken"><input type="checkbox" className="accent-[var(--accent)]" checked={picked.includes(r.id)} onChange={() => toggle(r.id)} />{r.title}</label>)}
                </div>
              )}
              {picked.length > 0 && <ChatPanel key={picked.join(',')} recordingIds={picked} onConversation={(cid) => nav(`/chat/${cid}`, { replace: true })} />}
            </>
          )}
        </section>
      </div>
    </>
  );
}
