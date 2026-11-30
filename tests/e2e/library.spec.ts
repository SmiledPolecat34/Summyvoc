import { expect, test } from '@playwright/test';
import { CSRF, acceptConfirm, importAndWait, newUser, openGlobalSearch, wavUpload } from './helpers';

const create = (page: import('@playwright/test').Page, title: string, extra: object = {}) =>
  page.request.post('/api/recordings', { headers: CSRF, data: { title, ...extra } });

test.describe('dossiers', () => {
  test('créer, ouvrir, ranger un enregistrement dedans, supprimer sans perdre le contenu', async ({ browser }) => {
    const u = await newUser(browser, 'Dossiers');
    const id = await importAndWait(u.page, wavUpload('d.wav'), 'Cours de droit');
    await u.page.goto('/folders');
    await expect(u.page.getByText('Aucun dossier', { exact: true })).toBeVisible();
    await u.page.getByLabel('Nouveau dossier').fill('Droit');
    await u.page.getByRole('radio', { name: '#2563eb' }).click();
    await u.page.getByRole('button', { name: 'Créer', exact: true }).click();
    await expect(u.page.getByRole('link', { name: 'Droit' })).toBeVisible();
    await expect(u.page.getByText('0 enregistrement(s)')).toBeVisible();

    await u.page.goto(`/recordings/${id}`);
    await u.page.getByRole('combobox', { name: 'Dossier', exact: true }).selectOption({ label: 'Droit' });
    await u.page.goto('/folders');
    await expect(u.page.getByText('1 enregistrement(s)')).toBeVisible();
    await u.page.getByRole('link', { name: 'Droit' }).click();
    await expect(u.page.getByRole('heading', { name: 'Droit' })).toBeVisible();
    await expect(u.page.getByText('Cours de droit')).toBeVisible();

    await u.page.goto('/folders');
    await u.page.getByRole('button', { name: 'Supprimer Droit' }).click();
    await expect(u.page.getByRole('dialog', { name: /Supprimer le dossier/ })).toContainText('conservés');
    await acceptConfirm(u.page, /Supprimer le dossier/);
    await expect(u.page.getByText('Aucun dossier', { exact: true })).toBeVisible();
    await u.page.goto('/recordings');
    await expect(u.page.getByText('Cours de droit')).toBeVisible(); // l'enregistrement est conservé
    await u.ctx.close();
  });

  test('dossier dans un dossier : créer, naviguer, lister avec sous-dossiers, supprimer sans rien perdre', async ({ browser }) => {
    const u = await newUser(browser, 'Arbre');
    const id = await importAndWait(u.page, wavUpload('arbre.wav'), 'Cours de pénal');
    await u.page.goto('/folders');
    await u.page.getByLabel('Nouveau dossier').fill('Études');
    await u.page.getByRole('button', { name: 'Créer', exact: true }).click();
    await expect(u.page.getByRole('link', { name: 'Études' })).toBeVisible();
    // sous-dossier via le bouton de la ligne : le parent est prérempli
    await u.page.getByRole('button', { name: 'Créer un sous-dossier dans Études' }).click();
    await expect(u.page.getByLabel('Dossier parent')).toHaveValue(/.+/);
    await u.page.getByLabel('Nouveau dossier').fill('Droit pénal');
    await u.page.getByRole('button', { name: 'Créer le sous-dossier' }).click();
    const tree = u.page.getByRole('list', { name: 'Arborescence des dossiers' });
    await expect(tree.getByRole('listitem')).toHaveCount(2);
    await expect(tree.getByRole('listitem').nth(1)).toContainText('Droit pénal');

    // ranger l'enregistrement dans le sous-dossier (liste déroulante indentée), puis le retrouver depuis le dossier parent
    await u.page.goto(`/recordings/${id}`);
    await u.page.getByRole('combobox', { name: 'Dossier', exact: true }).selectOption({ label: '  ↳ Droit pénal' });
    await u.page.goto('/folders');
    await u.page.getByRole('link', { name: 'Études' }).click();
    await expect(u.page.getByText('Cours de pénal')).toBeVisible(); // sous-dossiers compris
    await expect(u.page.getByRole('navigation', { name: 'Navigation dans les dossiers' }).getByRole('link', { name: 'Droit pénal' })).toBeVisible();

    // supprimer le dossier parent : le sous-dossier et l'enregistrement sont conservés
    await u.page.goto('/folders');
    await u.page.getByRole('button', { name: 'Supprimer Études' }).click();
    await acceptConfirm(u.page, /Supprimer le dossier/);
    await expect(tree.getByRole('listitem')).toHaveCount(1);
    await expect(tree.getByRole('link', { name: 'Droit pénal' })).toBeVisible();
    await u.page.getByRole('link', { name: 'Droit pénal' }).click();
    await expect(u.page.getByText('Cours de pénal')).toBeVisible();
    await u.ctx.close();
  });

  test('Sumi : choisir un dossier entier ou un fichier précis comme sources', async ({ browser }) => {
    const u = await newUser(browser, 'Sources');
    const a = await importAndWait(u.page, wavUpload('s1.wav'), 'Source un');
    await importAndWait(u.page, wavUpload('s2.wav'), 'Source deux');
    const folder = (await (await u.page.request.post('/api/folders', { headers: CSRF, data: { name: 'Lot' } })).json()).folder.id as string;
    expect((await u.page.request.patch(`/api/recordings/${a}`, { headers: CSRF, data: { folderId: folder } })).ok()).toBe(true);
    await u.page.goto('/chat');
    await u.page.getByRole('button', { name: 'Choisir les sources' }).click();
    await expect(u.page.getByText('(0/50)')).toBeVisible();
    await u.page.getByRole('checkbox', { name: /Dossier Lot \(1 enregistrement\)/ }).check();
    await expect(u.page.getByText('(1/50)')).toBeVisible();
    await u.page.getByText('Source deux').click(); // un fichier en plus du dossier
    await expect(u.page.getByText('(2/50)')).toBeVisible();
    await u.page.getByRole('button', { name: 'Utiliser ces sources (2)' }).click();
    await expect(u.page.getByText(/Appuyez-vous sur 2 sources/)).toBeVisible();
    await u.page.getByRole('button', { name: '2 sources', exact: true }).click();
    await u.page.getByRole('button', { name: 'Tout désélectionner' }).click();
    await expect(u.page.getByText('(0/50)')).toBeVisible();
    await u.ctx.close();
  });

  test('un nom vide n’est pas accepté', async ({ browser }) => {
    const u = await newUser(browser, 'Vide');
    await u.page.goto('/folders');
    await expect(u.page.getByRole('button', { name: 'Créer', exact: true })).toBeDisabled(); // pas de nom : rien à créer
    await u.page.getByLabel('Nouveau dossier').fill('   ');
    await expect(u.page.getByRole('button', { name: 'Créer', exact: true })).toBeDisabled(); // des espaces ne comptent pas
    await expect(u.page.getByText('Aucun dossier', { exact: true })).toBeVisible();
    await u.ctx.close();
  });
});

