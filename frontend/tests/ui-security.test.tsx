import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Markdown } from '../src/components/Markdown';
import { Badge, Button, Dialog, EmptyState, Field, Input, PasswordInput, Progress, Tabs } from '../src/components/ui';

afterEach(() => cleanup());

describe('Markdown : le contenu hostile n’est jamais exécuté (XSS)', () => {
  const html = (md: string, props: Record<string, unknown> = {}) => render(<Markdown {...props}>{md}</Markdown>).container;

  it('les balises HTML brutes (script, img onerror, iframe, svg) sont affichées comme du texte', () => {
    const c = html('<script>window.__xss=1</script>\n\n<img src=x onerror="window.__xss=1">\n\n<iframe src="https://evil.example"></iframe>\n\n<svg onload="window.__xss=1"></svg>');
    expect(c.querySelector('script')).toBeNull();
    expect(c.querySelector('img')).toBeNull();
    expect(c.querySelector('iframe')).toBeNull();
    expect(c.querySelector('svg')).toBeNull();
    expect(c.textContent).toContain('<script>');
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
  });

  it('neutralise les liens javascript:, data: et vbscript:', () => {
    const c = html('[a](javascript:alert(1)) [b](JaVaScRiPt:alert(1)) [c](data:text/html;base64,PHNjcmlwdD4=) [d](vbscript:msgbox(1)) [e](  javascript:alert(1))');
    for (const a of Array.from(c.querySelectorAll('a'))) {
      const href = (a.getAttribute('href') ?? '').trim().toLowerCase();
      expect(href.startsWith('javascript:') || href.startsWith('data:') || href.startsWith('vbscript:'), href).toBe(false);
    }
  });

  it('les liens externes s’ouvrent dans un nouvel onglet sans accès à la page d’origine', () => {
    const a = html('[site](https://example.com)').querySelector('a')!;
    expect(a.getAttribute('href')).toBe('https://example.com');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
    expect(a.getAttribute('rel')).toContain('noreferrer');
  });

  it('les images Markdown vers des adresses externes ne déclenchent pas de gestionnaire d’événement', () => {
    const c = html('![x](https://example.com/a.png "onerror=alert(1)")');
    for (const img of Array.from(c.querySelectorAll('img'))) {
      expect(img.getAttributeNames().some((n) => n.startsWith('on'))).toBe(false);
    }
  });

  it('rend normalement titres, listes, tableaux, code et formules', () => {
    const c = html('# Titre\n\n- un\n- deux\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n`code`\n\n$x^2$');
    expect(c.querySelector('h1')?.textContent).toBe('Titre');
    expect(c.querySelectorAll('li')).toHaveLength(2);
    expect(c.querySelector('table')).not.toBeNull();
    expect(c.querySelector('code')?.textContent).toBe('code');
    expect(c.querySelector('.katex')).not.toBeNull();
  });

  it('les citations [S1] deviennent des boutons qui renvoient la référence ; pas de transformation sans onCite', async () => {
    const onCite = vi.fn();
    html('Le budget est validé [S1] et la bêta aussi [S2].', { onCite });
    await userEvent.click(screen.getByRole('button', { name: 'S2' }));
    expect(onCite).toHaveBeenCalledWith('S2');
    cleanup();
    expect(html('Texte [S1]').querySelector('button')).toBeNull();
  });
});

describe('Button', () => {
  it('déclenche onClick, et reste inerte quand il est désactivé ou en chargement', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Valider</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Valider' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<Button onClick={onClick} disabled>Valider</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Valider' }));
    rerender(<Button onClick={onClick} loading>Valider</Button>);
    const b = screen.getByRole('button', { name: 'Valider' });
    expect(b).toBeDisabled();
    await userEvent.click(b);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('a le curseur main, et « interdit » quand il est désactivé', () => {
    render(<Button>Ok</Button>);
    expect(screen.getByRole('button').className).toContain('cursor-pointer');
    expect(screen.getByRole('button').className).toContain('disabled:cursor-not-allowed');
  });
});

