import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyToClipboard } from '../../components/CopyText';

const U = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const L = 'abcdefghijkmnpqrstuvwxyz';
const D = '23456789';

/** 16 random characters (crypto RNG), no look-alike characters, always upper + lower + digit. */
export function generatePassword(): string {
  const pick = (set: string) => set[crypto.getRandomValues(new Uint32Array(1))[0]! % set.length]!;
  const chars = [pick(U), pick(L), pick(D), ...Array.from({ length: 13 }, () => pick(U + L + D))];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0]! % (i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join('');
}

export function credentialsMessage(name: string, email: string, password: string): string {
  const url = window.location.origin;
  return `Bonjour ${name},

Ton accès à Summyvoc est prêt.

Adresse : ${url}
Identifiant (e-mail) : ${email}
Mot de passe temporaire : ${password}

À la première connexion, Summyvoc te demandera de choisir ton propre mot de passe (12 caractères minimum, avec majuscule, minuscule et chiffre). Fais-le tout de suite, puis supprime ce message.

Quelques repères :
- Utilise Chrome ou Edge pour enregistrer (micro, son de l'ordinateur ou d'un onglet).
- Informe toujours les participants avant d'enregistrer une conversation.
- L'audio est envoyé à l'IA pour la transcription puis supprimé du serveur ; le texte reste privé (l'administrateur ne peut pas le lire).
- Tu peux aussi importer un fichier audio ou vidéo depuis « Importer un fichier ».`;
}

/** Click anywhere on the block to copy the whole ready-to-send message. */
export function CredentialsCard({ name, email, password }: { name: string; email: string; password: string }) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const msg = credentialsMessage(name, email, password);
  const copy = async () => {
    setCopyError(false);
    if (await copyToClipboard(msg)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } else setCopyError(true);
  };
  return (
    <div>
      <button type="button" onClick={() => void copy()} aria-label="Copier le message complet" className="group w-full rounded-lg border border-line bg-sunken p-3 text-left hover:border-accent">
        <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed">{msg}</pre>
        <span className="mt-2 flex items-center gap-1.5 text-xs font-medium text-accent">{copied ? <><Check className="size-3.5" />Message copié</> : <><Copy className="size-3.5" />Cliquer pour copier tout le message</>}</span>
      </button>
      {copyError && <p role="alert" className="mt-2 text-xs text-danger">La copie automatique est indisponible. Sélectionnez le message pour le copier manuellement.</p>}
      <p className="mt-2 text-xs text-muted">Ce mot de passe n’est affiché qu’ici : copiez-le maintenant. Il est temporaire et devra être changé à la première connexion.</p>
    </div>
  );
}
