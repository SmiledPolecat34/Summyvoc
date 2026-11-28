import { useEffect, useRef, useState } from 'react';
import { BookOpen, FileUp, MessageSquare, Mic, Plug, Search, ShieldCheck, Sparkles, type LucideIcon } from 'lucide-react';
import { Button } from '../../components/ui';

export const TUTORIAL_EVENT = 'sv:tutorial';

const STEPS: { icon: LucideIcon; title: string; body: string[] }[] = [
  { icon: Sparkles, title: 'Bienvenue sur Summyvoc', body: ['Enregistrez ou importez une conversation : Summyvoc la transcrit, puis l’IA en tire un compte rendu, une fiche de révision, un quiz, et répond à vos questions.', 'Ce tutoriel dure une minute. Vous pourrez le relancer depuis « Aide et FAQ ».'] },
  { icon: Mic, title: 'Enregistrer', body: ['« Nouvel enregistrement » propose quatre sources : micro, audio de l’ordinateur, audio d’un onglet, ou micro + ordinateur pour une réunion Teams.', 'Utilisez Chrome ou Edge, testez l’audio avant de démarrer, et prévenez toujours les participants.'] },
  { icon: FileUp, title: 'Importer un fichier', body: ['Glissez un fichier audio ou vidéo (MP3, WAV, M4A, MP4…) dans « Importer un fichier ». Seul le son est utilisé.', 'La transcription arrive par tranches ; vous pouvez quitter la page pendant le traitement.'] },
  { icon: BookOpen, title: 'Transformer en documents', body: ['Sur la page d’un enregistrement : Compte rendu, Fiche de révision, Quiz et Flashcards. Chaque document est modifiable et versionné.', 'Régénérer ne perd jamais votre travail : l’ancienne version reste restaurable.'] },
  { icon: MessageSquare, title: 'Discuter avec vos enregistrements', body: ['Le Chat IA répond en citant ses sources [S1], [S2]. Cliquez sur une citation pour ouvrir le passage exact.', 'Vous pouvez interroger plusieurs enregistrements à la fois.'] },
  { icon: Search, title: 'Tout retrouver', body: ['Ctrl + K cherche dans vos titres, transcriptions, comptes rendus et fiches, sans tenir compte des accents.', 'Rangez vos enregistrements dans des dossiers et marquez vos favoris.'] },
  { icon: Plug, title: 'Exporter', body: ['PDF, Word, Markdown, texte ou sous-titres SRT depuis l’onglet « Exports ».', 'Connectez Notion dans « Intégrations » pour y envoyer vos documents automatiquement.'] },
  { icon: ShieldCheck, title: 'Vos données', body: ['Vos textes sont privés : l’administrateur ne les lit pas. L’audio n’est pas conservé.', 'Vous pouvez tout supprimer depuis les Paramètres. Les limites quotidiennes sont visibles en bas du menu.'] },
];

/** Mount only while visible (state resets on each opening). */
export function Tutorial({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <TutorialDialog onClose={onClose} /> : null;
}

function TutorialDialog({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const s = STEPS[i]!;
  const last = i === STEPS.length - 1;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Tutoriel" className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-lg">
        <div className="mb-4 grid size-11 place-items-center rounded-xl bg-accent-soft text-accent"><s.icon className="size-5" aria-hidden /></div>
        <p className="text-xs text-muted">Étape {i + 1} sur {STEPS.length}</p>
        <h2 className="mt-1 text-lg font-semibold tracking-tight">{s.title}</h2>
        <div className="mt-2 space-y-2 text-sm leading-relaxed text-muted">{s.body.map((b) => <p key={b}>{b}</p>)}</div>
        <div className="mt-5 flex gap-1" aria-hidden>{STEPS.map((_, k) => <span key={k} className={`h-1 flex-1 rounded-full ${k <= i ? 'bg-accent' : 'bg-sunken'}`} />)}</div>
        <div className="mt-5 flex items-center gap-2">
          <Button variant="ghost" onClick={onClose}>Passer le tutoriel</Button>
          <span className="flex-1" />
          {i > 0 && <Button onClick={() => setI(i - 1)}>Précédent</Button>}
          <Button variant="primary" onClick={() => (last ? onClose() : setI(i + 1))}>{last ? 'Terminer' : 'Suivant'}</Button>
        </div>
      </div>
    </div>
  );
}
