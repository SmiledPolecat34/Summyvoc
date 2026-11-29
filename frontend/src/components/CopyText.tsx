import { useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { useToast } from '../hooks/core';

/** Copie `text` dans le presse-papiers (API moderne, avec repli pour les contextes où elle est indisponible). */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* refusé : on tente le repli */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** Texte cliquable : un clic copie `text` en entier (ex. une adresse e-mail), avec confirmation. */
export function CopyText({ text, children, label = 'Adresse copiée', className = '' }: { text: string; children?: ReactNode; label?: string; className?: string }) {
  const toast = useToast();
  const [done, setDone] = useState(false);
  const copy = async () => {
    if (await copyToClipboard(text)) {
      setDone(true);
      toast(label, 'ok');
      setTimeout(() => setDone(false), 1500);
    } else toast('Copie impossible : sélectionnez le texte à la main.', 'error');
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      title="Cliquer pour copier"
      aria-label={`Copier ${text}`}
      className={`inline-flex max-w-full items-center gap-1 rounded text-left hover:text-ink hover:underline ${className}`}
    >
      <span className={className.includes('truncate') ? 'truncate' : 'break-all'}>{children ?? text}</span>
      {done && <Check className="size-3.5 shrink-0 text-ok" aria-hidden />}
    </button>
  );
}
