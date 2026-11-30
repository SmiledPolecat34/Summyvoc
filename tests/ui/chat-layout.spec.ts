import { expect, test, type Page } from '@playwright/test';
import { CONSENT_VERSION } from '@summyvoc/shared';

async function fixtures(page: Page, admin = false) {
  let created = false;
  const recording = { id: 'r1', title: 'Enregistrement du 29/11/2026 21:26:44 avec un titre très long', status: 'COMPLETED', source: 'IMPORT', language: 'fr', durationSec: 60, favorite: false, tags: [], metadata: {}, createdAt: new Date().toISOString() };
  let current = { id: 'c1', title: 'Un cours avec un titre particulièrement long pour vérifier la largeur', recordingIds: ['r1'], initialRecordingIds: ['r1'] };
  const conversations = () => [current, ...(created ? [{ id: 'c2', title: 'Nouvelle question', recordingIds: ['r1'] }] : [])];
  const messages = Array.from({ length: 18 }, (_, i) => ({
    id: `m${i}`, role: i % 2 === 0 ? 'user' : 'assistant',
    content: i % 2 === 0 ? `Question ${i} : ${'unmotvraimentlong'.repeat(15)}` : `Réponse ${i} avec une explication et une citation [S1].\n\n| Notion | Explication |\n|---|---|\n| Exemple | ${'sansespace'.repeat(15)} |\n\n\`\`\`txt\n${'x'.repeat(180)}\n\`\`\``,
    sources: i % 2 ? [{ ref: 'S1', recordingId: 'r1', title: 'Cours', startSec: 0, text: 'Passage de référence : ' + 'Une citation complète du cours pour comprendre la notion et vérifier sa provenance. '.repeat(8) }] : [],
  }));
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api', '');
    let body: unknown;
    if (path === '/auth/me') body = { user: { id: 'u1', name: 'Alice', email: 'alice@example.test', role: admin ? 'ADMIN' : 'USER', mustChangePassword: false, preferences: { consent: { version: CONSENT_VERSION }, tutorialDone: true } }, quota: { limits: { dailyAudioMinutes: 180, dailyLlmRequests: 100, storageMb: 100 }, used: { audioMinutes: 20, llmRequests: 2 } } };
    else if (path === '/admin/users') body = { users: [{ id: 'u2', name: 'NomDUtilisateur'.repeat(12), email: 'uneadresse'.repeat(15) + '@example.test', role: 'USER', active: true, _count: { recordings: 3 }, usageToday: { audioMinutes: 60, llmRequests: 4 }, effectiveLimits: { dailyAudioMinutes: 180, dailyLlmRequests: 100, storageMb: 100, cloudMb: 500 } }] };
    else if (path === '/admin/stats') body = { totals: { users: 1, recordings: 3, documents: 2 }, jobs: {}, usage30d: [{ user: 'Un utilisateur', kind: 'TRANSCRIBE', model: 'whisper-large-v3-turbo', requests: 10, audioMinutes: 60, inputTokens: 500, outputTokens: 100 }] };
    else if (path === '/storage/summary') body = { quotaBytes: 100000000, usedBytes: 1000 };
    else if (path === '/chat/conversations') body = { conversations: conversations() };
    else if (path === '/chat/conversations/c1' && route.request().method() === 'PATCH') { current = { ...current, ...route.request().postDataJSON() }; body = { conversation: current }; }
    else if (path === '/chat/conversations/c1') body = { messages };
    else if (path === '/chat/conversations/c2') body = { messages: [{ role: 'user', content: 'Explique ce cours' }, { role: 'assistant', content: 'Voici une explication de Sumi.' }] };
    else if (path === '/chat/suggestions') body = { suggestions: ['Quels sont les points essentiels ?', 'Explique cette notion simplement.'] };
    else if (path === '/chat/sources') body = { max: 50, folders: [{ id: 'f1', name: 'Cours', color: '#0f766e' }, { id: 'f2', name: 'Sous-dossier', parentId: 'f1', color: '#0f766e' }], recordings: [{ id: 'r1', folderId: 'f2', title: 'Un fichier avec un nom très long '.repeat(7), source: 'IMPORT', durationSec: 60 }, { id: 'r2', folderId: null, title: 'Annexe au cours', source: 'IMPORT', durationSec: 60 }] };
    else if (path === '/chat/send') {
      created = true;
      await new Promise((resolve) => setTimeout(resolve, 500));
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: meta\ndata: {"conversationId":"c2","sources":[]}\n\nevent: delta\ndata: {"t":"Voici une explication de Sumi."}\n\nevent: done\ndata: {"sources":[]}\n\n' });
    }
    else if (path === '/quizzes') { await new Promise((resolve) => setTimeout(resolve, 500)); body = { quizzes: [] }; }
    else if (path === '/recordings') body = { items: [recording], total: 1 };
    else if (path === '/recordings/r1/transcript') body = { segments: [{ id: 's1', startSec: 0, endSec: 60, text: 'TexteTrèsLongSansEspaces'.repeat(40) }] };
    else if (path === '/recordings/r1/documents') body = { documents: [{ id: 'd1', recordingId: 'r1', type: 'SUMMARY', title: 'Compte rendu', kind: 'general', version: 1, userEdited: false, updatedAt: recording.createdAt, params: {}, contentMd: '| Notion | Explication |\n|---|---|\n| Exemple | ' + 'SansEspaces'.repeat(80) + ' |\n\n```txt\n' + 'x'.repeat(400) + '\n```' }] };
    else if (path === '/storage') body = { quotaBytes: 100000000, usedBytes: 1000, remainingBytes: 99999000, breakdown: { transcripts: 500, documents: 300, flashcards: 0, quizzes: 0, chats: 100, other: 100 }, recordings: [{ ...recording, folderName: 'Un dossier très long', transcriptBytes: 500, documentBytes: 300, flashcardBytes: 0, totalBytes: 1000 }] };
    else if (path === '/search') body = { results: [{ kind: 'transcript', recordingId: 'r1', title: 'Cours de droit', startSec: 15, snippet: [{ text: 'Un passage utile', match: true }] }] };
    else if (path === '/folders') body = { folders: [] };
    else if (path === '/recordings/r1') body = { recording, documents: [], jobs: [], exports: [] };
    else return route.fulfill({ status: 404, json: { error: { message: `Mock absent: ${path}` } } });
    return route.fulfill({ json: body });
  });
}

