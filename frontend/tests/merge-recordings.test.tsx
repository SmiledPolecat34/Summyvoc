import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MergeRecordingsDialog } from '../src/features/transcription/MergeRecordingsDialog';
import RecordingsList from '../src/features/transcription/RecordingsList';
import type { Recording } from '../src/services/types';
import { apiError, mockApi, renderPage } from './harness';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const rec = (id: string, title: string, extra: Partial<Recording> = {}): Recording => ({
  id, title, source: 'IMPORT', status: 'COMPLETED', language: 'fr', durationSec: 60, favorite: false,
  tags: [], folderId: null, metadata: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...extra,
});
const a = rec('a', 'Première partie');
const b = rec('b', 'Deuxième partie');

describe('fusion des transcriptions', () => {
  it('sélectionne plusieurs transcriptions audio terminées depuis la bibliothèque', async () => {
    mockApi({ 'GET /recordings': { items: [a, b, rec('c', 'Autre'), rec('pdf', 'Document', { source: 'DOCUMENT' }), rec('work', 'En cours', { status: 'PROCESSING' })], total: 5 }, 'GET /folders': { folders: [] } });
    renderPage(<RecordingsList mode="all" />);
    expect(await screen.findByRole('button', { name: 'Fusionner (0)' })).toBeDisabled();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Sélectionner Première partie pour la fusion' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Sélectionner Deuxième partie pour la fusion' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Sélectionner Autre pour la fusion' }));
    expect(screen.queryByRole('checkbox', { name: /Document|En cours/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Fusionner (3)' }));
    expect(screen.getByRole('dialog', { name: 'Fusionner des transcriptions' })).toBeInTheDocument();
  });

  it('envoie l’ordre choisi et garde les originales par défaut', async () => {
    const calls = mockApi({ 'POST /recordings/merge': { recording: rec('merged', 'Cours complet') } });
    const close = vi.fn();
    renderPage(<MergeRecordingsDialog recordings={[a, b]} onClose={close} />);
    const handle = screen.getByRole('button', { name: 'Déplacer Première partie' });
    handle.focus();
    await userEvent.keyboard('{ArrowDown}');
    const ordered = screen.getByRole('list');
    expect(within(ordered).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['1.Deuxième partie', '2.Première partie']);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    await userEvent.clear(screen.getByRole('textbox', { name: 'Titre de la transcription fusionnée' }));
    await userEvent.type(screen.getByRole('textbox'), 'Cours complet');
    await userEvent.click(screen.getByRole('button', { name: /^Fusionner$/ }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ recordingIds: ['b', 'a'], title: 'Cours complet', deleteOriginals: false });
  });

  it('ne supprime les originales que si la confirmation explicite est validée', async () => {
    const calls = mockApi({ 'POST /recordings/merge': { recording: rec('merged', 'Fusion') } });
    renderPage(<MergeRecordingsDialog recordings={[a, b]} onClose={() => undefined} />);
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(screen.getByRole('button', { name: /^Fusionner$/ }));
    const confirmation = await screen.findByRole('dialog', { name: 'Fusionner et supprimer les originales ?' });
    expect(within(confirmation).getByText(/quiz et conversations/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.click(within(confirmation).getByRole('button', { name: 'Annuler' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: /^Fusionner$/ }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Fusionner et supprimer les originales ?' })).getByRole('button', { name: 'Fusionner et supprimer' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ deleteOriginals: true }));
  });

  it('affiche le refus du serveur et conserve le formulaire pour correction', async () => {
    mockApi({ 'POST /recordings/merge': apiError(409, 'Attendez la fin des traitements associés') });
    const close = vi.fn();
    renderPage(<MergeRecordingsDialog recordings={[a, b]} onClose={close} />);
    await userEvent.click(screen.getByRole('button', { name: /^Fusionner$/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Attendez la fin des traitements associés');
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveValue('Première partie + Deuxième partie');
  });

  it('déplace trois éléments avec la poignée et restaure l’ordre si le geste est annulé', () => {
    vi.stubGlobal('PointerEvent', MouseEvent);
    renderPage(<MergeRecordingsDialog recordings={[a, b, rec('c', 'Troisième partie')]} onClose={() => undefined} />);
    const list = screen.getByRole('list', { name: 'Ordre des transcriptions' });
    const last = screen.getByText('Troisième partie').closest('li')!;
    const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => last });
    try {
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Déplacer Première partie' }), { button: 0, pointerId: 1 });
      fireEvent.pointerMove(list, { clientX: 100, clientY: 100, pointerId: 1 });
      expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['1.Deuxième partie', '2.Troisième partie', '3.Première partie']);
      fireEvent.pointerCancel(list, { pointerId: 1 });
      expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('1.Première partie');
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Déplacer Première partie' }), { button: 0, pointerId: 2 });
      fireEvent.pointerMove(list, { clientX: 100, clientY: 100, pointerId: 2 });
      fireEvent.pointerUp(list, { pointerId: 2 });
      expect(within(list).getAllByRole('listitem')[2]).toHaveTextContent('3.Première partie');
      expect(screen.getByRole('button', { name: /^Fusionner$/ })).toBeEnabled();
    } finally {
      if (original) Object.defineProperty(document, 'elementFromPoint', original);
      else Reflect.deleteProperty(document, 'elementFromPoint');
    }
  });
});
