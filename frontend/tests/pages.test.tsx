import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Login from '../src/features/auth/Login';
import SettingsPage from '../src/features/auth/SettingsPage';
import ReportPage from '../src/features/report/ReportPage';
import StoragePage from '../src/features/storage/StoragePage';
import { ReportsPanel } from '../src/features/admin/ReportsPanel';
import { NotionImportPanel } from '../src/features/integrations/NotionImportPanel';
import { TranscriptionOptions, useTranscriptionOptions } from '../src/features/recording/TranscriptionOptions';
import { useAuth } from '../src/hooks/core';
import { USER, ADMIN, apiError, mockApi, noContent, renderPage, type Handler } from './harness';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
// Les confirmations sont de vraies boîtes de dialogue (plus de window.confirm) : window.confirm ne doit plus jamais être appelé.
const nativeConfirm = vi.fn(() => true);
beforeEach(() => { nativeConfirm.mockClear(); vi.spyOn(window, 'confirm').mockImplementation(nativeConfirm); });

const WhoAmI = () => { const { me, loading } = useAuth(); return <span data-testid="who">{loading ? 'chargement' : me ? me.user.name : 'anonyme'}</span>; };

describe('connexion', () => {
  it('affiche la raison d’un refus serveur sans quitter la page', async () => {
    mockApi({ 'GET /auth/me': apiError(401, 'Authentification requise', 'UNAUTHORIZED'), 'POST /auth/login': apiError(401, 'Identifiants invalides ou compte désactivé', 'UNAUTHORIZED') });
    renderPage(<Login />);
    await userEvent.type(await screen.findByLabelText('Adresse e-mail'), 'alice@test.io');
    await userEvent.type(screen.getByLabelText('Mot de passe', { exact: true }), 'faux-mot-de-passe');
    await userEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Identifiants invalides ou compte désactivé');
    expect(screen.getByRole('button', { name: 'Se connecter' })).toBeEnabled();
  });

  it('un blocage anti brute force affiche le message générique', async () => {
    mockApi({ 'GET /auth/me': apiError(401, 'x'), 'POST /auth/login': apiError(429, 'Trop de tentatives. Réessayez dans quelques minutes.', 'TOO_MANY_ATTEMPTS') });
    renderPage(<Login />);
    await userEvent.type(await screen.findByLabelText('Adresse e-mail'), 'alice@test.io');
    await userEvent.type(screen.getByLabelText('Mot de passe', { exact: true }), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Trop de tentatives');
  });

  it('envoie e-mail et mot de passe saisis, puis redirige une fois connecté', async () => {
    let logged = false;
    const calls = mockApi({
      'GET /auth/me': () => (logged ? USER : apiError(401, 'x')),
      'POST /auth/login': () => { logged = true; return { user: USER.user }; },
    });
    renderPage(<Login />, { route: '/login', path: '/login' });
    await userEvent.type(await screen.findByLabelText('Adresse e-mail'), 'alice@test.io');
    await userEvent.type(screen.getByLabelText('Mot de passe', { exact: true }), 'Vert-Lumineux-42');
    await userEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
    await waitFor(() => expect(screen.getByTestId('elsewhere')).toBeInTheDocument()); // redirigé vers l'accueil
    expect(calls.find((c) => c.path === '/auth/login')!.body).toEqual({ email: 'alice@test.io', password: 'Vert-Lumineux-42' });
  });

  it('le mot de passe est masqué par défaut et visible à la demande', async () => {
    mockApi({ 'GET /auth/me': apiError(401, 'x') });
    renderPage(<Login />);
    const pw = await screen.findByLabelText('Mot de passe', { exact: true });
    await userEvent.type(pw, 'secret');
    expect(pw).toHaveAttribute('type', 'password');
    await userEvent.click(screen.getByRole('button', { name: 'Afficher le mot de passe' }));
    expect(pw).toHaveAttribute('type', 'text');
  });

  it('déjà connecté : on est renvoyé vers l’accueil', async () => {
    mockApi({ 'GET /auth/me': USER });
    renderPage(<Login />, { route: '/login', path: '/login' });
    expect(await screen.findByTestId('elsewhere')).toBeInTheDocument();
  });
});

describe('paramètres : changement de mot de passe', () => {
  const type = async (label: string, value: string) => userEvent.type(await screen.findByLabelText(label, { exact: true }), value);
  const rule = (name: string) => screen.getByText(name).closest('li')!;

  it('affiche l’avertissement du premier mot de passe imposé par l’administrateur', async () => {
    mockApi({ 'GET /auth/me': { ...USER, user: { ...USER.user, mustChangePassword: true } } });
    renderPage(<SettingsPage />);
    expect(await screen.findByText(/défini par un administrateur/)).toBeInTheDocument();
  });

  it('les règles passent au vert une à une ; le bouton reste grisé jusqu’à ce que tout soit valide', async () => {
    mockApi({ 'GET /auth/me': USER });
    renderPage(<SettingsPage />);
    const button = await screen.findByRole('button', { name: 'Modifier' });
    expect(button).toBeDisabled();
    await type('Mot de passe actuel', 'Ancien-Secret-1');
    await type('Nouveau mot de passe', 'abc');
    expect(rule('12 caractères minimum')).toHaveClass('text-muted');
    expect(rule('Une minuscule')).toHaveClass('text-ok');
    expect(rule('Une majuscule')).toHaveClass('text-muted');
    expect(button).toBeDisabled();
    await userEvent.clear(screen.getByLabelText('Nouveau mot de passe', { exact: true }));
    await type('Nouveau mot de passe', 'Vert-Lumineux-42');
    for (const r of ['12 caractères minimum', 'Une majuscule', 'Une minuscule', 'Un chiffre', 'Différent du mot de passe actuel']) expect(rule(r), r).toHaveClass('text-ok');
    expect(rule('Les deux saisies sont identiques')).toHaveClass('text-muted');
    expect(button).toBeDisabled(); // il manque encore la confirmation
    await type('Retapez le nouveau mot de passe', 'Vert-Lumineux-42');
    expect(rule('Les deux saisies sont identiques')).toHaveClass('text-ok');
    expect(button).toBeEnabled();
  });

  it('refuse une suite évidente (qwerty…) même avec majuscule, minuscule et chiffre', async () => {
    mockApi({ 'GET /auth/me': USER });
    renderPage(<SettingsPage />);
    await type('Mot de passe actuel', 'Ancien-Secret-1');
    await type('Nouveau mot de passe', 'Qwertyuiop12w');
    await type('Retapez le nouveau mot de passe', 'Qwertyuiop12w');
    expect(rule('Pas de suite évidente (qwerty, 123456, password…)')).toHaveClass('text-muted');
    expect(screen.getByRole('button', { name: 'Modifier' })).toBeDisabled();
  });

  it('une confirmation différente affiche une erreur explicite', async () => {
    mockApi({ 'GET /auth/me': USER });
    renderPage(<SettingsPage />);
    await type('Nouveau mot de passe', 'Vert-Lumineux-42');
    await type('Retapez le nouveau mot de passe', 'Vert-Lumineux-4');
    expect(screen.getByRole('alert')).toHaveTextContent('ne sont pas identiques');
  });

  it('un mot de passe actuel identique au nouveau est signalé', async () => {
    mockApi({ 'GET /auth/me': USER });
    renderPage(<SettingsPage />);
    await type('Mot de passe actuel', 'Vert-Lumineux-42');
    await type('Nouveau mot de passe', 'Vert-Lumineux-42');
    expect(rule('Différent du mot de passe actuel')).toHaveClass('text-muted');
  });

  it('succès : envoie les bons champs, confirme et vide le formulaire', async () => {
    const calls = mockApi({ 'GET /auth/me': USER, 'POST /auth/change-password': noContent() });
    renderPage(<SettingsPage />);
    await type('Mot de passe actuel', 'Ancien-Secret-1');
    await type('Nouveau mot de passe', 'Vert-Lumineux-42');
    await type('Retapez le nouveau mot de passe', 'Vert-Lumineux-42');
    await userEvent.click(screen.getByRole('button', { name: 'Modifier' }));
    expect(await screen.findByText('Mot de passe modifié')).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/auth/change-password')!.body).toEqual({ currentPassword: 'Ancien-Secret-1', newPassword: 'Vert-Lumineux-42' });
    expect(screen.getByLabelText('Nouveau mot de passe', { exact: true })).toHaveValue('');
    expect(screen.getByLabelText('Retapez le nouveau mot de passe', { exact: true })).toHaveValue('');
  });

  it('REGRESSION : un mauvais « mot de passe actuel » affiche l’erreur SANS déconnecter l’utilisateur', async () => {
    mockApi({ 'GET /auth/me': USER, 'POST /auth/change-password': apiError(401, 'Mot de passe actuel incorrect', 'BAD_PASSWORD') });
    renderPage(<SettingsPage />, { extra: <WhoAmI /> });
    await type('Mot de passe actuel', 'Faux-Faux-Faux-1');
    await type('Nouveau mot de passe', 'Vert-Lumineux-42');
    await type('Retapez le nouveau mot de passe', 'Vert-Lumineux-42');
    await userEvent.click(screen.getByRole('button', { name: 'Modifier' }));
    expect(await screen.findByText('Mot de passe actuel incorrect')).toBeInTheDocument();
    expect(screen.getByTestId('who')).toHaveTextContent('Alice'); // toujours connecté
  });

  it('au contraire, une vraie session expirée (401) renvoie à l’état déconnecté', async () => {
    mockApi({ 'GET /auth/me': USER, 'POST /auth/change-password': apiError(401, 'Authentification requise', 'UNAUTHORIZED') });
    renderPage(<SettingsPage />, { extra: <WhoAmI /> });
    await type('Mot de passe actuel', 'Ancien-Secret-1');
    await type('Nouveau mot de passe', 'Vert-Lumineux-42');
    await type('Retapez le nouveau mot de passe', 'Vert-Lumineux-42');
    await userEvent.click(screen.getByRole('button', { name: 'Modifier' }));
    await waitFor(() => expect(screen.getByTestId('who')).toHaveTextContent('anonyme'));
  });

  it('« se déconnecter partout » ouvre une boîte de confirmation, puis ferme toutes les sessions', async () => {
    const calls = mockApi({ 'GET /auth/me': USER, 'POST /auth/logout-all': noContent() });
    renderPage(<SettingsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Se déconnecter partout' }));
    const dialog = await screen.findByRole('dialog', { name: 'Se déconnecter partout ?' });
    expect(dialog).toHaveTextContent('toutes vos sessions'.replace('toutes', 'Toutes'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('dialog', { name: 'Se déconnecter partout ?' })).toBeNull();
    expect(calls.some((c) => c.path === '/auth/logout-all')).toBe(false); // refus de la confirmation
    await userEvent.click(screen.getByRole('button', { name: 'Se déconnecter partout' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Se déconnecter partout ?' })).getByRole('button', { name: 'Se déconnecter partout' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/auth/logout-all')).toBe(true));
    expect(nativeConfirm).not.toHaveBeenCalled();
  });
});

describe('signaler un problème', () => {
  it('propose les six types, « bug » par défaut', async () => {
    mockApi({ 'GET /auth/me': USER });
    renderPage(<ReportPage />);
    const radios = await screen.findAllByRole('radio');
    expect(radios).toHaveLength(6);
    expect(radios[0]).toBeChecked();
    for (const l of ['Bug / problème technique', 'Idée / amélioration', 'Compte ou accès', 'Données personnelles / confidentialité']) expect(screen.getByText(l)).toBeInTheDocument();
  });

  it('le bouton reste grisé sous 10 caractères et le compteur guide la saisie', async () => {
    mockApi({ 'GET /auth/me': USER });
    renderPage(<ReportPage />);
    const send = await screen.findByRole('button', { name: 'Envoyer' });
    expect(send).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/Votre message/), 'court');
    expect(screen.getByText(/Encore 5 caractère/)).toBeInTheDocument();
    expect(send).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/Votre message/), ' mais maintenant assez long');
    expect(send).toBeEnabled();
  });

  it('envoie le type choisi et le message sans espaces superflus, puis remercie', async () => {
    const calls = mockApi({ 'GET /auth/me': USER, 'POST /reports': { id: 'r1', delivered: true } });
    renderPage(<ReportPage />);
    await userEvent.click(await screen.findByRole('radio', { name: /Idée/ }));
    await userEvent.type(screen.getByLabelText(/Votre message/), '   Exporter les quiz en PDF svp   ');
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByText(/votre message est bien envoyé/)).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/reports')!.body).toEqual({ type: 'SUGGESTION', message: 'Exporter les quiz en PDF svp' });
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer un autre message' }));
    expect(screen.getByLabelText(/Votre message/)).toHaveValue('');
  });

  it('n’affiche jamais l’adresse du destinataire ; message honnête si l’e-mail n’est pas parti', async () => {
    mockApi({ 'GET /auth/me': USER, 'POST /reports': { id: 'r1', delivered: false } });
    const { container } = renderPage(<ReportPage />);
    await userEvent.type(await screen.findByLabelText(/Votre message/), 'Un message assez long.');
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByText(/bien enregistré/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/@gmail|@example|resend/i);
  });

  it('une limite atteinte (429) s’affiche et le message saisi est conservé', async () => {
    mockApi({ 'GET /auth/me': USER, 'POST /reports': apiError(429, 'Vous avez déjà envoyé 5 signalements cette heure. Réessayez un peu plus tard.', 'RATE_LIMITED') });
    renderPage(<ReportPage />);
    await userEvent.type(await screen.findByLabelText(/Votre message/), 'Un message assez long.');
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByText(/déjà envoyé 5 signalements/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Votre message/)).toHaveValue('Un message assez long.');
  });
});