test.describe('liste des transcriptions', () => {
  test('filtre par titre sans tenir compte des accents ni de la casse, états vides', async ({ browser }) => {
    const u = await newUser(browser, 'Filtre');
    await u.page.goto('/recordings');
    await expect(u.page.getByText('Rien à afficher')).toBeVisible();
    for (const t of ['Réunion budget', 'Bêta planning', 'Podcast IA']) expect((await create(u.page, t)).ok()).toBe(true);
    await u.page.goto('/recordings');
    const filter = u.page.getByPlaceholder(/Filtrer par titre/);
    await filter.fill('BETA');
    await expect(u.page.getByText('Bêta planning')).toBeVisible();
    await expect(u.page.getByText('Réunion budget')).toHaveCount(0);
    await filter.fill('reunion');
    await expect(u.page.getByText('Réunion budget')).toBeVisible();
    await filter.fill('zzz-introuvable');
    await expect(u.page.getByText('Rien à afficher')).toBeVisible();
    await u.ctx.close();
  });

  test('favoris : ajouter, retrouver dans « Favoris », retirer', async ({ browser }) => {
    const u = await newUser(browser, 'Favoris');
    await create(u.page, 'Ma note importante');
    await u.page.goto('/recordings');
    await u.page.getByRole('button', { name: 'Ajouter aux favoris' }).click();
    await expect(u.page.getByRole('button', { name: 'Retirer des favoris' })).toBeVisible();
    await u.page.goto('/favorites');
    await expect(u.page.getByText('Ma note importante')).toBeVisible();
    await u.page.getByRole('button', { name: 'Retirer des favoris' }).click();
    await expect(u.page.getByText('Ma note importante')).toHaveCount(0);
    await u.ctx.close();
  });
});

