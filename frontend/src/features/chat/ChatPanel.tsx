import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Check, Copy, RefreshCw, Send, Square } from 'lucide-react';
import { api, streamSse } from '../../services/api';
import type { ChatMsg, ChatSource } from '../../services/types';
import { errMsg, fmtPos, useToast } from '../../hooks/core';
import { Button, Skeleton } from '../../components/ui';
import { Markdown } from '../../components/Markdown';

interface Props { recordingIds: string[]; conversationId?: string | null; disabled?: boolean; onConversation?: (id: string) => void }

export function ChatPanel({ recordingIds, conversationId, disabled, onConversation }: Props) {
  const [convId, setConvId] = useState<string | null>(conversationId ?? null);
  const [live, setLive] = useState<ChatMsg[] | null>(null); // set once the user interacts; before that we show saved history
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const pendingConv = useRef<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();

  const hist = useQuery({
    queryKey: ['conversation', convId],
    enabled: Boolean(convId) && live === null,
    queryFn: () => api<{ messages: ChatMsg[] }>(`/chat/conversations/${convId}`),
  });
  const histMsgs = hist.data?.messages;
  const msgs = useMemo(() => live ?? histMsgs ?? [], [live, histMsgs]);
  const setMsgs = (fn: (m: ChatMsg[]) => ChatMsg[]) => setLive((prev) => fn(prev ?? hist.data?.messages ?? []));
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs]);

  // Conversations are scoped to a recording when opened from its tab.
  const list = useQuery({ queryKey: ['conversations', recordingIds.join(',')], queryFn: () => api<{ conversations: { id: string; title: string; recordingIds: string[] }[] }>(`/chat/conversations?recordingId=${recordingIds[0]}`), enabled: !conversationId && recordingIds.length === 1 });
  const suggestions = useQuery({ queryKey: ['chat-suggestions'], queryFn: () => api<{ suggestions: string[] }>('/chat/suggestions'), staleTime: Infinity });

  const run = async (path: string, body: unknown) => {
    setBusy(true);
    setError('');
    abort.current = new AbortController();
    try {
      await streamSse(path, body, (e) => {
        const d = e.data as { conversationId?: string; sources?: ChatSource[]; t?: string; message?: string };
        if (e.event === 'meta') {
          if (d.conversationId && d.conversationId !== convId) { setConvId(d.conversationId); pendingConv.current = d.conversationId; }
          setMsgs((m) => [...m, { role: 'assistant', content: '', sources: d.sources }]);
        } else if (e.event === 'delta') setMsgs((m) => m.map((x, i) => (i === m.length - 1 ? { ...x, content: x.content + (d.t ?? '') } : x)));
        else if (e.event === 'done') setMsgs((m) => m.map((x, i) => (i === m.length - 1 ? { ...x, sources: d.sources } : x)));
        else if (e.event === 'error') setError(d.message ?? 'Erreur');
      }, abort.current.signal);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError(errMsg(e));
    } finally {
      setBusy(false);
      // Navigate only once the stream is over: remounting mid-stream would drop the live answer.
      if (pendingConv.current) { onConversation?.(pendingConv.current); pendingConv.current = null; }
      void qc.invalidateQueries({ queryKey: ['conversations'] });
      void qc.invalidateQueries({ queryKey: ['chat-conversations'] });
    }
  };

  const send = (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setInput('');
    setMsgs((m) => [...m, { role: 'user', content: message }]);
    void run('/chat/send', { message, ...(convId ? { conversationId: convId } : { recordingIds }) });
  };
  const regenerate = () => {
    if (!convId || busy) return;
    setMsgs((m) => (m[m.length - 1]?.role === 'assistant' ? m.slice(0, -1) : m));
    void run(`/chat/conversations/${convId}/regenerate`, {});
  };
  const cite = (m: ChatMsg, ref: string) => {
    const s = m.sources?.find((x) => x.ref === ref);
    if (s) nav(`/recordings/${s.recordingId}?tab=transcript&t=${Math.floor(s.startSec)}`);
  };

  const last = msgs[msgs.length - 1];
  return (
    <div className="flex h-[calc(100vh-17rem)] min-h-96 flex-col">
      <div className="flex-1 space-y-6 overflow-y-auto pr-1" aria-live="polite">
        {hist.isLoading && convId && <Skeleton className="h-16 w-full" />}
        {msgs.length === 0 && !busy && (
          <div className="py-8">
            <p className="mb-1 font-medium">Interrogez {recordingIds.length > 1 ? `${recordingIds.length} enregistrements` : 'cet enregistrement'}</p>
            <p className="mb-4 text-sm text-muted">Les réponses s’appuient sur la transcription et citent les passages. Le texte est envoyé à l’IA.</p>
            <div className="flex flex-wrap gap-2">{suggestions.data?.suggestions.map((s) => <button key={s} disabled={disabled} onClick={() => send(s)} className="rounded-full border border-line px-3 py-1.5 text-sm hover:bg-sunken disabled:opacity-50">{s}</button>)}</div>
            {list.data && list.data.conversations.length > 0 && (
              <div className="mt-6"><p className="mb-2 text-xs font-medium text-muted">Conversations précédentes</p>
                {list.data.conversations.slice(0, 5).map((c) => <button key={c.id} onClick={() => { setLive(null); setConvId(c.id); }} className="block w-full truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-sunken">{c.title}</button>)}</div>
            )}
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={m.role === 'user' ? 'flex justify-end' : ''}>
            {m.role === 'user' ? <p className="max-w-[85%] rounded-2xl bg-sunken px-4 py-2.5 text-sm">{m.content}</p> : (
              <div className="max-w-full">
                {m.content ? <Markdown onCite={(ref) => cite(m, ref)}>{m.content}</Markdown> : <Skeleton className="h-4 w-40" />}
                {!busy && m.content && (
                  <div className="mt-2 flex items-center gap-1">
                    <button onClick={() => void navigator.clipboard.writeText(m.content).then(() => { setCopied(i); setTimeout(() => setCopied(null), 1500); }, () => toast('Copie impossible', 'error'))} aria-label="Copier la réponse" className="rounded-md p-1.5 text-muted hover:bg-sunken">{copied === i ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}</button>
                    {i === msgs.length - 1 && <button onClick={regenerate} aria-label="Régénérer la réponse" className="rounded-md p-1.5 text-muted hover:bg-sunken"><RefreshCw className="size-3.5" /></button>}
                  </div>
                )}
                {m.sources && m.sources.length > 0 && !busy && (
                  <details className="mt-2 text-xs text-muted"><summary className="cursor-pointer select-none">{m.sources.length} source(s)</summary>
                    <ul className="mt-1.5 space-y-1.5">{m.sources.map((s) => <li key={s.ref}><button onClick={() => cite(m, s.ref)} className="text-left hover:text-ink"><span className="mr-1.5 rounded bg-accent-soft px-1 font-semibold text-accent">{s.ref}</span><span className="font-mono">{fmtPos(s.startSec, s.isDoc)}</span> · {s.title} — <span className="italic">{s.text.slice(0, 140)}</span></button></li>)}</ul>
                  </details>
                )}
              </div>
            )}
          </div>
        ))}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <div ref={end} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); send(input); }} className="mt-3 flex gap-2 border-t border-line pt-3">
        <textarea
          value={input} onChange={(e) => setInput(e.target.value)} rows={1} maxLength={4000} disabled={disabled} aria-label="Votre question"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input); } }}
          placeholder={disabled ? 'Disponible après la transcription' : 'Posez une question…'}
          className="max-h-32 min-h-10 flex-1 resize-none rounded-lg border border-line bg-surface px-3 py-2 text-sm focus-visible:border-accent"
        />
        {busy ? <Button type="button" onClick={() => abort.current?.abort()} aria-label="Arrêter"><Square className="size-4" /></Button> : <Button type="submit" variant="primary" disabled={disabled || !input.trim()} aria-label="Envoyer"><Send className="size-4" /></Button>}
      </form>
      {last?.role === 'assistant' && busy && <span className="sr-only">Réponse en cours</span>}
    </div>
  );
}
