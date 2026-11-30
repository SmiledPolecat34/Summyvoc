import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Tour } from '../src/features/help/Tour';
import { mockApi, renderPage } from './harness';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe('tutoriel guidé', () => {
  it.each([false, true])('parcourt les nouveautés et atteint la fin (enregistrement existant : %s)', async (hasRecording) => {
    mockApi({ 'GET /recordings': { items: hasRecording ? [{ id: 'existing', title: 'Cours' }] : [] } });
    const close = vi.fn();
    const setNavOpen = vi.fn();
    renderPage(<Tour open onClose={close} setNavOpen={setNavOpen} />);
    const visited: string[] = [];
    for (let i = 0; i < 30; i++) {
      const dialog = screen.getByRole('dialog', { name: 'Tutoriel' });
      const heading = within(dialog).getByRole('heading').textContent!;
      visited.push(heading);
      const finish = within(dialog).queryByRole('button', { name: 'Terminer' });
      if (finish) { await userEvent.click(finish); break; }
      await userEvent.click(within(dialog).getByRole('button', { name: 'Suivant' }));
      await waitFor(() => expect(within(screen.getByRole('dialog', { name: 'Tutoriel' })).getByRole('heading').textContent).not.toBe(heading));
    }
    expect(close).toHaveBeenCalledOnce();
    expect(visited).toEqual(expect.arrayContaining(['Fusionner plusieurs transcriptions', 'Vos préférences de génération', 'Gérer votre stockage', 'Signaler un problème ou proposer une idée', 'Discuter avec plusieurs sources']));
    if (hasRecording) expect(visited).toContain('Ouvrir un enregistrement');
    else expect(visited).not.toContain('Ouvrir un enregistrement');
  });

  it('reste quittable par Échap sans effectuer d’action métier', async () => {
    const calls = mockApi({ 'GET /recordings': { items: [] } });
    const close = vi.fn();
    renderPage(<Tour open onClose={close} setNavOpen={() => undefined} />);
    await userEvent.keyboard('{Escape}');
    expect(close).toHaveBeenCalledOnce();
    expect(calls.some((c) => ['POST', 'PATCH', 'DELETE'].includes(c.method))).toBe(false);
  });
});
