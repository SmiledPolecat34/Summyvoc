import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QuotaPanel } from '../src/features/dashboard/QuotaPanel';
import type { QuotaModel, QuotaOverview, QuotaWindow } from '../src/services/types';
import { mockApi, renderPage } from './harness';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const win = (key: string, limit: number, used: number): QuotaWindow => ({ key, label: key === 'rpd' ? 'Requêtes / jour' : 'Audio / jour (s)', limit, safeLimit: Math.floor(limit * 0.85), used, remaining: limit - used, resetsAt: null, source: 'estimate' });

function model(keys: number, over: Partial<QuotaModel> = {}): QuotaModel {
  return {
    model: 'whisper-large-v3-turbo', kind: 'transcription', role: 'primary', availableNow: true, nextAvailableAt: null, limiting: null, reported: null,
    windows: [win('rpd', 2000 * keys, 8), win('audioPerDay', 28800 * keys, 480)],
    keyCount: keys,
    perKey: Array.from({ length: keys }, (_, i) => ({ label: `Clé ${i + 1}`, invalid: false, availableNow: true, nextAvailableAt: null, windows: [win('rpd', 2000, i === 0 ? 8 : 0), win('audioPerDay', 28800, i === 0 ? 480 : 0)] })),
    ...over,
  };
}
const overview = (keys: number, m: QuotaModel): QuotaOverview => ({
  keys: { count: keys, labels: Array.from({ length: keys }, (_, i) => `Clé ${i + 1}`) }, margin: 0.85, segmentSeconds: 240,
  models: [m], queue: { queued: 0, running: 0, waitingQuota: 0, nextResumeAt: null },
});

