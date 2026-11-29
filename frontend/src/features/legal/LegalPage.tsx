import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { ArrowLeft, Check, Copy, Mic } from 'lucide-react';
import { useAuth } from '../../hooks/core';
import { LEGAL, bySlug } from './content';

/** Public pages (also reachable before login). */
export default function LegalPage() {
  const { doc: slug } = useParams();
  const { me } = useAuth();
  const doc = bySlug(slug);
  const [copied, setCopied] = useState(false);
  if (!doc) return <Navigate to="/legal/privacy" replace />;
  const template = slug === 'recording' ? doc.sections.find((s) => s.h === 'Message type à copier')?.p?.[0] : undefined;

  return (
    <div className="mx-auto max-w-3xl px-5 py-8 sm:px-8">
      <header className="mb-8 flex items-center justify-between">
        <Link to="/" className="flex items-center gap-2 font-semibold tracking-tight"><span className="grid size-7 place-items-center rounded-lg bg-accent text-accent-ink"><Mic className="size-4" aria-hidden /></span>Summyvoc</Link>
        <Link to={me ? '/help' : '/login'} className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" />{me ? 'Retour à l’aide' : 'Retour à la connexion'}</Link>
      </header>
      <nav aria-label="Documents" className="-mx-1 mb-8 flex flex-wrap gap-1">
        {LEGAL.map((d) => <Link key={d.slug} to={`/legal/${d.slug}`} aria-current={d.slug === slug ? 'page' : undefined} className={`rounded-lg px-3 py-1.5 text-sm ${d.slug === slug ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-sunken'}`}>{d.title}</Link>)}
      </nav>
      <article>
        <h1 className="text-2xl font-semibold tracking-tight">{doc.title}</h1>
        <p className="mt-1 text-sm text-muted">{doc.summary}</p>
        <div className="mt-8 space-y-8">
          {doc.sections.map((s) => (
            <section key={s.h}>
              <h2 className="mb-2 text-lg font-semibold tracking-tight">{s.h}</h2>
              {s.p?.map((t) => <p key={t} className="mb-2 leading-relaxed">{t}</p>)}
              {s.ul && <ul className="list-disc space-y-1.5 pl-5 leading-relaxed">{s.ul.map((t) => <li key={t}>{t}</li>)}</ul>}
              {template && s.h === 'Message type à copier' && (
                <button onClick={() => void navigator.clipboard.writeText(template).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); })} className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-sunken">{copied ? <><Check className="size-4" />Copié</> : <><Copy className="size-4" />Copier ce message</>}</button>
              )}
            </section>
          ))}
        </div>
        <p className="mt-12 border-t border-line pt-4 text-xs text-muted">Version du {new Date('2026-11-28').toLocaleDateString('fr-FR', { dateStyle: 'long' })}. Document type à relire et adapter par l’exploitant de l’instance.</p>
      </article>
    </div>
  );
}
