import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Bug, CheckCircle2, CircleHelp, Lightbulb, Lock, Mic, UserCog } from 'lucide-react';
import { REPORT_TYPES, REPORT_TYPE_LABELS, type ReportType } from '@summyvoc/shared';
import { api } from '../../services/api';
import { errMsg, useToast } from '../../hooks/core';
import { Button, Field, PageHeader, Textarea } from '../../components/ui';

const TYPE_UI: Record<ReportType, { icon: typeof Bug; desc: string }> = {
  BUG: { icon: Bug, desc: 'Quelque chose ne marche pas ou plante.' },
  TRANSCRIPTION: { icon: Mic, desc: 'Erreurs de transcription, résumé ou quiz de mauvaise qualité.' },
  SUGGESTION: { icon: Lightbulb, desc: 'Une fonctionnalité ou une amélioration que vous aimeriez.' },
  ACCOUNT: { icon: UserCog, desc: 'Connexion, mot de passe, droits, quotas.' },
  PRIVACY: { icon: Lock, desc: 'Vos données, leur suppression, la confidentialité.' },
  OTHER: { icon: CircleHelp, desc: 'Toute autre demande.' },
};

const MIN = 10;
const MAX = 3000;

export default function ReportPage() {
  const toast = useToast();
  const [type, setType] = useState<ReportType>('BUG');
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState<{ delivered: boolean } | null>(null);

  const send = useMutation({
    mutationFn: () => api<{ id: string; delivered: boolean }>('/reports', { body: { type, message: message.trim() } }),
    onSuccess: (r) => { setSent({ delivered: r.delivered }); setMessage(''); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const valid = message.trim().length >= MIN;
  const submit = (e: FormEvent) => { e.preventDefault(); if (valid) send.mutate(); };

  if (sent) {
    return (
      <div className="mx-auto max-w-xl">
        <PageHeader title="Signaler un problème" />
        <div role="status" className="flex flex-col items-center rounded-xl border border-line bg-surface px-6 py-12 text-center">
          <CheckCircle2 className="mb-3 size-9 text-ok" aria-hidden />
          <p className="text-lg font-semibold">Merci, votre message est bien envoyé</p>
          <p className="mt-1 max-w-sm text-sm text-muted">
            {sent.delivered ? 'Il a été transmis à l’équipe, qui pourra vous répondre à l’adresse de votre compte.' : 'Il est bien enregistré et sera traité. Vous recevrez une réponse à l’adresse de votre compte si nécessaire.'}
          </p>
          <Button className="mt-5" onClick={() => setSent(null)}>Envoyer un autre message</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Signaler un problème" sub="Un bug, une idée, une question sur vos données : écrivez-nous, le message arrive directement à l’équipe." />
      <form onSubmit={submit} className="space-y-5">
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Type de message</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {REPORT_TYPES.map((t) => {
              const { icon: Icon, desc } = TYPE_UI[t];
              return (
                <label key={t} className={`flex cursor-pointer gap-3 rounded-xl border p-3.5 transition-colors ${type === t ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:bg-sunken'}`}>
                  <input type="radio" name="report-type" className="sr-only" checked={type === t} onChange={() => setType(t)} />
                  <Icon className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
                  <span><span className="block text-sm font-medium">{REPORT_TYPE_LABELS[t]}</span><span className="block text-xs text-muted">{desc}</span></span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <Field label="Votre message" hint="Plus c’est précis, mieux c’est : ce que vous faisiez, ce que vous attendiez, ce qui s’est passé. N’écrivez jamais de mot de passe.">
          <Textarea rows={7} maxLength={MAX} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Décrivez votre demande…" />
        </Field>
        <p className={`-mt-3 text-right text-xs tabular-nums ${message.trim().length > 0 && !valid ? 'text-warn' : 'text-muted'}`}>
          {message.trim().length < MIN && message.length > 0 ? `Encore ${MIN - message.trim().length} caractère(s) minimum · ` : ''}{message.length} / {MAX}
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" loading={send.isPending} disabled={!valid}>Envoyer</Button>
          <p className="text-xs text-muted">Votre nom et l’adresse de votre compte sont joints pour qu’on puisse vous répondre.</p>
        </div>
      </form>
    </div>
  );
}