describe('stockage', () => {
  const MB = 1024 * 1024;
  const data = (used: number) => ({
    quotaBytes: 100 * MB, usedBytes: used, remainingBytes: Math.max(0, 100 * MB - used),
    breakdown: { transcripts: used * 0.6, documents: used * 0.3, flashcards: used * 0.05, quizzes: used * 0.03, chats: used * 0.01, other: used * 0.01 },
    recordings: [
      { id: 'r1', title: 'Gros cours', source: 'IMPORT', status: 'COMPLETED', durationSec: 3600, createdAt: '2026-11-20T10:00:00Z', folderName: 'Droit', transcriptBytes: 900_000, documentBytes: 100_000, flashcardBytes: 5_000, totalBytes: 1_005_000 },
      { id: 'r2', title: 'Petite note', source: 'IMPORT', status: 'COMPLETED', durationSec: 60, createdAt: '2026-11-25T10:00:00Z', folderName: null, transcriptBytes: 2_000, documentBytes: 0, flashcardBytes: 0, totalBytes: 2_500 },
      { id: 'r3', title: 'Échoué', source: 'IMPORT', status: 'FAILED', durationSec: 0, createdAt: '2026-11-26T10:00:00Z', folderName: null, transcriptBytes: 0, documentBytes: 0, flashcardBytes: 0, totalBytes: 300 },
    ],
  });

  it('affiche utilisé, restant, quota et la répartition par type', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /storage': data(25 * MB) });
    renderPage(<StoragePage />);
    expect(await screen.findByText('25,0 Mo')).toBeInTheDocument();
    expect(screen.getByText(/utilisés sur 100 Mo/)).toBeInTheDocument();
    expect(screen.getByText('75,0 Mo')).toBeInTheDocument();
    for (const l of ['Transcriptions', 'Comptes rendus et fiches', 'Flashcards', 'Quiz', 'Sumi']) expect(screen.getByText(l)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Stockage utilisé' })).toHaveAttribute('aria-valuenow', '25');
  });

  it('classe les enregistrements du plus volumineux au plus petit, avec leur état', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /storage': data(MB) });
    renderPage(<StoragePage />);
    await screen.findByText('Gros cours');
    const rows = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[1]!.textContent);
    expect(rows[0]).toContain('Gros cours');
    expect(rows[2]).toContain('Échoué');
    expect(screen.getByText('Échec')).toBeInTheDocument();
  });

  it('avertit à 80 % puis bloque l’alarme à 100 %', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /storage': data(85 * MB) });
    const { unmount } = renderPage(<StoragePage />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('se remplit'));
    unmount();
    mockApi({ 'GET /auth/me': USER, 'GET /storage': data(100 * MB) });
    renderPage(<StoragePage />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Stockage plein'));
  });

  it('supprime la sélection après confirmation détaillée (et seulement elle) ; rien si l’on annule', async () => {
    const calls = mockApi({ 'GET /auth/me': USER, 'GET /storage': data(MB), 'POST /storage/recordings/delete': { deleted: 2 } });
    renderPage(<StoragePage />);
    await screen.findByText('Gros cours');
    const del = screen.getByRole('button', { name: 'Supprimer' });
    expect(del).toBeDisabled(); // rien de sélectionné
    await userEvent.click(screen.getByRole('checkbox', { name: 'Sélectionner Gros cours' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Sélectionner Échoué' }));
    await userEvent.click(screen.getByRole('button', { name: /Supprimer \(2\)/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Supprimer 2 enregistrements ?' });
    expect(dialog).toHaveTextContent('irréversible');
    expect(dialog).toHaveTextContent('Gros cours'); // la liste de ce qui va être supprimé
    expect(dialog).toHaveTextContent('Échoué');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(calls.some((c) => c.path === '/storage/recordings/delete')).toBe(false); // confirmation refusée
    await userEvent.click(screen.getByRole('button', { name: /Supprimer \(2\)/ }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Supprimer définitivement' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/storage/recordings/delete')).toBe(true));
    expect(calls.find((c) => c.path === '/storage/recordings/delete')!.body).toEqual({ ids: ['r1', 'r3'] });
    expect(nativeConfirm).not.toHaveBeenCalled();
  });

  it('le bouton « Tout sélectionner » coche tout ; tout supprimer exige de taper SUPPRIMER', async () => {
    const calls = mockApi({ 'GET /auth/me': USER, 'GET /storage': data(MB), 'POST /storage/recordings/delete': { deleted: 3 } });
    renderPage(<StoragePage />);
    await screen.findByText('Gros cours');
    await userEvent.click(screen.getByRole('button', { name: 'Tout sélectionner (3)' }));
    expect(screen.getByRole('button', { name: /Supprimer \(3\)/ })).toBeEnabled();
    expect(screen.getByText(/3 sélectionnés/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tout désélectionner' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: /Supprimer \(3\)/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Supprimer TOUS vos enregistrements ?' });
    const confirmBtn = within(dialog).getByRole('button', { name: 'Supprimer définitivement' });
    expect(confirmBtn).toBeDisabled(); // garde-fou : il faut recopier le mot
    await userEvent.type(within(dialog).getByLabelText('Tapez SUPPRIMER pour confirmer'), 'supprim');
    expect(confirmBtn).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText('Tapez SUPPRIMER pour confirmer'), 'er');
    expect(confirmBtn).toBeEnabled();
    await userEvent.click(confirmBtn);
    await waitFor(() => expect(calls.find((c) => c.path === '/storage/recordings/delete')?.body).toEqual({ ids: expect.arrayContaining(['r1', 'r3']) }));
    // « Tout désélectionner » remet tout à zéro
  });

  it('stockage cloud : liste l’audio conservé, alerte à la limite, et ne libère qu’après confirmation', async () => {
    const cloud = {
      enabled: true, usedBytes: 1_153_434, limitBytes: MB, serviceUsedPct: 85, retentionDays: 7,
      items: [
        { recordingId: 'r3', title: 'Échoué', status: 'FAILED', bytes: 1_153_434, awaitingFile: true, busy: false, expiresAt: '2026-12-07T10:00:00Z', downloadable: false },
        { recordingId: 'r9', title: 'En pause quota', status: 'QUOTA_WAIT', bytes: 1000, awaitingFile: false, busy: true, expiresAt: '2026-12-07T10:00:00Z', downloadable: false },
        { recordingId: 'r1', title: 'Gros cours', status: 'COMPLETED', bytes: 500, awaitingFile: false, busy: false, expiresAt: '2026-12-07T10:00:00Z', downloadable: true },
      ],
    };
    const calls = mockApi({ 'GET /auth/me': USER, 'GET /storage': { ...data(MB), cloud }, 'POST /storage/cloud/release': { released: 1, skipped: 0, cloud: { enabled: true, usedBytes: 0, limitBytes: MB, serviceUsedPct: 0, items: [] } } });
    renderPage(<StoragePage />);
    const section = await screen.findByRole('region', { name: 'Stockage cloud' });
    expect(section).toHaveTextContent('supprimé automatiquement 7 jours au plus après la transcription');
    expect(section).toHaveTextContent('Vous pouvez le supprimer avant');
    expect(section).toHaveTextContent('Limite atteinte : vos nouveaux imports sont bloqués');
    expect(section).toHaveTextContent('rempli à 85 %');
    expect(section).toHaveTextContent('En attente du fichier audio');
    expect(section).toHaveTextContent('suppressible une fois la transcription terminée'); // le traitement en cours
    expect(section).toHaveTextContent('Supprimé automatiquement le'); // audio d'une transcription terminée : date d'expiration
    expect(within(section).getByRole('progressbar', { name: 'Stockage cloud utilisé' })).toHaveAttribute('aria-valuenow', '100');
    // Téléchargement possible seulement pour l'audio d'une transcription terminée (lien direct, aucun JavaScript).
    const links = within(section).getAllByRole('link', { name: 'Télécharger' });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', '/api/recordings/r1/audio');
    const [free, busy] = within(section).getAllByRole('button', { name: 'Supprimer' });
    expect(busy).toBeDisabled(); // jamais la copie d'un traitement en cours
    await userEvent.click(free!);
    const dialog = await screen.findByRole('dialog', { name: 'Supprimer ce fichier audio du cloud ?' });
    expect(dialog).toHaveTextContent('conservés'); // l'enregistrement et sa transcription ne sont pas supprimés
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(calls.some((c) => c.path === '/storage/cloud/release')).toBe(false);
    await userEvent.click(free!);
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Supprimer du cloud' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/storage/cloud/release')?.body).toEqual({ ids: ['r3'] }));
  });

  it('sans stockage cloud configuré, la section n’apparaît pas', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /storage': { ...data(MB), cloud: { enabled: false } } });
    renderPage(<StoragePage />);
    await screen.findByText('Gros cours');
    expect(screen.queryByRole('region', { name: 'Stockage cloud' })).toBeNull();
  });

  it('« Tout désélectionner » vide la sélection', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /storage': data(MB) });
    renderPage(<StoragePage />);
    await screen.findByText('Gros cours');
    await userEvent.click(screen.getByRole('button', { name: 'Tout sélectionner (3)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Tout désélectionner' }));
    expect(screen.getByRole('button', { name: 'Supprimer' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Tout sélectionner (3)' })).toBeInTheDocument();
  });

  it('« tout sélectionner » et les boutons de nettoyage reflètent le contenu réel', async () => {
    const calls = mockApi({ 'GET /auth/me': USER, 'GET /storage': { ...data(MB), breakdown: { ...data(MB).breakdown, quizzes: 0, chats: 4096 } }, 'POST /storage/purge': data(MB) });
    renderPage(<StoragePage />);
    await screen.findByText('Gros cours');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tout sélectionner' }));
    expect(screen.getByRole('button', { name: /Supprimer \(3\)/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Vider les quiz/ })).toBeDisabled(); // 0 octet à libérer
    await userEvent.click(screen.getByRole('button', { name: /Vider les chats/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Vider toutes vos conversations ?' });
    expect(dialog).toHaveTextContent('irréversible');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Supprimer définitivement' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/storage/purge')?.body).toEqual({ what: 'chats' }));
  });
});

