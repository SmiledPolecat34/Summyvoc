import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { CONSENT_VERSION } from '@summyvoc/shared';
import { Mic } from 'lucide-react';
import { api } from '../../services/api';
import { errMsg, useAuth, useToast } from '../../hooks/core';
import { Button } from '../../components/ui';
import { hasConsented } from './consent';

const A = 'text-accent underline';
const POINTS = [
  { id: 'terms', label: <>J’ai lu et j’accepte les <a className={A} href="/legal/terms" target="_blank" rel="noopener noreferrer">conditions d’utilisation</a> et la <a className={A} href="/legal/privacy" target="_blank" rel="noopener noreferrer">politique de confidentialité</a>.</> },
  { id: 'ai', label: <>Je comprends que l’audio (le temps de la transcription) et le texte de mes enregistrements sont envoyés à un service d’IA externe pour produire transcriptions, comptes rendus, quiz et réponses du chat.</> },
  { id: 'people', label: <>Je m’engage à informer les personnes que j’enregistre et à obtenir leur accord quand la loi l’exige (<a className={A} href="/legal/recording" target="_blank" rel="noopener noreferrer">information des participants</a>).</> },
];

export default function ConsentPage() {
  const { me, refresh } = useAuth();
  const toast = useToast();
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const accept = useMutation({
    mutationFn: () => api('/auth/consent', { body: { version: CONSENT_VERSION } }),
    onSuccess: () => refresh(),
    onError: (e) => toast(errMsg(e), 'error'),
  });
  if (hasConsented(me?.user.preferences)) return <Navigate to="/" replace />;
  const all = POINTS.every((p) => checked[p.id]);

  return (
    <div className="grid min-h-full place-items-center px-4 py-12">
      <div className="w-full max-w-lg">
        <div className="mb-8 flex items-center gap-2.5"><span className="grid size-9 place-items-center rounded-xl bg-accent text-accent-ink"><Mic className="size-5" aria-hidden /></span><span className="text-lg font-semibold tracking-tight">Summyvoc</span></div>
        <h1 className="text-xl font-semibold tracking-tight">Avant de commencer</h1>
        <p className="mt-1 text-sm text-muted">Trois points à valider une fois. Vos textes restent privés : l’administrateur ne peut pas les lire, et l’audio est supprimé automatiquement au bout de 7 jours au plus.</p>
        <div className="mt-6 space-y-3">
          {POINTS.map((p) => (
            <label key={p.id} className="flex cursor-pointer items-start gap-3 rounded-lg border border-line bg-surface p-3.5 text-sm leading-relaxed">
              <input type="checkbox" className="mt-1 size-4 shrink-0 accent-[var(--accent)]" checked={Boolean(checked[p.id])} onChange={(e) => setChecked({ ...checked, [p.id]: e.target.checked })} />
              <span>{p.label}</span>
            </label>
          ))}
        </div>
        <Button variant="primary" className="mt-6 w-full" disabled={!all} loading={accept.isPending} onClick={() => accept.mutate()}>Accepter et continuer</Button>
        <p className="mt-4 text-center text-xs text-muted">Vous pourrez relire ces documents à tout moment depuis « Aide et FAQ ».</p>
      </div>
    </div>
  );
}
