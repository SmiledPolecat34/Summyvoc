import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, FileText, PlayCircle, Search } from 'lucide-react';
import { LEGAL, FAQ } from '../legal/content';
import { Button, Input, PageHeader } from '../../components/ui';
import { TUTORIAL_EVENT } from './Tutorial';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export default function HelpPage() {
  const [q, setQ] = useState('');
  const items = useMemo(() => {
    const n = norm(q.trim());
    return n.length < 2 ? FAQ : FAQ.filter((f) => norm(`${f.q} ${f.a}`).includes(n));
  }, [q]);
  const groups = [...new Set(items.map((i) => i.group))];

  return (
    <>
      <PageHeader title="Aide et FAQ" sub="Réponses rapides, tutoriel et documents légaux." actions={<Button onClick={() => window.dispatchEvent(new Event(TUTORIAL_EVENT))}><PlayCircle className="size-4" />Relancer le tutoriel</Button>} />
      <div className="relative mb-8 max-w-md"><Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted" aria-hidden /><Input className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher dans l’aide…" aria-label="Rechercher dans l’aide" /></div>
      <div className="grid gap-10 lg:grid-cols-[1fr_16rem]">
        <div className="space-y-8">
          {groups.length === 0 && <p className="text-sm text-muted">Aucune réponse ne correspond. Essayez d’autres mots, ou contactez l’administrateur.</p>}
          {groups.map((g) => (
            <section key={g} aria-label={g}>
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">{g}</h2>
              <div className="divide-y divide-line rounded-lg border border-line bg-surface">
                {items.filter((i) => i.group === g).map((f) => (
                  <details key={f.q} className="group" open={q.trim().length >= 2}>
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium hover:bg-sunken">{f.q}<ChevronDown className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180" aria-hidden /></summary>
                    <p className="px-4 pb-4 text-sm leading-relaxed text-muted">{f.a}</p>
                  </details>
                ))}
              </div>
            </section>
          ))}
        </div>
        <aside className="space-y-6 text-sm">
          <section><h2 className="mb-2 font-semibold">Documents</h2>
            <ul className="space-y-1">{LEGAL.map((d) => <li key={d.slug}><Link to={`/legal/${d.slug}`} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-sunken"><FileText className="size-4 text-muted" aria-hidden />{d.title}</Link></li>)}</ul></section>
          <section><h2 className="mb-2 font-semibold">Raccourcis</h2>
            <ul className="space-y-1.5 text-muted"><li><kbd className="rounded border border-line px-1.5">Ctrl</kbd> + <kbd className="rounded border border-line px-1.5">K</kbd> recherche globale</li><li><kbd className="rounded border border-line px-1.5">Entrée</kbd> envoyer dans le chat</li><li><kbd className="rounded border border-line px-1.5">Échap</kbd> fermer une fenêtre</li></ul></section>
          <p className="text-muted">Un problème qui n’est pas ici ? Contactez l’administrateur de votre instance.</p>
        </aside>
      </div>
    </>
  );
}
