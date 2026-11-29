import { expect, test } from '@playwright/test';
import { CSRF, importAndWait, newUser, pdfBuffer, pdfUpload, wavBuffer, wavUpload } from './helpers';

const wav = (name = 'reunion.wav') => ({ name, mimeType: 'audio/wav', buffer: wavBuffer() });

test.describe('import d’un PDF', () => {
  test('PDF : texte extrait par page, puis compte rendu, quiz et chat comme pour un enregistrement', async ({ browser }) => {
    const u = await newUser(browser, 'Pdf');
    const page = u.page;
    await page.goto('/import');
    await page.locator('input[type=file]').setInputFiles({ name: 'cours.pdf', mimeType: 'application/pdf', buffer: pdfBuffer([['Le budget du projet Alpha est valide.'], ['La beta sort en mars pour les testeurs.']]) });
    await expect(page.getByText('Traitement lancé en arrière-plan')).toBeVisible();
    await page.getByRole('link', { name: 'Suivre l’avancement' }).click();
    await expect(page.getByText('Terminé').first()).toBeVisible();
    await expect(page.getByText('Document PDF')).toBeVisible();
    await expect(page.getByText('2 pages')).toBeVisible(); // le nombre de pages remplace la durée

    await page.getByRole('tab', { name: 'Texte' }).click(); // l'onglet s'appelle « Texte » pour un document
    await expect(page.getByText('Le budget du projet Alpha est valide.')).toBeVisible();
    await expect(page.getByText('p. 1', { exact: true })).toBeVisible();
    await expect(page.getByText('p. 2', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Pages')).toBeChecked(); // « Horodatages » devient « Pages »

    await page.getByRole('tab', { name: 'Compte rendu' }).click();
    await page.getByRole('button', { name: 'Générer le compte rendu' }).click();
    await expect(page.getByRole('heading', { name: 'Décisions prises' })).toBeVisible();

    await page.getByRole('tab', { name: 'Quiz' }).click();
    await page.getByRole('button', { name: 'Générer un quiz' }).click();
    await expect(page.getByRole('link', { name: /Quiz —/ }).first()).toBeVisible();
    await u.ctx.close();
  });

  test('PDF scanné (sans texte) : échec clair qui explique pourquoi', async ({ browser }) => {
    const u = await newUser(browser, 'Scan');
    await u.page.goto('/import');
    await u.page.locator('input[type=file]').setInputFiles(pdfUpload([[], []], 'scan.pdf'));
    await u.page.getByRole('link', { name: 'Suivre l’avancement' }).click();
    await expect(u.page.getByText('Échec', { exact: false }).first()).toBeVisible();
    await expect(u.page.getByText(/OCR|texte exploitable/).first()).toBeVisible();
    await u.ctx.close();
  });

  test('PDF corrompu : échec clair', async ({ browser }) => {
    const u = await newUser(browser, 'Casse');
    await u.page.goto('/import');
    await u.page.locator('input[type=file]').setInputFiles({ name: 'casse.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 pas vraiment un pdf') });
    await u.page.getByRole('link', { name: 'Suivre l’avancement' }).click();
    await expect(u.page.getByText(/illisible|corrompu/).first()).toBeVisible();
    await u.ctx.close();
  });
});

test.describe('page Importer', () => {
  test('refuse un format non pris en charge, sans proposer de relancer', async ({ browser }) => {
    const u = await newUser(browser, 'Format');
    await u.page.goto('/import');
    await u.page.locator('input[type=file]').setInputFiles({ name: 'virus.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') });
    await expect(u.page.getByRole('alert')).toContainText('Format .exe non pris en charge');
    await expect(u.page.getByRole('button', { name: /Relancer l’envoi/ })).toHaveCount(0);
    await u.ctx.close();
  });

  test('plusieurs fichiers à la fois : tous sont envoyés puis traités', async ({ browser }) => {
    const u = await newUser(browser, 'Multi');
    await u.page.goto('/import');
    await u.page.locator('input[type=file]').setInputFiles([wav('un.wav'), wav('deux.wav'), pdfUpload([['Texte du document numero trois.']], 'trois.pdf')]);
    await expect(u.page.getByLabel('Importé')).toHaveCount(3, { timeout: 60_000 });
    await expect.poll(async () => (await (await u.page.request.get('/api/recordings')).json()).total, { timeout: 60_000 }).toBe(3);
    await u.ctx.close();
  });

  test('glossaire et qualité maximale sont transmis et mémorisés', async ({ browser }) => {
    const u = await newUser(browser, 'Glossaire');
    await u.page.goto('/import');
    await u.page.getByLabel(/Mots à reconnaître/).fill('Kubernetes, Jean-Étienne');
    await u.page.getByRole('checkbox', { name: /Qualité maximale/ }).check();
    await u.page.locator('input[type=file]').setInputFiles(wav('glossaire.wav'));
    await expect(u.page.getByText('Traitement lancé en arrière-plan')).toBeVisible();
    await expect.poll(async () => (await (await u.page.request.get('/api/recordings')).json()).items[0]?.glossary).toBe('Kubernetes, Jean-Étienne');
    expect((await (await u.page.request.get('/api/recordings')).json()).items[0].highQuality).toBe(true);
    await u.page.reload();
    await expect(u.page.getByLabel(/Mots à reconnaître/)).toHaveValue('Kubernetes, Jean-Étienne'); // mémorisé sur l'appareil
    await u.ctx.close();
  });

  test('stockage plein : l’envoi est refusé avec un message qui explique quoi faire', async ({ browser }) => {
    const u = await newUser(browser, 'Plein', { limits: { storageMb: 0 } });
    await u.page.goto('/import');
    await u.page.locator('input[type=file]').setInputFiles(wav('refuse.wav'));
    await expect(u.page.getByRole('alert')).toContainText('Stockage plein');
    await u.ctx.close();
  });
});

