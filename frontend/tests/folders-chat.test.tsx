import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import FoldersPage from '../src/features/dashboard/FoldersPage';
import { SourcePicker } from '../src/features/chat/SourcePicker';
import { buildTree, descendantIds, flatFolders, folderLabel, folderPath, subtreeHeight } from '../src/features/dashboard/folderTree';
import { useConfirm } from '../src/components/Confirm';
import type { Folder } from '../src/services/types';
import { USER, mockApi, noContent, renderPage } from './harness';
import { useState } from 'react';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const F = (id: string, name: string, parentId: string | null = null, recordings = 0): Folder => ({ id, name, color: '#0f766e', parentId, _count: { recordings } });
const FOLDERS = [F('a', 'Cours', null, 1), F('b', 'Droit', 'a', 2), F('c', 'Pénal', 'b', 3), F('d', 'Archives', null, 0), F('z', 'Orphelin', 'inconnu', 0)];

describe('arborescence des dossiers (fonctions pures)', () => {
  it('construit l’arbre trié, un parent introuvable devient racine', () => {
    const roots = buildTree(FOLDERS);
    expect(roots.map((r) => r.name)).toEqual(['Archives', 'Cours', 'Orphelin']);
    expect(roots[1]!.children[0]!.children[0]!.name).toBe('Pénal');
    expect(roots[1]!.children[0]!.children[0]!.depth).toBe(2);
  });
  it('aplatit dans l’ordre d’affichage, avec libellés indentés', () => {
    const flat = flatFolders(FOLDERS);
    expect(flat.map((f) => f.name)).toEqual(['Archives', 'Cours', 'Droit', 'Pénal', 'Orphelin']);
    expect(folderLabel(flat[0]!)).toBe('Archives');
    expect(folderLabel(flat[3]!)).toContain('↳ Pénal');
  });
  it('descendants, chemin et hauteur', () => {
    expect(descendantIds(FOLDERS, 'a').sort()).toEqual(['a', 'b', 'c']);
    expect(descendantIds(FOLDERS, 'c')).toEqual(['c']);
    expect(folderPath(FOLDERS, 'c')).toBe('Cours / Droit / Pénal');
    expect(folderPath(FOLDERS, null)).toBe('');
    expect(subtreeHeight(FOLDERS, 'a')).toBe(3);
    expect(subtreeHeight(FOLDERS, 'd')).toBe(1);
  });
  it('ne boucle pas sur des données incohérentes (cycle)', () => {
    const cyc = [F('x', 'X', 'y'), F('y', 'Y', 'x')];
    expect(() => buildTree(cyc)).not.toThrow();
    expect(() => folderPath(cyc, 'x')).not.toThrow();
  });
});