describe('panneau des quotas IA', () => {
  it('avec plusieurs clés : annonce la rotation, le quota total et le détail par clé', async () => {
    mockApi({ 'GET /ai/quotas': overview(3, model(3)) });
    renderPage(<QuotaPanel />);
    expect(await screen.findByText(/rotation sur 3 clés/)).toBeInTheDocument();
    expect(screen.getByText(/Capacité estimée sur 3 clés/)).toBeInTheDocument();
    // la barre « Requêtes / jour » affiche la limite cumulée (3 × 2000)
    expect(screen.getAllByRole('meter', { name: 'Requêtes / jour' })).toHaveLength(1);
    expect(screen.getByText(/8 \/ 6\s?000/)).toBeInTheDocument();
    const details = screen.getByText('Détail par clé (3)').closest('details')!;
    await userEvent.click(screen.getByText('Détail par clé (3)'));
    for (const l of ['Clé 1', 'Clé 2', 'Clé 3']) expect(within(details).getByText(l)).toBeInTheDocument();
    expect(within(details).getAllByText('Disponible')).toHaveLength(3);
  });

  it('une clé saturée ou refusée est signalée dans le détail, sans masquer les autres', async () => {
    const m = model(3);
    m.perKey![0] = { ...m.perKey![0]!, availableNow: false, nextAvailableAt: new Date(Date.now() + 60_000).toISOString() };
    m.perKey![1] = { ...m.perKey![1]!, invalid: true, availableNow: false };
    mockApi({ 'GET /ai/quotas': overview(3, m) });
    renderPage(<QuotaPanel />);
    await userEvent.click(await screen.findByText('Détail par clé (3)'));
    expect(screen.getByText(/Saturée/)).toBeInTheDocument();
    expect(screen.getByText('Refusée par le fournisseur')).toBeInTheDocument();
    expect(screen.getAllByText('Disponible')).toHaveLength(2); // le modèle (une clé reste libre) + la clé 3
  });

  it('avec une seule clé : aucun bruit (pas de rotation ni de détail par clé)', async () => {
    mockApi({ 'GET /ai/quotas': overview(1, model(1, { perKey: undefined })) });
    renderPage(<QuotaPanel />);
    expect(await screen.findByText('whisper-large-v3-turbo')).toBeInTheDocument();
    expect(screen.queryByText(/rotation sur/)).toBeNull();
    expect(screen.queryByText(/Quota total/)).toBeNull();
    expect(screen.queryByText(/Détail par clé/)).toBeNull();
  });

  it('ne contient jamais de clé d’API dans ce qui est affiché', async () => {
    mockApi({ 'GET /ai/quotas': overview(2, model(2)) });
    const { container } = renderPage(<QuotaPanel />);
    await screen.findByText(/rotation sur 2 clés/);
    expect(container.textContent).not.toMatch(/gsk_/);
  });

  it('affiche les mesures réelles dans la bonne clé, sans les confondre avec le total ou le quota audio', async () => {
    const m = model(2);
    const measured = { limitRequestsDay: 2000, remainingRequestsDay: 1993, limitTokensMinute: null, remainingTokensMinute: null, observedAt: new Date().toISOString(), lastLimitHit: null, lastError: null, lastLimitAt: null, blockedUntil: null };
    m.perKey![0]!.reported = measured;
    m.perKey![1]!.reported = { ...measured, remainingRequestsDay: 1888 };
    m.reported = { ...measured, remainingRequestsDay: 777 }; // obsolete model-level field must not be displayed
    mockApi({ 'GET /ai/quotas': overview(2, m) });
    renderPage(<QuotaPanel />);
    await userEvent.click(await screen.findByText('Détail par clé (2)'));
    const first = screen.getByText('Clé 1').closest('li')!;
    const second = screen.getByText('Clé 2').closest('li')!;
    expect(within(first).getByText(/Requêtes \/ jour restantes : 1\s?993 \/ 2\s?000/)).toBeInTheDocument();
    expect(within(second).getByText(/Requêtes \/ jour restantes : 1\s?888 \/ 2\s?000/)).toBeInTheDocument();
    expect(within(first).queryByText(/1\s?888/)).toBeNull();
    expect(screen.queryByText(/777/)).toBeNull();
    expect(within(first).getByText(/solde audio n’est pas fourni/)).toBeInTheDocument();
  });

  it('montre la marge utilisable et le motif horaire pour chaque clé', async () => {
    const m = model(2);
    m.windows = [{ ...win('audioPerHour', 14400, 12180), label: 'Audio / heure (s)' }];
    m.perKey![0] = { ...m.perKey![0]!, limiting: 'Audio / heure (s)', availableNow: false, windows: [{ ...win('audioPerHour', 7200, 6100), label: 'Audio / heure (s)' }] };
    mockApi({ 'GET /ai/quotas': overview(2, m) });
    renderPage(<QuotaPanel />);
    await userEvent.click(await screen.findByText('Détail par clé (2)'));
    const first = screen.getByText('Clé 1').closest('li')!;
    expect(within(first).getByText('Motif de l’attente : Audio / heure')).toBeInTheDocument();
    expect(within(first).getByText(/avant marge < 1 min/)).toBeInTheDocument();
    expect(within(first).getByText(/Aucune mesure Groq attribuable/)).toBeInTheDocument();
  });

  it('convertit les quotas audio en minutes ou heures et minutes dans le total et par clé', async () => {
    const m = model(2);
    m.windows = [{ ...win('audioPerHour', 14400, 3360), label: 'Audio / heure (s)' }, win('audioPerDay', 57600, 17640)];
    m.perKey![0]!.windows = [win('audioPerDay', 28800, 17640)];
    mockApi({ 'GET /ai/quotas': overview(2, m) });
    renderPage(<QuotaPanel />);
    await userEvent.click(await screen.findByText('Détail par clé (2)'));
    expect(screen.getByText(/56 min \/ 4 h · reste 3 h 4 min/)).toBeInTheDocument();
    expect(screen.getByText(/4 h 54 min \/ 16 h · reste 11 h 6 min/)).toBeInTheDocument();
    const first = screen.getByText('Clé 1').closest('li')!;
    expect(within(first).getByText(/4 h 54 min \/ 8 h/)).toBeInTheDocument();
    expect(screen.queryByText(/Audio \/ heure \(s\)/)).toBeNull();
  });
});