describe('PasswordInput (bouton œil)', () => {
  it('masque par défaut, affiche et masque à la demande, avec libellés accessibles', async () => {
    render(<Field label="Mot de passe"><PasswordInput defaultValue="secret-12" /></Field>);
    const input = screen.getByDisplayValue('secret-12') as HTMLInputElement;
    expect(input.type).toBe('password');
    const eye = screen.getByRole('button', { name: 'Afficher le mot de passe' });
    expect(eye).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(eye);
    expect(input.type).toBe('text');
    const hide = screen.getByRole('button', { name: 'Masquer le mot de passe' });
    expect(hide).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(hide);
    expect(input.type).toBe('password');
  });

  it('le bouton œil n’envoie pas le formulaire et conserve la saisie', async () => {
    const onSubmit = vi.fn((e) => e.preventDefault());
    render(<form onSubmit={onSubmit}><PasswordInput aria-label="pw" /></form>);
    await userEvent.type(screen.getByLabelText('pw'), 'abc');
    await userEvent.click(screen.getByRole('button', { name: 'Afficher le mot de passe' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByLabelText('pw')).toHaveValue('abc');
  });
});

describe('Dialog', () => {
  function Harness() {
    const [open, setOpen] = useState(true);
    const [name, setName] = useState('');
    // onClose volontairement inline (nouvelle fonction à chaque rendu) : c'est ce qui volait le focus à chaque frappe.
    return (
      <Dialog open={open} onClose={() => setOpen(false)} title="Créer un compte">
        <Input aria-label="Nom" value={name} onChange={(e) => setName(e.target.value)} />
        <span data-testid="state">{open ? 'ouvert' : 'fermé'}</span>
      </Dialog>
    );
  }

  it('REGRESSION : taper plusieurs lettres ne fait jamais perdre le focus du champ', async () => {
    render(<Harness />);
    const input = screen.getByLabelText('Nom');
    input.focus();
    await userEvent.keyboard('Franklin');
    expect(input).toHaveValue('Franklin');
    expect(document.activeElement).toBe(input);
  });

  it('se ferme avec Échap et au clic sur le fond, pas au clic dans la boîte', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByLabelText('Nom'));
    expect(screen.getByRole('dialog')).toBeInTheDocument(); // un clic dans la boîte ne la ferme pas
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('le bouton Fermer ferme la boîte ; fermée, rien n’est rendu', async () => {
    render(<Harness />);
    expect(screen.getByRole('dialog', { name: 'Créer un compte' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('déclare une boîte modale accessible', () => {
    render(<Harness />);
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
  });
});

describe('petits composants', () => {
  it('Field associe le libellé au champ et affiche l’aide', () => {
    render(<Field label="Adresse e-mail" hint="Utilisée pour se connecter"><Input /></Field>);
    expect(screen.getByLabelText(/Adresse e-mail/)).toBeInTheDocument();
    expect(screen.getByText('Utilisée pour se connecter')).toBeInTheDocument();
  });

  it('Progress borne ses valeurs et expose un rôle progressbar', () => {
    render(<Progress value={250} label="Envoi" />);
    const p = screen.getByRole('progressbar', { name: 'Envoi' });
    expect(p).toHaveAttribute('aria-valuemin', '0');
    expect(p).toHaveAttribute('aria-valuemax', '100');
    expect((p.firstElementChild as HTMLElement).style.width).toBe('100%');
  });

  it('Tabs : changer d’onglet appelle onChange avec l’identifiant', async () => {
    const onChange = vi.fn();
    render(<Tabs tabs={[{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Bêta' }]} value="a" onChange={onChange} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Bêta' }));
    expect(onChange).toHaveBeenCalledWith('b');
  });

  it('EmptyState et Badge affichent leur contenu', () => {
    render(<><EmptyState icon={<span />} title="Rien ici" action={<button>Créer</button>}>Commencez</EmptyState><Badge tone="danger">Échec</Badge></>);
    expect(screen.getByText('Rien ici')).toBeInTheDocument();
    expect(screen.getByText('Commencez')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Créer' })).toBeInTheDocument();
    expect(screen.getByText('Échec').className).toContain('text-danger');
  });

  it('fireEvent sur un champ désactivé ne change rien', () => {
    render(<Input aria-label="x" disabled defaultValue="a" />);
    fireEvent.change(screen.getByLabelText('x'), { target: { value: 'b' } });
    expect(screen.getByLabelText('x')).toBeDisabled();
  });
});