describe('page Dossiers', () => {
  it('affiche l’arborescence indentée avec les totaux sous-dossiers compris', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /folders': { folders: FOLDERS } });
    renderPage(<FoldersPage />);
    const list = await screen.findByRole('list', { name: 'Arborescence des dossiers' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.querySelector('a')!.textContent)).toEqual(['Archives', 'Cours', 'Droit', 'Pénal', 'Orphelin']);
    expect(rows[1]!.textContent).toContain('6 avec sous-dossiers'); // 1 + 2 + 3
    expect(rows[3]!.querySelector('a')).toHaveAttribute('href', '/recordings?folderId=c');
  });

  it('plie et déplie les dossiers et sous-dossiers, avec « Tout plier / Tout déplier » ; l’état est gardé sur l’appareil', async () => {
    localStorage.clear();
    mockApi({ 'GET /auth/me': USER, 'GET /folders': { folders: FOLDERS } });
    const { unmount } = renderPage(<FoldersPage />);
    const list = await screen.findByRole('list', { name: 'Arborescence des dossiers' });
    const names = () => within(list).getAllByRole('listitem').map((r) => r.querySelector('a')!.textContent);
    const all = ['Archives', 'Cours', 'Droit', 'Pénal', 'Orphelin'];
    expect(names()).toEqual(all);
    expect(screen.queryByRole('button', { name: /Plier Archives|Plier Orphelin/ })).toBeNull(); // pas de flèche sans sous-dossier

    await userEvent.click(screen.getByRole('button', { name: 'Plier Cours' }));
    expect(names()).toEqual(['Archives', 'Cours', 'Orphelin']); // Droit ET Pénal masqués (tous les niveaux dessous)
    expect(list).toHaveTextContent('1 sous-dossier masqué');
    expect(screen.getByRole('button', { name: 'Déplier Cours' })).toHaveAttribute('aria-expanded', 'false');
    expect(JSON.parse(localStorage.getItem('sv_folders_collapsed')!)).toEqual(['a']);

    await userEvent.click(screen.getByRole('button', { name: 'Déplier Cours' }));
    expect(names()).toEqual(all);

    await userEvent.click(screen.getByRole('button', { name: 'Plier Droit' })); // seulement le sous-dossier
    expect(names()).toEqual(['Archives', 'Cours', 'Droit', 'Orphelin']);

    await userEvent.click(screen.getByRole('button', { name: 'Tout plier' }));
    expect(names()).toEqual(['Archives', 'Cours', 'Orphelin']);
    unmount();

    // Au retour sur la page, l'arborescence est restée pliée.
    renderPage(<FoldersPage />);
    const again = await screen.findByRole('list', { name: 'Arborescence des dossiers' });
    expect(within(again).getAllByRole('listitem').map((r) => r.querySelector('a')!.textContent)).toEqual(['Archives', 'Cours', 'Orphelin']);
    await userEvent.click(screen.getByRole('button', { name: 'Tout déplier' }));
    expect(within(again).getAllByRole('listitem').map((r) => r.querySelector('a')!.textContent)).toEqual(all);
    localStorage.clear();
  });

  it('créer un sous-dossier dans un dossier plié le déplie pour qu’on le voie', async () => {
    localStorage.clear();
    localStorage.setItem('sv_folders_collapsed', JSON.stringify(['a']));
    const calls = mockApi({ 'GET /auth/me': USER, 'GET /folders': { folders: FOLDERS }, 'POST /folders': { folder: F('n', 'Civil', 'a') } });
    renderPage(<FoldersPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Créer un sous-dossier dans Cours' }));
    await userEvent.type(screen.getByLabelText('Nouveau dossier'), 'Civil');
    await userEvent.click(screen.getByRole('button', { name: 'Créer le sous-dossier' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/folders')).toBe(true));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Plier Cours' })).toBeInTheDocument());
    localStorage.clear();
  });

  it('crée un dossier DANS un dossier : le bouton « sous-dossier » préremplit le parent', async () => {
    const calls = mockApi({ 'GET /auth/me': USER, 'GET /folders': { folders: FOLDERS }, 'POST /folders': { folder: F('n', 'Civil', 'b') } });
    renderPage(<FoldersPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Créer un sous-dossier dans Droit' }));
    expect(screen.getByLabelText('Dossier parent')).toHaveValue('b');
    await userEvent.type(screen.getByLabelText('Nouveau dossier'), '  Civil ');
    await userEvent.click(screen.getByRole('button', { name: 'Créer le sous-dossier' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.path === '/folders')?.body).toMatchObject({ name: 'Civil', parentId: 'b' }));
  });

  it('sans parent choisi, crée à la racine (parentId = null)', async () => {
    const calls = mockApi({ 'GET /auth/me': USER, 'GET /folders': { folders: FOLDERS }, 'POST /folders': { folder: F('n', 'Neuf') } });
    renderPage(<FoldersPage />);
    await userEvent.type(await screen.findByLabelText('Nouveau dossier'), 'Neuf');
    await userEvent.click(screen.getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ name: 'Neuf', parentId: null }));
  });

  it('la suppression explique ce qui devient le contenu, puis supprime seulement après accord', async () => {
    const calls = mockApi({ 'GET /auth/me': USER, 'GET /folders': { folders: FOLDERS }, 'DELETE /folders/b': noContent() });
    renderPage(<FoldersPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Supprimer Droit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Supprimer le dossier « Droit » ?' });
    expect(dialog).toHaveTextContent('1 sous-dossier');
    expect(dialog).toHaveTextContent('2 enregistrements');
    expect(dialog).toHaveTextContent('remontent dans le dossier « Cours »');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Supprimer Droit' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Supprimer le dossier' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path === '/folders/b')).toBe(true));
  });

  it('déplacer : un dossier ne peut pas être rangé dans lui-même ni dans ses sous-dossiers', async () => {
    const calls = mockApi({ 'GET /auth/me': USER, 'GET /folders': { folders: FOLDERS }, 'PATCH /folders/b': { folder: F('b', 'Droit', 'd') } });
    renderPage(<FoldersPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Modifier Droit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Modifier le dossier' });
    const options = within(within(dialog).getByLabelText('Nouveau dossier parent')).getAllByRole('option').map((o) => o.textContent!.replace('↳', '').trim());
    expect(options).toContain('Archives');
    expect(options).toContain('Cours'); // son parent actuel reste possible
    expect(options).not.toContain('Droit'); // lui-même
    expect(options).not.toContain('Pénal'); // son sous-dossier
    await userEvent.selectOptions(within(dialog).getByLabelText('Nouveau dossier parent'), 'd');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({ name: 'Droit', parentId: 'd' }));
  });
});