test.describe('envoi résilient', () => {
  test('SI L’ENVOI ÉCHOUE : message clair puis bouton « Relancer l’envoi » qui reprend sans erreur', async ({ browser }) => {
    const u = await newUser(browser, 'Relance');
    let refuse = true;
    await u.page.route('**/api/recordings/uploads/**', async (route) => {
      if (refuse && route.request().method() === 'PUT') {
        return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'Envoi refusé (simulé)' } }) });
      }
      return route.continue();
    });
    await u.page.goto('/import');
    await u.page.locator('input[type=file]').setInputFiles(wav('relance.wav'));
    await expect(u.page.getByRole('alert')).toContainText('Envoi refusé (simulé)');
    await expect(u.page.getByRole('alert')).toContainText('progression est conservée');
    const retry = u.page.getByRole('button', { name: 'Relancer l’envoi' });
    await expect(retry).toBeVisible();
    refuse = false;
    await retry.click();
    await expect(u.page.getByText('Traitement lancé en arrière-plan')).toBeVisible();
    await expect(u.page.getByRole('button', { name: 'Relancer l’envoi' })).toHaveCount(0);
    await u.ctx.close();
  });

  test('coupure réseau : nouvelle tentative automatique annoncée, puis l’envoi aboutit', async ({ browser }) => {
    const u = await newUser(browser, 'Coupure');
    let cut = 1;
    await u.page.route('**/api/recordings/uploads/**', async (route) => {
      if (cut > 0 && route.request().method() === 'PUT') { cut--; return route.abort('connectionreset'); }
      return route.continue();
    });
    await u.page.goto('/import');
    await u.page.locator('input[type=file]').setInputFiles(wav('coupure.wav'));
    await expect(u.page.getByText(/Connexion interrompue/)).toBeVisible();
    await expect(u.page.getByText('Traitement lancé en arrière-plan')).toBeVisible({ timeout: 30_000 });
    await u.ctx.close();
  });

  test('annuler un envoi en cours supprime le brouillon côté serveur', async ({ browser }) => {
    const u = await newUser(browser, 'Annule');
    await u.page.route('**/api/recordings/uploads/**', async (route) => {
      if (route.request().method() === 'PUT') return route.abort('connectionreset'); // l'envoi n'avance jamais
      return route.continue();
    });
    await u.page.goto('/import');
    await u.page.locator('input[type=file]').setInputFiles(wav('annule.wav'));
    await expect(u.page.getByText(/Connexion interrompue/)).toBeVisible();
    await u.page.getByRole('button', { name: /Annuler l’envoi de annule.wav/ }).click();
    await expect(u.page.getByRole('alert')).toContainText('annulé');
    await u.page.unroute('**/api/recordings/uploads/**');
    expect((await (await u.page.request.get('/api/recordings')).json()).total).toBe(0);
    await u.ctx.close();
  });
});

test.describe('API d’envoi : cohérence avec l’interface', () => {
  test('un enregistrement importé apparaît dans la liste avec sa source et son état', async ({ browser }) => {
    const u = await newUser(browser, 'Liste');
    const id = await importAndWait(u.page, wavUpload('liste.wav'), 'Mon import');
    await u.page.goto('/recordings');
    const row = u.page.getByRole('link', { name: /Mon import/ });
    await expect(row).toBeVisible();
    await expect(u.page.getByText('Terminé').first()).toBeVisible();
    expect(id).toBeTruthy();
    expect((await u.page.request.post('/api/recordings/import', { headers: CSRF, multipart: { file: { name: 'x.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') } } })).status()).toBe(400);
    await u.ctx.close();
  });
});
