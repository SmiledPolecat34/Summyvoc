import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { followUpSuggestions } from '../src/features/chat/suggestions';
import { SourcePicker } from '../src/features/chat/SourcePicker';
import StudyHub from '../src/features/study/StudyHub';
import { CommandPalette } from '../src/features/search/CommandPalette';
import { mockApi, renderPage, USER, apiError } from './harness';

describe('suggestions de suivi de Sumi', () => {
  it('s’appuie sur le titre de la dernière réponse et évite une question déjà posée', () => {
    const messages = [{ role: 'user' as const, content: 'Quels points de cette réponse dois-je retenir en priorité ?' }, { role: 'assistant' as const, content: '## Le contrat\nUne explication [S1].' }];
    const suggestions = followUpSuggestions(messages);
    expect(suggestions).toHaveLength(3);
    expect(suggestions[0]).toContain('Le contrat');
    expect(suggestions).not.toContain(messages[0]!.content);
    const next = followUpSuggestions([...messages, { role: 'user', content: suggestions[0]! }, { role: 'assistant', content: 'Une autre explication.' }]);
    expect(next).not.toEqual(suggestions);
    expect(next).not.toContain(suggestions[0]);
  });
  it('n’affiche pas de suivi avant une réponse disponible', () => {
    expect(followUpSuggestions([])).toEqual([]);
    expect(followUpSuggestions([{ role: 'user', content: 'Bonjour' }])).toEqual([]);
    expect(followUpSuggestions([{ role: 'assistant', content: '' }])).toEqual([]);
  });
});

it('la désélection globale conserve les sources initiales tout en permettant de retirer les ajouts', async () => {
  mockApi({ 'GET /auth/me': USER, 'GET /chat/sources': { max: 50, folders: [], recordings: [{ id: 'r1', title: 'Cours initial', folderId: null }, { id: 'r2', title: 'Annexe', folderId: null }] } });
  function Host() { const [ids, setIds] = useState(['r1', 'r2']); return <><SourcePicker value={ids} onChange={setIds} locked={['r1']} /><output>{ids.join(',')}</output></>; }
  renderPage(<Host />);
  expect(await screen.findByRole('checkbox', { name: 'Cours initial' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: 'Tout désélectionner' }));
  expect(screen.getByRole('status')).toHaveTextContent('r1');
  expect(screen.getByRole('checkbox', { name: 'Cours initial' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'Annexe' })).not.toBeChecked();
});

it('la page Quiz charge son squelette puis son contenu sans référence manquante', async () => {
  let finish!: (v: unknown) => void;
  mockApi({ 'GET /auth/me': USER, 'GET /quizzes': () => new Promise((resolve) => { finish = resolve; }) });
  renderPage(<StudyHub />);
  expect(screen.getByRole('status', { name: 'Chargement en cours' })).toHaveAttribute('aria-busy', 'true');
  await waitFor(() => expect(finish).toBeDefined());
  finish({ quizzes: [] });
  expect(await screen.findByText('Aucun quiz')).toBeInTheDocument();
  expect(screen.queryByRole('status', { name: 'Chargement en cours' })).not.toBeInTheDocument();
});

it('une recherche en erreur affiche un message et conserve les filtres utilisables', async () => {
  mockApi({ 'GET /auth/me': USER, 'GET /search': () => apiError(500, 'Indisponible') });
  renderPage(<CommandPalette open onClose={vi.fn()} />);
  await userEvent.type(screen.getByRole('combobox', { name: 'Rechercher' }), 'contrat');
  expect(await screen.findByRole('alert')).toHaveTextContent('La recherche est indisponible');
  await userEvent.click(screen.getByRole('button', { name: 'Filtres' }));
  expect(screen.getByLabelText('Langue')).toBeVisible();
});