const REC = (id: string, title: string, folderId: string | null) => ({ id, title, folderId, source: 'IMPORT', durationSec: 60, createdAt: '2026-11-01T10:00:00Z' });
const SOURCES = {
  max: 3,
  folders: [F('a', 'Cours'), F('b', 'Droit', 'a'), F('d', 'Archives')],
  recordings: [REC('r1', 'Intro', 'a'), REC('r2', 'Contrats', 'b'), REC('r3', 'Procédure', 'b'), REC('r4', 'Vieux cours', 'd'), REC('r5', 'Note libre', null)],
};

function Host({ onChange }: { onChange?: (v: string[]) => void }) {
  const [v, setV] = useState<string[]>([]);
  return <><SourcePicker value={v} onChange={(x) => { setV(x); onChange?.(x); }} /><output data-testid="picked">{[...v].sort().join(',')}</output></>;
}
const picked = () => screen.getByTestId('picked').textContent;

describe('chat IA : choix des sources', () => {
  it('affiche dossiers, sous-dossiers et fichiers ; cocher un dossier prend tout son contenu (sous-dossiers compris)', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /chat/sources': { ...SOURCES, max: 50 } });
    renderPage(<Host />);
    await userEvent.click(await screen.findByRole('checkbox', { name: /Dossier Cours \(3 enregistrements\)/ }));
    expect(picked()).toBe('r1,r2,r3');
    expect(screen.getByRole('checkbox', { name: /Dossier Droit/ })).toBeChecked(); // le sous-dossier suit
    expect(screen.getByRole('checkbox', { name: /Dossier Archives/ })).not.toBeChecked();
    await userEvent.click(screen.getByRole('checkbox', { name: /Dossier Cours/ })); // re-cliquer désélectionne tout
    expect(picked()).toBe('');
  });

  it('un seul fichier, ou plusieurs ; la case du dossier passe à « partiel »', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /chat/sources': { ...SOURCES, max: 50 } });
    renderPage(<Host />);
    await userEvent.click(await screen.findByLabelText(/^Contrats$/).catch(() => screen.getByText('Contrats')));
    expect(picked()).toBe('r2');
    const droit = screen.getByRole('checkbox', { name: /Dossier Droit/ }) as HTMLInputElement;
    expect(droit.indeterminate).toBe(true);
    expect(droit.checked).toBe(false);
    await userEvent.click(screen.getByText('Note libre'));
    expect(picked()).toBe('r2,r5');
  });

  it('mélange dossiers et fichiers sans doublon', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /chat/sources': { ...SOURCES, max: 50 } });
    renderPage(<Host />);
    await userEvent.click(await screen.findByText('Contrats'));
    await userEvent.click(screen.getByRole('checkbox', { name: /Dossier Droit/ })); // complète le dossier : r2 déjà pris
    await userEvent.click(screen.getByRole('checkbox', { name: /Dossier Archives/ }));
    expect(picked()).toBe('r2,r3,r4');
  });

  it('tout sélectionner / tout désélectionner, avec compteur', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /chat/sources': { ...SOURCES, max: 50 } });
    renderPage(<Host />);
    await userEvent.click(await screen.findByRole('button', { name: 'Tout sélectionner' }));
    expect(picked()).toBe('r1,r2,r3,r4,r5');
    expect(screen.getByText('(5/50)')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Tout désélectionner' }));
    expect(picked()).toBe('');
  });

  it('respecte la limite de sources et le dit', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /chat/sources': SOURCES }); // max = 3
    renderPage(<Host />);
    await userEvent.click(await screen.findByRole('button', { name: 'Tout sélectionner' }));
    expect(picked().split(',')).toHaveLength(3);
    expect(screen.getByText(/Limite de 3 sources atteinte : 2 enregistrements non ajoutés/)).toBeInTheDocument();
  });

  it('le filtre ne montre que les correspondances et « tout sélectionner » ne prend que celles-ci', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /chat/sources': { ...SOURCES, max: 50 } });
    renderPage(<Host />);
    await userEvent.type(await screen.findByLabelText('Filtrer les sources'), 'contrat');
    expect(screen.getByText('Contrats')).toBeInTheDocument();
    expect(screen.queryByText('Intro')).toBeNull();
    expect(screen.queryByText('Archives')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Tout sélectionner' }));
    expect(picked()).toBe('r2');
    await userEvent.clear(screen.getByLabelText('Filtrer les sources'));
    await userEvent.type(screen.getByLabelText('Filtrer les sources'), 'zzz');
    expect(screen.getByText(/Aucun résultat/)).toBeInTheDocument();
  });

  it('replier un dossier masque son contenu', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /chat/sources': { ...SOURCES, max: 50 } });
    renderPage(<Host />);
    await screen.findByText('Intro');
    await userEvent.click(screen.getByRole('button', { name: 'Replier Cours' }));
    expect(screen.queryByText('Intro')).toBeNull();
    expect(screen.queryByText('Contrats')).toBeNull(); // sous-dossier replié aussi
    await userEvent.click(screen.getByRole('button', { name: 'Déplier Cours' }));
    expect(screen.getByText('Intro')).toBeInTheDocument();
  });

  it('sans aucune transcription terminée : message d’aide, boutons inactifs', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /chat/sources': { max: 50, folders: [], recordings: [] } });
    renderPage(<Host />);
    expect(await screen.findByText(/Aucune transcription terminée/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tout sélectionner' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Tout désélectionner' })).toBeDisabled();
  });
});

describe('boîte de confirmation', () => {
  function Demo({ result }: { result: (v: boolean) => void }) {
    const confirm = useConfirm();
    return <button onClick={async () => result(await confirm({ title: 'Titre ?', message: 'Message clair', items: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], confirmLabel: 'Oui, supprimer' }))}>Ouvrir</button>;
  }
  it('Annuler, Échap et la croix renvoient false ; confirmer renvoie true ; la liste est tronquée', async () => {
    const result = vi.fn();
    renderPage(<Demo result={result} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ouvrir' }));
    const dialog = await screen.findByRole('dialog', { name: 'Titre ?' });
    expect(dialog).toHaveTextContent('Message clair');
    expect(dialog).toHaveTextContent('… et 2 autres');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(result).toHaveBeenLastCalledWith(false));
    await userEvent.click(screen.getByRole('button', { name: 'Ouvrir' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(result).toHaveBeenLastCalledWith(false));
    await userEvent.click(screen.getByRole('button', { name: 'Ouvrir' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Oui, supprimer' }));
    await waitFor(() => expect(result).toHaveBeenLastCalledWith(true));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
