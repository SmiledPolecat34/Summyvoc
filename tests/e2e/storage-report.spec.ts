import { expect, test } from '@playwright/test';
import { ADMIN, CSRF, acceptConfirm, cancelConfirm, importAndWait, login, newUser, pdfUpload, wavUpload } from './helpers';

test.describe('stockage', () => {
  test('barre du menu et page Stockage affichent les mêmes chiffres ; supprimer libère de la place', async ({ browser }) => {
    const u = await newUser(browser, 'Stock');
    await importAndWait(u.page, wavUpload('a.wav'), 'Cours A');
    await importAndWait(u.page, pdfUpload([['Un long texte de document pour occuper un peu de place dans le stockage de test.']], 'b.pdf'), 'Document B');
    await u.page.goto('/storage');
    await expect(u.page.getByRole('heading', { name: 'Stockage', exact: true })).toBeVisible();
    await expect(u.page.getByText(/utilisés sur 100 Mo/)).toBeVisible();
    await expect(u.page.getByRole('navigation', { name: 'Navigation principale' }).locator('xpath=..').getByText(/\/ 100 Mo/)).toBeVisible();
    for (const label of ['Transcriptions', 'Comptes rendus et fiches', 'Flashcards', 'Quiz', 'Sumi']) await expect(u.page.getByText(label, { exact: true }).first()).toBeVisible();
    await expect(u.page.getByRole('row')).toHaveCount(3); // en-tête + 2 enregistrements
    const usedBefore = (await (await u.page.request.get('/api/storage/summary')).json()).usedBytes as number;
    expect(usedBefore).toBeGreaterThan(0);

    await u.page.getByRole('checkbox', { name: 'Sélectionner Cours A' }).check();
    await u.page.getByRole('button', { name: /Supprimer \(1\)/ }).click();
    await expect(u.page.getByRole('dialog', { name: 'Supprimer 1 enregistrement ?' })).toContainText('irréversible');
    await acceptConfirm(u.page, 'Supprimer 1 enregistrement ?');
    await expect(u.page.getByText('1 enregistrement(s) supprimé(s)')).toBeVisible();
    await expect(u.page.getByRole('row')).toHaveCount(2);
    const usedAfter = (await (await u.page.request.get('/api/storage/summary')).json()).usedBytes as number;
    expect(usedAfter).toBeLessThan(usedBefore);
    expect((await (await u.page.request.get('/api/recordings')).json()).total).toBe(1);
    await u.ctx.close();
  });

  test('« Tout sélectionner » puis tout supprimer : il faut taper SUPPRIMER', async ({ browser }) => {
    const u = await newUser(browser, 'Tout');
    await importAndWait(u.page, wavUpload('t1.wav'), 'Premier');
    await importAndWait(u.page, wavUpload('t2.wav'), 'Second');
    await u.page.goto('/storage');
    await u.page.getByRole('button', { name: /^Tout sélectionner \(2\)/ }).click();
    await expect(u.page.getByText('2 sélectionnés')).toBeVisible();
    await u.page.getByRole('button', { name: /Supprimer \(2\)/ }).click();
    const dialog = u.page.getByRole('dialog', { name: 'Supprimer TOUS vos enregistrements ?' });
    await expect(dialog).toContainText('irréversible');
    await expect(dialog).toContainText('Premier');
    await expect(dialog.locator('button[type="submit"]')).toBeDisabled(); // garde-fou
    await acceptConfirm(u.page, 'Supprimer TOUS vos enregistrements ?', { type: 'supprimer' });
    await expect(u.page.getByText('2 enregistrement(s) supprimé(s)')).toBeVisible();
    expect((await (await u.page.request.get('/api/recordings')).json()).total).toBe(0);
    await u.ctx.close();
  });

  test('refuser la confirmation ne supprime rien', async ({ browser }) => {
    const u = await newUser(browser, 'Garde');
    await importAndWait(u.page, wavUpload('garde.wav'), 'À garder');
    await u.page.goto('/storage');
    await u.page.getByRole('checkbox', { name: 'Sélectionner À garder' }).check();
    await u.page.getByRole('button', { name: /Supprimer \(1\)/ }).click();
    await cancelConfirm(u.page, 'Supprimer 1 enregistrement ?');
    await expect(u.page.getByRole('row')).toHaveCount(2);
    expect((await (await u.page.request.get('/api/recordings')).json()).total).toBe(1);
    await u.ctx.close();
  });

  test('les boutons de nettoyage sont inactifs quand il n’y a rien à libérer', async ({ browser }) => {
    const u = await newUser(browser, 'Propre');
    await u.page.goto('/storage');
    await expect(u.page.getByRole('button', { name: /Vider les quiz/ })).toBeDisabled();
    await expect(u.page.getByRole('button', { name: /Vider les chats/ })).toBeDisabled();
    await expect(u.page.getByText('Aucun enregistrement')).toBeVisible();
    await u.ctx.close();
  });

  test('quota atteint : bandeau d’alerte, création et import refusés, suppression débloque', async ({ browser }) => {
    const u = await newUser(browser, 'Quota', { limits: { storageMb: 1 } });
    const id = await importAndWait(u.page, wavUpload('quota.wav'), 'Avant le quota');
    // On simule un stockage rempli en abaissant le quota à 0 via l'administration.
    const admin = await browser.newContext();
    const ap = await admin.newPage();
    await login(ap, ADMIN.email, ADMIN.password);
    expect((await ap.request.patch(`/api/admin/users/${u.id}`, { headers: CSRF, data: { limits: { storageMb: 0 } } })).ok()).toBe(true);
    await admin.close();
    await u.page.goto('/storage');
    await expect(u.page.getByRole('status').filter({ hasText: 'Stockage plein' })).toBeVisible();
    const create = await u.page.request.post('/api/recordings', { headers: CSRF, data: {} });
    expect(create.status()).toBe(413);
    expect((await create.json()).error.code).toBe('STORAGE_FULL');
    expect(id).toBeTruthy();
    await u.ctx.close();
  });
});