describe('administration : signalements', () => {
  const reports = [
    { id: 'a', type: 'BUG', message: 'Le bouton ne répond pas', userAgent: 'x', emailStatus: 'SENT', emailError: null, createdAt: '2026-11-28T10:00:00Z', user: { name: 'Rocks', email: 'rocks@example.test' } },
    { id: 'b', type: 'SUGGESTION', message: 'Ajouter un mode sombre', userAgent: 'x', emailStatus: 'FAILED', emailError: 'Resend 422 : domaine non vérifié', createdAt: '2026-11-29T10:00:00Z', user: { name: 'Shaina', email: 'shaina@example.test' } },
    { id: 'c', type: 'OTHER', message: 'Question', userAgent: 'x', emailStatus: 'NOT_CONFIGURED', emailError: 'Envoi non configuré sur le serveur (RESEND_API_KEY)', createdAt: '2026-11-30T10:00:00Z', user: { name: 'Nom', email: 'n@example.test' } },
  ];

  it('affiche un script signalé comme texte sans créer de balise HTML exécutable', async () => {
    const message = 'Il y a un pb de div\n<script>alert("Hello world!")</script>\n<img src=x onerror="alert(1)">';
    mockApi({ 'GET /auth/me': ADMIN, 'GET /admin/reports': { reports: [{ ...reports[0], message }] } });
    const { container } = renderPage(<ReportsPanel />);
    expect(await screen.findByText(/Hello world!/)).toHaveTextContent('<script>alert("Hello world!")</script>');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('liste les messages avec l’état d’envoi ; le renvoi n’est proposé que si l’e-mail n’est pas parti', async () => {
    mockApi({ 'GET /auth/me': ADMIN, 'GET /admin/reports': { reports } });
    renderPage(<ReportsPanel />);
    expect(await screen.findByText('Le bouton ne répond pas')).toBeInTheDocument();
    expect(screen.getByText('E-mail envoyé')).toBeInTheDocument();
    expect(screen.getByText('E-mail échoué')).toBeInTheDocument();
    expect(screen.getByText('E-mail non configuré')).toBeInTheDocument();
    expect(screen.getByText('Resend 422 : domaine non vérifié')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Renvoyer l’e-mail' })).toHaveLength(2);
  });

  it('renvoyer appelle la bonne route puis rafraîchit', async () => {
    const calls = mockApi({ 'GET /auth/me': ADMIN, 'GET /admin/reports': { reports }, 'POST /admin/reports/b/resend': { status: 'SENT' } });
    renderPage(<ReportsPanel />);
    await screen.findByText('Ajouter un mode sombre');
    const item = screen.getByText('Ajouter un mode sombre').closest('li')!;
    await userEvent.click(within(item).getByRole('button', { name: 'Renvoyer l’e-mail' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/admin/reports/b/resend')).toBe(true));
    expect(await screen.findByText('E-mail renvoyé')).toBeInTheDocument();
  });

  it('aucun signalement : message vide', async () => {
    mockApi({ 'GET /auth/me': ADMIN, 'GET /admin/reports': { reports: [] } });
    renderPage(<ReportsPanel />);
    expect(await screen.findByText('Aucun signalement pour le moment.')).toBeInTheDocument();
  });
});

describe('import depuis Notion', () => {
  const pages = [{ id: 'p1', title: 'Plan du projet', url: 'https://notion.so/p1', lastEdited: '2026-11-20T10:00:00Z' }, { id: 'p2', title: 'Compte rendu', url: 'https://notion.so/p2', lastEdited: null }];

  it('n’apparaît pas tant que Notion n’est pas connecté', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /integrations': { integrations: [], available: {} } });
    const { container } = renderPage(<NotionImportPanel />);
    await waitFor(() => expect(container.querySelector('section')).toBeNull());
  });

  it('liste les pages partagées ; une recherche relance la requête avec le texte saisi', async () => {
    const calls = mockApi({
      'GET /auth/me': USER, 'GET /integrations': { integrations: [{ provider: 'notion', status: 'CONNECTED' }] },
      'GET /integrations/notion/pages': ({ query }: Parameters<Handler>[0]) => ({ pages: query.get('q') ? pages.filter((p) => p.title.toLowerCase().includes(query.get('q')!.toLowerCase())) : pages }),
    });
    renderPage(<NotionImportPanel />);
    expect(await screen.findByText('Plan du projet')).toBeInTheDocument();
    expect(screen.getByText('Compte rendu')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Rechercher une page Notion'), 'plan');
    await waitFor(() => expect(screen.queryByText('Compte rendu')).toBeNull());
    expect(calls.filter((c) => c.path === '/integrations/notion/pages').at(-1)!.query).toContain('q=plan');
  });

  it('importer envoie l’identifiant et le titre puis ouvre la source', async () => {
    const calls = mockApi({
      'GET /auth/me': USER, 'GET /integrations': { integrations: [{ provider: 'notion', status: 'CONNECTED' }] },
      'GET /integrations/notion/pages': { pages }, 'POST /integrations/notion/import': { recording: { id: 'rec9' }, job: {} },
    });
    renderPage(<NotionImportPanel />, { route: '/import', path: '/import' });
    const item = (await screen.findByText('Plan du projet')).closest('li')!;
    await userEvent.click(within(item).getByRole('button', { name: 'Importer' }));
    await waitFor(() => expect(screen.getByTestId('elsewhere')).toBeInTheDocument()); // redirigé vers /recordings/rec9
    expect(calls.find((c) => c.path === '/integrations/notion/import')!.body).toEqual({ pageId: 'p1', title: 'Plan du projet' });
  });

  it('aucune page partagée : explique comment en partager une', async () => {
    mockApi({ 'GET /auth/me': USER, 'GET /integrations': { integrations: [{ provider: 'notion', status: 'CONNECTED' }] }, 'GET /integrations/notion/pages': { pages: [] } });
    renderPage(<NotionImportPanel />);
    expect(await screen.findByText(/Aucune page trouvée/)).toHaveTextContent('Connexions');
  });
});

describe('options de transcription', () => {
  function Host() {
    const o = useTranscriptionOptions();
    return <><TranscriptionOptions {...o} /><span data-testid="q">{String(o.highQuality)}</span></>;
  }

  it('mémorise le glossaire sur l’appareil et le préremplit au retour', async () => {
    const { unmount } = renderPage(<Host />);
    await userEvent.type(screen.getByLabelText(/Mots à reconnaître/), 'Alpha, Kubernetes');
    unmount();
    renderPage(<Host />);
    expect(screen.getByLabelText(/Mots à reconnaître/)).toHaveValue('Alpha, Kubernetes');
  });

  it('la qualité maximale est désactivée par défaut et se bascule', async () => {
    renderPage(<Host />);
    expect(screen.getByTestId('q')).toHaveTextContent('false');
    await userEvent.click(screen.getByRole('checkbox', { name: /Qualité maximale/ }));
    expect(screen.getByTestId('q')).toHaveTextContent('true');
  });

  it('limite le glossaire à 500 caractères', () => {
    renderPage(<Host />);
    expect(screen.getByLabelText(/Mots à reconnaître/)).toHaveAttribute('maxLength', '500');
  });
});
