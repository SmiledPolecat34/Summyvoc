import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RecordingPage from '../src/features/transcription/RecordingPage';
import { USER, mockApi, noContent, renderPage } from './harness';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const REC = {
  id: 'r1', title: 'Cours de droit', source: 'IMPORT', language: 'fr', durationSec: 3200, status: 'COMPLETED', favorite: false, tags: [], folderId: null,
  metadata: {}, createdAt: '2026-11-30T10:00:00Z', updatedAt: '2026-11-30T11:00:00Z',
};
const detail = (audio: unknown) => ({ recording: REC, documents: [], jobs: [], exports: [], folder: null, audio });
const open = () => renderPage(<RecordingPage />, { route: '/recordings/r1', path: '/recordings/:id' });

describe('audio conservé sur la fiche d’un enregistrement', () => {
  it('propose de télécharger l’audio (lien direct) et indique la date de suppression automatique', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /folders': { folders: [] }, 'GET /recordings/r1': detail({ bytes: 25 * 1024 * 1024, expiresAt: '2026-12-07T11:00:00Z' }) });
    open();
    const panel = await screen.findByRole('region', { name: 'Audio conservé' });
    expect(panel).toHaveTextContent('25,0 Mo');
    expect(panel).toHaveTextContent('Supprimé automatiquement le');
    expect(within(panel).getByRole('link', { name: /Télécharger l’audio/ })).toHaveAttribute('href', '/api/recordings/r1/audio');
  });

  it('supprime l’audio seul après confirmation, en rappelant que la transcription est conservée', async () => {
    const calls = mockApi({ 'GET /auth/me': USER, 'GET /folders': { folders: [] }, 'GET /recordings/r1': detail({ bytes: 1024 * 1024, expiresAt: '2026-12-07T11:00:00Z' }), 'DELETE /recordings/r1/audio': noContent() });
    open();
    const panel = await screen.findByRole('region', { name: 'Audio conservé' });
    await userEvent.click(within(panel).getByRole('button', { name: 'Supprimer l’audio' }));
    const dialog = await screen.findByRole('dialog', { name: 'Supprimer l’audio ?' });
    expect(dialog).toHaveTextContent('conservés');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false); // rien sans accord
    await userEvent.click(within(panel).getByRole('button', { name: 'Supprimer l’audio' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Supprimer l’audio' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path === '/recordings/r1/audio')).toBe(true));
  });

  it('sans audio conservé (supprimé, expiré ou stockage non configuré), aucun bloc n’est affiché', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /folders': { folders: [] }, 'GET /recordings/r1': detail(null) });
    open();
    await screen.findByDisplayValue('Cours de droit');
    expect(screen.queryByRole('region', { name: 'Audio conservé' })).toBeNull();
  });
});