test.describe('fiche d’un enregistrement', () => {
  test('renommer, ajouter et retirer un tag, puis supprimer', async ({ browser }) => {
    const u = await newUser(browser, 'Fiche');
    const id = await importAndWait(u.page, wavUpload('f.wav'), 'Ancien titre');
    await u.page.goto(`/recordings/${id}`);
    const title = u.page.getByLabel('Titre', { exact: true });
    await title.fill('Nouveau titre');
    await title.press('Enter');
    await expect.poll(async () => (await (await u.page.request.get(`/api/recordings/${id}`)).json()).recording.title).toBe('Nouveau titre');

    await u.page.getByPlaceholder('Ajouter un tag…').fill('urgent');
    await u.page.getByPlaceholder('Ajouter un tag…').press('Enter');
    await expect(u.page.getByRole('button', { name: /Retirer.*urgent/ })).toBeVisible();
    await u.page.goto('/recordings');
    await u.page.getByPlaceholder(/Filtrer par titre/).fill('urgent'); // la recherche trouve aussi les tags
    await expect(u.page.getByText('Nouveau titre')).toBeVisible();
    await u.page.goto(`/recordings/${id}`);
    await u.page.getByRole('button', { name: /Retirer.*urgent/ }).click();
    await expect(u.page.getByRole('button', { name: /Retirer.*urgent/ })).toHaveCount(0);

    await u.page.getByRole('button', { name: 'Supprimer', exact: true }).click();
    await acceptConfirm(u.page, 'Supprimer définitivement cet enregistrement ?');
    await expect(u.page).toHaveURL(/\/recordings$/);
    await expect(u.page.getByText('Nouveau titre')).toHaveCount(0);
    await u.ctx.close();
  });

  test('corriger une phrase de la transcription met à jour la recherche', async ({ browser }) => {
    const u = await newUser(browser, 'Correction');
    const id = await importAndWait(u.page, wavUpload('c.wav'), 'À corriger');
    await u.page.goto(`/recordings/${id}?tab=transcript`);
    await u.page.getByText('Bonjour à tous.').hover();
    await u.page.getByRole('button', { name: 'Corriger ce segment' }).first().click();
    const box = u.page.getByRole('textbox', { name: 'Modifier le segment' });
    await box.fill('Bonjour à toutes et à tous.');
    await u.page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(u.page.getByText('Bonjour à toutes et à tous.')).toBeVisible();
    const hits = await (await u.page.request.get('/api/search?q=toutes&types=transcript')).json();
    expect(hits.results.length).toBeGreaterThan(0);
    await u.ctx.close();
  });
});

test.describe('recherche globale (Ctrl+K)', () => {
  test('trouve un enregistrement par son titre et ouvre sa fiche', async ({ browser }) => {
    const u = await newUser(browser, 'Palette');
    const id = await importAndWait(u.page, wavUpload('p.wav'), 'Séminaire alpha');
    await u.page.goto('/');
    const search = await openGlobalSearch(u.page);
    await search.getByRole('combobox', { name: 'Rechercher', exact: true }).fill('seminaire');
    const first = u.page.locator('[role=listbox] [role=option]').first();
    await expect(first).toContainText('Séminaire alpha');
    await first.click();
    await expect(u.page).toHaveURL(new RegExp(`/recordings/${id}`));
    await u.ctx.close();
  });

  test('ne montre jamais les contenus d’un autre utilisateur', async ({ browser }) => {
    const a = await newUser(browser, 'Alice');
    await importAndWait(a.page, wavUpload('secret.wav'), 'Plan secret confidentiel');
    const b = await newUser(browser, 'Bob');
    await b.page.goto('/');
    const search = await openGlobalSearch(b.page);
    await search.getByRole('combobox', { name: 'Rechercher', exact: true }).fill('confidentiel');
    await expect(search.getByText('Aucun résultat pour « confidentiel ».')).toBeVisible();
    await expect(b.page.locator('[role=listbox] [role=option]')).toHaveCount(0);
    expect((await (await b.page.request.get('/api/search?q=confidentiel')).json()).results).toEqual([]);
    await a.ctx.close();
    await b.ctx.close();
  });
});
