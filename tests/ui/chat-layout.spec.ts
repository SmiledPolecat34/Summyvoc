import { expect, test, type Page } from '@playwright/test';
import { CONSENT_VERSION } from '@summyvoc/shared';

async function fixtures(page: Page) {
  let created = false;
  const conversations = () => [{ id: 'c1', title: 'Un cours avec un titre particulièrement long pour vérifier la largeur', recordingIds: ['r1'] }, ...(created ? [{ id: 'c2', title: 'Nouvelle question', recordingIds: ['r1'] }] : [])];
  const messages = Array.from({ length: 18 }, (_, i) => ({
    id: `m${i}`, role: i % 2 === 0 ? 'user' : 'assistant',
    content: i % 2 === 0 ? `Question ${i} : ${'unmotvraimentlong'.repeat(15)}` : `Réponse ${i} avec une explication et une citation [S1].\n\n| Notion | Explication |\n|---|---|\n| Exemple | ${'sansespace'.repeat(15)} |\n\n\`\`\`txt\n${'x'.repeat(180)}\n\`\`\``,
    sources: i % 2 ? [{ ref: 'S1', recordingId: 'r1', title: 'Cours', startSec: 0, text: 'Passage de référence' }] : [],
  }));
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api', '');
    let body: unknown;
    if (path === '/auth/me') body = { user: { id: 'u1', name: 'Alice', email: 'alice@example.test', role: 'USER', mustChangePassword: false, preferences: { consent: { version: CONSENT_VERSION }, tutorialDone: true } }, quota: { limits: { dailyAudioMinutes: 180, dailyLlmRequests: 100, storageMb: 100 }, used: { audioMinutes: 20, llmRequests: 2 } } };
    else if (path === '/storage/summary') body = { quotaBytes: 100000000, usedBytes: 1000 };
    else if (path === '/chat/conversations') body = { conversations: conversations() };
    else if (path === '/chat/conversations/c1') body = { messages };
    else if (path === '/chat/conversations/c2') body = { messages: [{ role: 'user', content: 'Explique ce cours' }, { role: 'assistant', content: 'Voici une explication de Sumi.' }] };
    else if (path === '/chat/suggestions') body = { suggestions: ['Quels sont les points essentiels ?', 'Explique cette notion simplement.'] };
    else if (path === '/chat/sources') body = { max: 50, folders: [{ id: 'f1', name: 'Cours', color: '#0f766e' }, { id: 'f2', name: 'Sous-dossier', parentId: 'f1', color: '#0f766e' }], recordings: [{ id: 'r1', folderId: 'f2', title: 'Un fichier avec un nom très long '.repeat(7), source: 'IMPORT', durationSec: 60 }] };
    else if (path === '/chat/send') {
      created = true;
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: meta\ndata: {"conversationId":"c2","sources":[]}\n\nevent: delta\ndata: {"t":"Voici une explication de Sumi."}\n\nevent: done\ndata: {"sources":[]}\n\n' });
    }
    else if (path === '/folders') body = { folders: [] };
    else if (path === '/recordings/r1') body = { recording: { id: 'r1', title: 'Mon cours', status: 'COMPLETED', source: 'IMPORT', language: 'fr', durationSec: 60, favorite: false, tags: [], metadata: {}, createdAt: new Date().toISOString() }, documents: [], jobs: [], exports: [] };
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
  await expect(page).toHaveURL(/\/chat\/c2$/);
  await expect(page.getByRole('article', { name: 'Réponse de Sumi' })).toContainText('Voici une explication');
  await composerFits(page, 844);
});

test('la saisie reste visible dans l’onglet Sumi d’un enregistrement sur mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await fixtures(page);
  await page.goto('/recordings/r1?tab=chat');
  await expect(page.getByRole('tab', { name: 'Sumi' })).toHaveAttribute('aria-selected', 'true');
  await composerFits(page, 640);
});
