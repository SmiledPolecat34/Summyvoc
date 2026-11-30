import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Check, Copy, RefreshCw, Send, Square } from 'lucide-react';
import { api, streamSse } from '../../services/api';
import type { ChatMsg, ChatSource } from '../../services/types';
import { errMsg, fmtPos, useToast } from '../../hooks/core';
import { Button } from '../../components/ui';
import { Markdown } from '../../components/Markdown';
import { BrandMark } from '../../components/BrandLogo';
import { followUpSuggestions } from './suggestions';
import { ChatSkeleton } from '../../components/LoadingSkeletons';
import { SourceCitation } from './SourceCitation';

interface Props { recordingIds: string[]; conversationId?: string | null; disabled?: boolean; fullHeight?: boolean; showHistory?: boolean; onConversation?: (id: string) => void }

export function ChatPanel({ recordingIds, conversationId, disabled, fullHeight, showHistory = true, onConversation }: Props) {
  const [convId, setConvId] = useState<string | null>(conversationId ?? null);
  const [live, setLive] = useState<ChatMsg[] | null>(null); // set once the user interacts; before that we show saved history
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const pendingConv = useRef<string | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  const mounted = useRef(true);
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
  useEffect(() => { if (follow.current && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight; }, [msgs, busy]);
  useEffect(() => {
    const field = composer.current;
    if (field) { field.style.height = 'auto'; field.style.height = `${Math.min(144, field.scrollHeight || 44)}px`; }
  }, [input]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; abort.current?.abort(); }; }, []);

  // Conversations are scoped to a recording when opened from its tab.
  const list = useQuery({ queryKey: ['conversations', recordingIds.join(',')], queryFn: () => api<{ conversations: { id: string; title: string; recordingIds: string[] }[] }>(`/chat/conversations?recordingId=${recordingIds[0]}`), enabled: showHistory && !conversationId && recordingIds.length === 1 });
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
      if (mounted.current) setBusy(false);
      // Navigate only once the stream is over: remounting mid-stream would drop the live answer.
      if (mounted.current && pendingConv.current) { onConversation?.(pendingConv.current); pendingConv.current = null; }
      void qc.invalidateQueries({ queryKey: ['conversations'] });
      void qc.invalidateQueries({ queryKey: ['chat-conversations'] });
    }
  };

  const send = (text: string) => {
    const message = text.trim();
    if (!message || busy || disabled || (!convId && recordingIds.length === 0) || (convId && hist.isLoading)) return;
    follow.current = true;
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
  const followUps = !busy && !error ? followUpSuggestions(msgs) : [];
  return (
    <div className={`flex min-w-0 flex-col ${fullHeight ? 'h-full min-h-0' : 'h-[calc(100dvh-17rem)] min-h-72'}`}>
      <div ref={viewport} role="log" aria-label="Messages avec Sumi" className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-1 pb-5 pt-5 sm:px-2" aria-live="polite" onScroll={() => { const el = viewport.current; if (el) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {hist.isLoading && convId && <ChatSkeleton />}
        {msgs.length === 0 && !busy && !(convId && hist.isLoading) && (
          <div className="mx-auto w-full max-w-3xl py-5 sm:py-10">
            <BrandMark className="mb-4 size-12" />
            <h2 className="mb-2 text-xl font-semibold tracking-tight">Que souhaitez-vous éclaircir avec Sumi ?</h2>
            <p className="mb-5 text-sm leading-relaxed text-muted">{recordingIds.length === 0 ? 'Choisissez les sources en haut pour poser une question sur vos cours, réunions ou documents.' : `Appuyez-vous sur ${recordingIds.length > 1 ? `${recordingIds.length} sources` : 'votre source'} pour comprendre, résumer ou réviser. Les réponses citent les passages utilisés.`}</p>
            <div className="grid min-w-0 gap-2 sm:grid-cols-2">{suggestions.data?.suggestions.map((s) => <button key={s} disabled={disabled} onClick={() => send(s)} className="min-w-0 whitespace-normal break-words rounded-xl border border-line px-3 py-3 text-left text-sm leading-relaxed transition-colors hover:border-accent hover:bg-accent-soft disabled:opacity-50">{s}</button>)}</div>
            {list.data && list.data.conversations.length > 0 && (
              <div className="mt-6"><p className="mb-2 text-xs font-medium text-muted">Conversations précédentes</p>
                {list.data.conversations.slice(0, 5).map((c) => <button key={c.id} onClick={() => { setLive(null); setConvId(c.id); }} className="block w-full truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-sunken">{c.title}</button>)}</div>
            )}
          </div>
        )}
        {msgs.map((m, i) => (
          <article key={i} aria-label={m.role === 'user' ? 'Votre message' : 'Réponse de Sumi'} className={`chat-message mx-auto flex w-full min-w-0 max-w-4xl ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            {m.role === 'user' ? <div className="max-w-[92%] min-w-0 rounded-2xl rounded-br-md bg-accent px-4 py-3 text-sm text-accent-ink sm:max-w-[85%]"><p className="mb-1 text-[11px] font-semibold opacity-80">Vous</p><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.content}</p></div> : (
              <div className="w-full min-w-0 max-w-full rounded-2xl rounded-bl-md border border-line bg-sunken px-4 py-3 sm:px-5">
                <p className="mb-2 flex items-center gap-2 text-xs font-semibold text-ink"><BrandMark className="size-5" />Sumi{busy && i === msgs.length - 1 && <span role="status" aria-label="Sumi écrit" className="inline-flex items-center gap-2 font-normal text-muted"><span className="sumi-typing-dot size-2 rounded-full bg-accent" aria-hidden />Écrit…</span>}</p>
                {m.content ? <Markdown onCite={(ref) => cite(m, ref)} renderCitation={(ref, label) => {
                  const source = m.sources?.find((s) => s.ref === ref);
                  return source ? <SourceCitation source={source} onOpen={() => cite(m, ref)} className="mx-0.5 rounded bg-accent-soft px-1 text-xs font-semibold text-accent no-underline hover:opacity-80">{label}</SourceCitation> : <span className="mx-0.5 text-xs text-muted">{label}</span>;
                }}>{m.content}</Markdown> : busy ? <p className="text-sm text-muted">Sumi prépare sa réponse…</p> : <p className="text-sm text-muted">Réponse interrompue ou indisponible. Vous pouvez réessayer.</p>}
                {!busy && m.content && (
                  <div className="mt-2 flex items-center gap-1">
                    <button onClick={() => void navigator.clipboard.writeText(m.content).then(() => { setCopied(i); setTimeout(() => setCopied(null), 1500); }, () => toast('Copie impossible', 'error'))} aria-label="Copier la réponse" className="rounded-md p-1.5 text-muted hover:bg-sunken">{copied === i ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}</button>
                    {i === msgs.length - 1 && <button onClick={regenerate} aria-label="Régénérer la réponse" className="rounded-md p-1.5 text-muted hover:bg-sunken"><RefreshCw className="size-3.5" /></button>}
                  </div>
                )}
                {m.sources && m.sources.length > 0 && !busy && (
                  <details className="mt-2 text-xs text-muted"><summary className="cursor-pointer select-none">{m.sources.length} source(s)</summary>
                    <ul className="mt-1.5 min-w-0 space-y-1.5">{m.sources.map((s) => <li key={s.ref} className="min-w-0"><SourceCitation source={s} onOpen={() => cite(m, s.ref)} className="flex w-full min-w-0 items-center gap-1.5 rounded-md py-1 text-left hover:text-ink"><span className="shrink-0 rounded bg-accent-soft px-1 font-semibold text-accent">{s.ref}</span><span className="shrink-0 font-mono">{fmtPos(s.startSec, s.isDoc)}</span><span className="min-w-0 flex-1 truncate">{s.title} — <span className="italic">{s.text}</span></span></SourceCitation></li>)}</ul>
                  </details>
                )}
              </div>
            )}
          </article>
        ))}
        {busy && last?.role !== 'assistant' && <div role="status" aria-label="Sumi écrit" className="mx-auto flex w-full max-w-4xl items-center gap-2 px-2 text-sm text-muted"><span className="sumi-typing-dot size-2 shrink-0 rounded-full bg-accent" aria-hidden />Sumi prépare sa réponse…</div>}
        {followUps.length > 0 && <section aria-label="Suggestions pour poursuivre" className="mx-auto w-full min-w-0 max-w-4xl">
          <p className="mb-2 text-xs font-medium text-muted">Pour aller plus loin</p>
          <div className="flex flex-wrap gap-2">{followUps.map((s) => <button key={s} disabled={disabled} onClick={() => send(s)} className="max-w-full whitespace-normal rounded-xl border border-line bg-surface px-3 py-2 text-left text-xs leading-relaxed [overflow-wrap:anywhere] hover:border-accent hover:bg-accent-soft">{s}</button>)}</div>
        </section>}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </div>
      <form aria-label="Écrire à Sumi" onSubmit={(e) => { e.preventDefault(); send(input); }} className="mx-auto w-full max-w-4xl shrink-0 border-t border-line bg-surface pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
        <div className="flex min-w-0 items-center gap-2 rounded-2xl border border-line bg-bg p-2 shadow-sm focus-within:border-accent">
        <textarea
          ref={composer} value={input} onChange={(e) => setInput(e.target.value)} rows={1} maxLength={4000} disabled={disabled || Boolean(convId && hist.isLoading)} aria-label="Votre question"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(input); } }}
          placeholder={disabled ? 'Choisissez une source…' : 'Écrivez à Sumi…'}
          className="max-h-36 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2 py-2.5 text-sm leading-relaxed outline-none focus-visible:!outline-none"
        />
        {busy ? <Button type="button" size="sm" className="size-10 shrink-0 !p-0" onClick={() => abort.current?.abort()} aria-label="Arrêter"><Square className="size-4" /></Button> : <Button type="submit" size="sm" className="size-10 shrink-0 !p-0" variant="primary" disabled={disabled || !input.trim()} aria-label="Envoyer"><Send className="size-4" /></Button>}
        </div>
        <p className="mt-2 text-center text-[11px] text-muted">Sumi peut se tromper. Vérifiez les sources. Le texte sélectionné est envoyé à l’IA.</p>
      </form>
      {last?.role === 'assistant' && busy && <span className="sr-only">Réponse en cours</span>}
    </div>
  );
}
