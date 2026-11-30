import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resolveGenerationPreferences } from '@summyvoc/shared';
import SettingsPage from '../src/features/auth/SettingsPage';
import { DocumentTab } from '../src/features/documents/DocumentTab';
import { mockApi, renderPage, USER } from './harness';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const generation = resolveGenerationPreferences({ summary: { kind: 'lecture', length: 'long', tone: 'pedagogical', language: 'espagnol', instructions: 'Définitions et exemples' }, studySheet: { level: 'in-depth', language: 'anglais', instructions: 'Exercices' } });
const account = { ...USER, user: { ...USER.user, preferences: { generation } } };

describe('préférences de génération', () => {
  it('préremplit les paramètres enregistrés et sauvegarde les deux types de document ensemble', async () => {
    const calls = mockApi({ 'GET /auth/me': account, 'PATCH /auth/preferences': { preferences: { generation } } });
    renderPage(<SettingsPage />);
    expect(await screen.findByLabelText('Type de compte rendu')).toHaveValue('lecture');
    expect(screen.getByLabelText('Longueur')).toHaveValue('long');
    expect(screen.getByLabelText('Ton')).toHaveValue('pedagogical');
    expect(screen.getByLabelText('Niveau de détail')).toHaveValue('in-depth');
    await userEvent.selectOptions(screen.getByLabelText('Longueur'), 'short');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les préférences' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({ generation: { summary: { length: 'short', language: 'espagnol' }, studySheet: generation.studySheet } }));
  });

  it('utilise les préférences pour un compte rendu mais permet un choix ponctuel et une consigne vide', async () => {
    const calls = mockApi({ 'GET /auth/me': account, 'GET /recordings/r1/documents': { documents: [] }, 'POST /recordings/r1/documents/generate': { job: { id: 'j1', status: 'QUEUED' } }, 'GET /jobs/j1': { job: { id: 'j1', status: 'COMPLETED', progress: 100 } } });
    renderPage(<DocumentTab recordingId="r1" type="SUMMARY" ready />);
    expect(await screen.findByLabelText('Longueur')).toHaveValue('long');
    expect(screen.getByLabelText('Langue de sortie')).toHaveValue('espagnol');
    await userEvent.selectOptions(screen.getByLabelText('Longueur'), 'short');
    await userEvent.clear(screen.getByLabelText('Instructions personnalisées (optionnel)'));
    await userEvent.click(screen.getByRole('button', { name: 'Générer le compte rendu' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ type: 'SUMMARY', length: 'short', tone: 'pedagogical', language: 'espagnol', instructions: '' }));
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('utilise des préférences distinctes pour les fiches', async () => {
    mockApi({ 'GET /auth/me': account, 'GET /recordings/r1/documents': { documents: [] } });
    renderPage(<DocumentTab recordingId="r1" type="STUDY_SHEET" ready />);
    expect(await screen.findByLabelText('Niveau de détail')).toHaveValue('in-depth');
    expect(screen.getByLabelText('Langue de sortie')).toHaveValue('anglais');
    expect(screen.getByLabelText('Instructions personnalisées (optionnel)')).toHaveValue('Exercices');
  });
});