async function composerFits(page: Page, height: number) {
  const field = page.getByRole('textbox', { name: 'Votre question' });
  await expect(field).toBeVisible();
  const box = await field.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(height);
  for (const selector of ['body', '#root', '#main', '[role="log"]']) {
    const size = await page.locator(selector).evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(size.scroll, selector).toBeLessThanOrEqual(size.client + 1);
  }
}

for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
  test(`Sumi garde la saisie visible sans débordement à ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript((theme) => localStorage.setItem('sv-theme', theme), viewport.width === 1440 ? 'light' : 'dark');
    await fixtures(page);
    await page.goto('/chat/c1');
    await expect(page.getByRole('article', { name: 'Réponse de Sumi' })).toHaveCount(9);
    await composerFits(page, viewport.height);
    const userColor = await page.getByRole('article', { name: 'Votre message' }).first().locator('div').first().evaluate((el) => getComputedStyle(el).backgroundColor);
    const assistantColor = await page.getByRole('article', { name: 'Réponse de Sumi' }).first().locator('div').first().evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(userColor).not.toBe(assistantColor);
    await page.getByRole('log').evaluate((el) => { el.scrollTop = 0; });
    await composerFits(page, viewport.height);
    if (viewport.width === 390) {
      await page.setViewportSize({ width: 390, height: 420 });
      await composerFits(page, 420);
      await page.setViewportSize(viewport);
    }
    await page.screenshot({ path: `test-results/sumi-${viewport.width}.png` });
    if (viewport.width === 1440) await page.locator('img[src="/favicon.svg"]').first().screenshot({ path: 'test-results/summyvoc-logo.png' });
  });
}

test('choisit les sources dans un panneau puis échange avec Sumi sur mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtures(page);
  await page.goto('/chat');
  await expect(page.getByRole('textbox', { name: 'Votre question' })).toBeDisabled();
  await page.getByRole('button', { name: 'Choisir les sources' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sources de Sumi' });
  await dialog.getByRole('checkbox', { name: /Dossier Cours/ }).check();
  const size = await dialog.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(size.scroll).toBeLessThanOrEqual(size.client + 1);
  await dialog.getByRole('button', { name: 'Utiliser ces sources (1)' }).click();
  await expect(dialog).not.toBeVisible();
  await composerFits(page, 844);
  await page.getByRole('textbox', { name: 'Votre question' }).fill('Explique ce cours');
  await page.getByRole('button', { name: 'Envoyer' }).click();
  await expect(page.getByRole('status', { name: 'Sumi écrit' })).toBeVisible();
  await expect(page).toHaveURL(/\/chat\/c2$/);
  await expect(page.getByRole('article', { name: 'Réponse de Sumi' })).toContainText('Voici une explication');
  await composerFits(page, 844);
  const followUps = page.getByRole('region', { name: 'Suggestions pour poursuivre' });
  await expect(followUps.getByRole('button')).toHaveCount(3);
  const first = await followUps.getByRole('button').first().innerText();
  await followUps.getByRole('button').first().click();
  await expect(page.getByRole('status', { name: 'Sumi écrit' })).toBeVisible();
  await expect(followUps).not.toBeVisible();
  await expect(followUps.getByRole('button')).toHaveCount(3);
  await expect(followUps).not.toContainText(first);
});

test('la saisie reste visible dans l’onglet Sumi d’un enregistrement sur mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await fixtures(page);
  await page.goto('/recordings/r1?tab=chat');
  await expect(page.getByRole('tab', { name: 'Sumi' })).toHaveAttribute('aria-selected', 'true');
  await composerFits(page, 640);
});

test('nouveau chat mobile : identité lisible et bouton d’envoi centré', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await fixtures(page);
  await page.goto('/chat');
  const header = page.getByRole('region', { name: 'Discussion avec Sumi' }).locator('header');
  await expect(header.getByText('Votre assistant Summyvoc · réponses avec sources')).toBeVisible();
  expect((await header.boundingBox())!.height).toBeLessThan(120);
  const field = (await page.getByRole('textbox', { name: 'Votre question' }).boundingBox())!;
  const button = page.getByRole('button', { name: 'Envoyer', exact: true });
  const box = (await button.boundingBox())!;
  const icon = (await button.locator('svg').boundingBox())!;
  expect(Math.abs(field.y + field.height / 2 - box.y - box.height / 2)).toBeLessThan(1);
  expect(Math.abs(icon.x + icon.width / 2 - box.x - box.width / 2)).toBeLessThan(1);
  expect(Math.abs(icon.y + icon.height / 2 - box.y - box.height / 2)).toBeLessThan(1);
  await composerFits(page, 640);
  await page.screenshot({ path: 'test-results/sumi-new-mobile.png' });
});

test('renomme une discussion et modifie ses sources en conservant les initiales', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtures(page);
  await page.goto('/chat/c1');
  await page.getByRole('button', { name: 'Renommer cette discussion' }).click();
  const rename = page.getByRole('dialog', { name: 'Renommer la discussion' });
  await rename.getByRole('textbox', { name: 'Nom de la discussion' }).fill('Mon cours de droit');
  await rename.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(rename).not.toBeVisible();
  await expect(page.getByRole('region', { name: 'Discussion avec Sumi' }).locator('header')).toContainText('Mon cours de droit');
  await page.getByRole('button', { name: '1 source', exact: true }).click();
  const sources = page.getByRole('dialog', { name: 'Sources de Sumi' });
  await expect(sources.getByRole('checkbox', { name: /Un fichier avec un nom très long/ })).toBeDisabled();
  await expect(sources.getByRole('region', { name: 'Sources liées à la discussion' })).toContainText('Initiale');
  await sources.getByRole('checkbox', { name: 'Annexe au cours' }).check();
  await sources.getByRole('button', { name: 'Enregistrer les sources (2)' }).click();
  await page.getByRole('button', { name: '2 sources', exact: true }).click();
  await sources.getByRole('button', { name: 'Retirer Annexe au cours' }).click();
  await expect(sources.getByRole('checkbox', { name: /Un fichier avec un nom très long/ })).toBeChecked();
  await sources.getByRole('button', { name: 'Enregistrer les sources (1)' }).click();
  await expect(page.getByRole('button', { name: '1 source', exact: true })).toBeVisible();
});

test('les citations offrent un aperçu sur une ligne et un accès au passage', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtures(page);
  await page.goto('/chat/c1');
  const reply = page.getByRole('article', { name: 'Réponse de Sumi' }).last();
  await reply.getByRole('button', { name: 'S1', exact: true }).hover();
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toContainText('Passage de référence');
  expect(await tooltip.locator('p').last().evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await reply.locator('summary').click();
  const source = reply.getByRole('button', { name: /S1.*Cours — Passage de référence/ });
  expect(await source.locator('span.truncate').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await source.click();
  await expect(page).toHaveURL(/\/recordings\/r1\?tab=transcript&t=0$/);
});

for (const width of [320, 390, 1440]) {
  test(`recherche à ${width}px : filtres, clavier et résultats sans débordement`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await fixtures(page);
    await page.goto('/chat');
    await page.getByRole('button', { name: width < 1024 ? 'Rechercher' : 'Rechercher Ctrl K', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Recherche globale' });
    await expect(dialog).toBeVisible();
    const field = dialog.getByRole('combobox', { name: 'Rechercher' });
    await expect(field).toBeFocused();
    await dialog.getByRole('button', { name: 'Filtres', exact: true }).click();
    await dialog.getByLabel('Langue').selectOption('fr');
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(720);
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dialog.getByRole('button', { name: 'Réinitialiser les filtres' }).click();
    await field.fill('cours');
    await expect(dialog.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await page.screenshot({ path: `test-results/search-${width}.png` });
    await field.press('ArrowDown');
    await field.press('Enter');
    await expect(page).toHaveURL(/\/recordings\/r1\?tab=transcript&t=15$/);
    await expect(dialog).not.toBeVisible();
  });
}

test('navigue de Sumi à Quiz : squelette puis contenu, sans page blanche', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtures(page);
  await page.goto('/chat/c1');
  await page.getByRole('link', { name: 'Quiz et flashcards', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Chargement en cours', exact: true })).toBeVisible();
  await expect(page.getByText('Aucun quiz', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('le tutoriel reste dans le petit écran à chaque étape', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await fixtures(page);
  await page.goto('/chat');
  await expect(page.getByRole('textbox', { name: 'Votre question' })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('sv:tutorial')));
  const tutorial = page.getByRole('dialog', { name: 'Tutoriel' });
  for (let i = 0; i < 25; i++) {
    await expect(tutorial).toBeVisible();
    const box = (await tutorial.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(480);
    const finish = tutorial.getByRole('button', { name: 'Terminer', exact: true });
    if (await finish.count()) { await finish.click(); break; }
    const heading = await tutorial.getByRole('heading').innerText();
    await tutorial.getByRole('button', { name: 'Suivant', exact: true }).click();
    await expect(tutorial.getByRole('heading')).not.toHaveText(heading);
  }
  await expect(tutorial).not.toBeVisible();
});

async function noHorizontalScroll(page: Page) {
  const overflowing = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('*')).filter((el) => {
    const style = getComputedStyle(el);
    return el.getClientRects().length && style.visibility !== 'hidden' && /auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1;
  }).map((el) => `${el.tagName}.${el.className}`));
  expect(overflowing).toEqual([]);
  for (const selector of ['body', '#root', '#main', '[data-tour="rec-tabs"]']) {
    const el = page.locator(selector);
    if (await el.count()) expect(await el.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), selector).toBe(true);
  }
}

for (const width of [320, 768, 1440]) {
  test(`les tableaux d’administration ne débordent pas à ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await fixtures(page, true);
    await page.goto('/admin');
    await expect(page.getByRole('button', { name: 'Mot de passe', exact: true })).toBeVisible();
    await expect(page.getByText('whisper-large-v3-turbo', { exact: true })).toBeVisible();
    await noHorizontalScroll(page);
  });
}

