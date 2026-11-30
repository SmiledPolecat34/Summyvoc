import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { JobDetail } from '../src/features/jobs/JobDetail';
import { USER, mockApi, renderPage } from './harness';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const job = (over: object) => ({
  id: 'j1', type: 'TRANSCRIBE', status: 'RUNNING', progress: 20, error: null, attempts: 1, maxAttempts: 3,
  createdAt: ago(60), updatedAt: ago(0), recording: { id: 'r1', title: 'Cours', status: 'PROCESSING' },
  result: { step: 'Transcription du morceau 5 sur 19', donePieces: 4, totalPieces: 19 }, ...over,
});
const open = (j: object) => {
  mockApi({ 'GET /auth/me': USER, 'GET /jobs/j1': { job: j } });
  renderPage(<JobDetail jobId="j1" onClose={() => undefined} />);
};

describe('détail d’un traitement : estimation du temps restant', () => {
  it('affiche une estimation quand la transcription avance normalement', async () => {
    open(job({}));
    expect(await screen.findByText(/Temps restant estimé/)).toBeInTheDocument();
  });

  it('pendant la préparation (barre immobile), pas d’estimation qui s’allonge : une explication à la place', async () => {
    open(job({ result: { step: 'Préparation de l’audio : extraction du son et découpage', donePieces: 4, totalPieces: 19 } }));
    expect(await screen.findByText(/Étape de préparation/)).toBeInTheDocument();
    expect(screen.getByText(/les morceaux déjà transcrits sont conservés/)).toBeInTheDocument();
    expect(screen.queryByText(/Temps restant estimé/)).toBeNull();
  });

  it('après une pause quota (le temps écoulé inclut l’attente), l’estimation serait fausse : elle n’est pas affichée', async () => {
    open(job({ error: 'Quota IA atteint (Audio / heure (s)) : reprise vers 16:35' }));
    await screen.findByText(/Morceaux d’audio transcrits : 4 sur 19/);
    expect(screen.queryByText(/Temps restant estimé/)).toBeNull();
  });
});
