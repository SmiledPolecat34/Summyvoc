import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '../src/hooks/core';
import { CopyText } from '../src/components/CopyText';
import { CredentialsCard } from '../src/features/admin/credentials';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const EMAIL = 'shaina.mequignon@gmail.com';

describe('CopyText', () => {
  it('un clic copie l’adresse entière (et seulement elle) et confirme', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<ToastProvider><p><CopyText text={EMAIL} /> · 0 enreg.</p></ToastProvider>);
    fireEvent.click(screen.getByRole('button', { name: `Copier ${EMAIL}` }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(EMAIL));
    expect(await screen.findByText('Adresse copiée')).toBeTruthy();
  });

  it('repli quand l’API presse-papiers est indisponible', async () => {
    Object.assign(navigator, { clipboard: undefined });
    const exec = vi.fn().mockReturnValue(true);
    (document as unknown as { execCommand: typeof exec }).execCommand = exec;
    render(<ToastProvider><CopyText text={EMAIL} /></ToastProvider>);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(exec).toHaveBeenCalledWith('copy'));
    expect(await screen.findByText('Adresse copiée')).toBeTruthy();
  });

  it.each([true, false])('les identifiants utilisent le repli après un refus du presse-papiers (copie réussie : %s)', async (success) => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Permission refusée')) } });
    const exec = vi.fn().mockImplementation(() => {
      expect(document.querySelector('textarea')?.value).toContain('Mot de passe temporaire : Temp-Test-12345');
      return success;
    });
    (document as unknown as { execCommand: typeof exec }).execCommand = exec;
    render(<CredentialsCard name="Alice" email="alice@example.test" password="Temp-Test-12345" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copier le message complet' }));
    if (success) expect(await screen.findByText('Message copié')).toBeTruthy();
    else expect(await screen.findByRole('alert')).toHaveTextContent('La copie automatique est indisponible');
    expect(exec).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
  });
});
