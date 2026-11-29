import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '../src/hooks/core';
import { CopyText } from '../src/components/CopyText';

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
});