for (const width of [320, 390, 768]) {
  test(`aucune barre horizontale dans les onglets, les textes ou le stockage à ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await fixtures(page);
    for (const tab of ['overview', 'transcript', 'summary', 'chat']) {
      await page.goto(`/recordings/r1?tab=${tab}`);
      await expect(page.getByRole('textbox', { name: 'Titre', exact: true })).toBeVisible();
      if (tab === 'summary') await expect(page.getByRole('table')).toBeVisible();
      if (tab === 'transcript') await expect(page.getByRole('button', { name: 'Corriger ce segment' })).toBeVisible();
      await noHorizontalScroll(page);
    }
    await page.goto('/storage');
    await expect(page.getByRole('checkbox', { name: /Sélectionner Enregistrement/ })).toBeVisible();
    await noHorizontalScroll(page);
    await page.getByRole('checkbox', { name: 'Tout sélectionner', exact: true }).check();
    await expect(page.getByRole('checkbox', { name: /Sélectionner Enregistrement/ })).toBeChecked();
  });

  test(`les étapes 4, 15, 18 et 19 laissent leur cible visible à ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    await fixtures(page);
    await page.goto('/chat');
    await expect(page.getByRole('textbox', { name: 'Votre question' })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('sv:tutorial')));
    const tutorial = page.getByRole('dialog', { name: 'Tutoriel' });
    const targets: Record<string, string> = { 'Prévenir, tester, démarrer': 'record-consent', 'Gérer votre stockage': 'nav-storage', 'Signaler un problème ou proposer une idée': 'nav-report', 'Besoin d’aide ?': 'nav-help' };
    const visited: string[] = [];
    for (let i = 0; i < 25; i++) {
      const heading = await tutorial.getByRole('heading').innerText();
      if (targets[heading]) {
        visited.push(heading);
        const target = page.locator(`[data-tour="${targets[heading]}"]`);
        await expect(target).toBeVisible();
        await expect.poll(async () => {
          const cardBox = (await tutorial.boundingBox())!;
          const targetBox = (await target.boundingBox())!;
          return cardBox.y >= 0 && cardBox.y <= 13 && cardBox.y + cardBox.height <= targetBox.y - 8 && targetBox.y + targetBox.height <= 641;
        }).toBe(true);
        await noHorizontalScroll(page);
        await page.screenshot({ path: `test-results/tutorial-${targets[heading]}-${width}.png` });
      }
      const finish = tutorial.getByRole('button', { name: 'Terminer', exact: true });
      if (await finish.count()) { await finish.click(); break; }
      await tutorial.getByRole('button', { name: 'Suivant', exact: true }).click();
      await expect(tutorial.getByRole('heading')).not.toHaveText(heading);
    }
    expect(visited).toHaveLength(4);
  });
}