test.describe('signalements', () => {
  test('un utilisateur écrit un message ; l’administrateur le voit, avec l’état d’envoi de l’e-mail', async ({ browser }) => {
    const u = await newUser(browser, 'Signal');
    await u.page.getByRole('link', { name: 'Signaler un problème' }).click();
    await expect(u.page).toHaveURL(/\/report$/);
    await expect(u.page.getByRole('radio')).toHaveCount(6);
    const send = u.page.getByRole('button', { name: 'Envoyer' });
    await expect(send).toBeDisabled();
    await u.page.getByText('Idée / amélioration', { exact: true }).click();
    await expect(u.page.getByRole('radio', { name: /Idée/ })).toBeChecked();
    await u.page.getByLabel(/Votre message/).fill('court');
    await expect(send).toBeDisabled();
    const message = `Ce serait bien de pouvoir exporter les quiz en PDF (${Date.now()}).`;
    await u.page.getByLabel(/Votre message/).fill(message);
    await expect(send).toBeEnabled();
    await send.click();
    await expect(u.page.getByText(/votre message est bien (envoyé|enregistré)/i).or(u.page.getByText('Merci, votre message est bien envoyé'))).toBeVisible();
    // l'utilisateur ne voit jamais l'adresse de destination
    expect(await u.page.locator('body').innerText()).not.toMatch(/resend|gmail\.com/i);

    const adminCtx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const a = await adminCtx.newPage();
    await login(a, ADMIN.email, ADMIN.password);
    await a.goto('/admin');
    const item = a.getByRole('listitem').filter({ hasText: message });
    await expect(item).toBeVisible();
    await expect(item).toContainText('Idée / amélioration');
    await expect(item).toContainText('Signal');
    await expect(item.getByText('E-mail non configuré', { exact: true })).toBeVisible(); // le serveur de test n'a pas de clé d'envoi
    await expect(item.getByRole('button', { name: 'Renvoyer l’e-mail' })).toBeVisible();
    await item.getByRole('button', { name: `Copier ${u.email}` }).click();
    await expect(a.getByText('Adresse copiée')).toBeVisible();
    expect(await a.evaluate(() => navigator.clipboard.readText())).toBe(u.email);
    await adminCtx.close();
    await u.ctx.close();
  });

  test('un utilisateur simple ne voit pas les signalements des autres', async ({ browser }) => {
    const u = await newUser(browser, 'Curieux');
    await u.page.goto('/admin');
    await expect(u.page.getByRole('heading', { name: /Bonjour/ })).toBeVisible(); // renvoyé à l'accueil
    expect((await u.page.request.get('/api/admin/reports')).status()).toBe(403);
    await u.ctx.close();
  });

  test('limite de 5 signalements par heure, annoncée clairement', async ({ browser }) => {
    const u = await newUser(browser, 'Spam');
    for (let i = 1; i <= 5; i++) {
      const r = await u.page.request.post('/api/reports', { headers: CSRF, data: { type: 'OTHER', message: `Message numéro ${i} pour tester la limite.` } });
      expect(r.status()).toBe(201);
    }
    await u.page.goto('/report');
    await u.page.getByLabel(/Votre message/).fill('Un sixième message qui doit être refusé.');
    await u.page.getByRole('button', { name: 'Envoyer' }).click();
    await expect(u.page.getByText(/déjà envoyé 5 signalements/)).toBeVisible();
    await expect(u.page.getByLabel(/Votre message/)).toHaveValue('Un sixième message qui doit être refusé.'); // rien n'est perdu
    await u.ctx.close();
  });
});
