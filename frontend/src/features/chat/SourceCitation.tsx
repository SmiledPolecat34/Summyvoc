import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ChatSource } from '../../services/types';
import { fmtPos } from '../../hooks/core';

export function SourceCitation({ source, onOpen, children, className }: { source: ChatSource; onOpen: () => void; children: ReactNode; className: string }) {
  const [position, setPosition] = useState<{ left: number; top: number; below: boolean } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const id = useId();
  const keep = () => { if (timer.current) clearTimeout(timer.current); };
  const close = () => { keep(); timer.current = setTimeout(() => setPosition(null), 120); };
  const show = () => {
    keep(); const r = trigger.current?.getBoundingClientRect();
    if (r) setPosition({ left: Math.max(12, Math.min(r.left, window.innerWidth - Math.min(384, window.innerWidth - 24) - 12)), top: r.top > 112 ? r.top - 8 : r.bottom + 8, below: r.top <= 112 });
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useEffect(() => {
    if (!position) return;
    const hide = () => setPosition(null);
    window.addEventListener('scroll', hide, true); window.addEventListener('resize', hide);
    return () => { window.removeEventListener('scroll', hide, true); window.removeEventListener('resize', hide); };
  }, [position]);
  return <><button ref={trigger} type="button" onMouseEnter={show} onMouseLeave={close} onFocus={show} onBlur={close} onKeyDown={(e) => { if (e.key === 'Escape') setPosition(null); }} onClick={onOpen} aria-describedby={position ? id : undefined} className={className}>{children}</button>
    {position && createPortal(<div id={id} role="tooltip" onMouseEnter={keep} onMouseLeave={close} className="fixed z-[60] w-96 max-w-[calc(100vw-24px)] rounded-xl border border-line bg-surface p-3 text-ink shadow-xl" style={{ left: position.left, top: position.top, transform: position.below ? undefined : 'translateY(-100%)' }}><p className="mb-1 truncate text-xs font-semibold" title={source.title}>{source.title} · {fmtPos(source.startSec, source.isDoc)}</p><p className="truncate text-sm text-muted" title={source.text}>{source.text}</p></div>, document.body)}
  </>;
}
