import { expect, test, type Page } from '@playwright/test';
import { ADMIN, CSRF, importAndWait, login, newUser, openGlobalSearch, wavUpload } from './helpers';

/** Liste les éléments cliquables dont le curseur n'est pas celui attendu (main, ou « interdit » si désactivé). */
async function badCursors(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = [];
    const sel = 'button, a[href], summary, select, input[type=checkbox], input[type=radio], [role=tab], [role=button]';
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === 'hidden') continue; // invisible : sans importance
      const cursor = getComputedStyle(el).cursor;
      const disabled = (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
      const expected = disabled ? 'not-allowed' : 'pointer';
      if (cursor !== expected) bad.push(`${el.tagName.toLowerCase()} « ${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)} » : ${cursor} (attendu ${expected})`);
    }
    return bad;
  });
}

test.describe('curseur et interactions', () => {
  test('CURSEUR : tous les boutons, liens et cases ont la main (et « interdit » une fois désactivés), y compris les boutons turquoises', async ({ browser }) => {
    const u = await newUser(browser, 'Curseur');
    await importAndWait(u.page, wavUpload('c.wav'), 'Pour les curseurs');
    for (const path of ['/', '/recordings', '/record', '/import', '/storage', '/folders', '/settings', '/report', '/help', '/integrations']) {
      await u.page.goto(path);
      await u.page.waitForLoadState('networkidle');
      expect(await badCursors(u.page), path).toEqual([]);
    }
    await u.page.goto('/recordings');
    const primary = u.page.getByRole('button', { name: 'Nouveau' });
    expect(await primary.evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer');
    await u.page.goto('/report'); // « Envoyer » est désactivé tant que le message est trop court
    expect(await u.page.getByRole('button', { name: 'Envoyer' }).evaluate((el) => getComputedStyle(el).cursor)).toBe('not-allowed');
    await u.ctx.close();
  });

  test('CURSEUR sur la page de connexion (bouton turquoise)', async ({ page }) => {
    await page.goto('/login');
    expect(await page.getByRole('button', { name: 'Se connecter' }).evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer');
    expect(await page.getByRole('button', { name: 'Afficher le mot de passe' }).evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer');
  });
});

test.describe('thème, navigation et accessibilité', () => {
  test('le thème sombre se choisit dans les paramètres et survit à un rechargement', async ({ browser }) => {
    const u = await newUser(browser, 'Theme');
    await u.page.goto('/settings');
    await u.page.getByLabel('Thème').selectOption('dark');
    await expect(u.page.locator('html')).toHaveClass(/dark/);
    await u.page.reload();
    await expect(u.page.locator('html')).toHaveClass(/dark/);
    await u.page.getByLabel('Thème').selectOption('light');
    await expect(u.page.locator('html')).not.toHaveClass(/dark/);
    await u.ctx.close();
  });

  test('menu mobile : s’ouvre, permet de naviguer et se referme', async ({ browser }) => {
    const u = await newUser(browser, 'Mobile');
    await u.page.setViewportSize({ width: 375, height: 760 });
    await u.page.goto('/');
    await u.page.getByRole('button', { name: 'Ouvrir le menu' }).click();
    await u.page.getByRole('link', { name: 'Stockage' }).click();
    await expect(u.page).toHaveURL(/\/storage$/);
    await expect(u.page.getByRole('heading', { name: 'Stockage', exact: true })).toBeVisible();
    await u.ctx.close();
  });

  test('lien d’évitement au clavier et titre de page unique', async ({ browser }) => {
    const u = await newUser(browser, 'Clavier');
    await u.page.goto('/recordings');
    await expect(u.page.getByRole('heading', { name: 'Mes transcriptions', exact: true })).toBeVisible();
    await u.page.keyboard.press('Tab');
    await expect(u.page.getByRole('link', { name: 'Aller au contenu' })).toBeFocused();
    await expect(u.page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await u.ctx.close();
  });

  test('une adresse inconnue ramène à l’accueil', async ({ browser }) => {
    const u = await newUser(browser, 'Perdu');
    await u.page.goto('/cette-page-nexiste-pas');
    await expect(u.page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
    await u.ctx.close();
  });

  test('Échap ferme la recherche globale ; le focus revient sur la page', async ({ browser }) => {
    const u = await newUser(browser, 'Echap');
    await u.page.goto('/');
    await openGlobalSearch(u.page);
    await expect(u.page.getByRole('dialog', { name: 'Recherche globale' })).toBeVisible();
    await u.page.keyboard.press('Escape');
    await expect(u.page.getByRole('dialog', { name: 'Recherche globale' })).toHaveCount(0);
    await u.ctx.close();
  });
});

test.describe('Notion', () => {
  test('un utilisateur voit que Notion n’est pas activé et n’a pas de panneau d’import', async ({ browser }) => {
    const u = await newUser(browser, 'Notion');
    await u.page.goto('/integrations');
    await expect(u.page.getByText(/Notion n’est pas activé sur ce serveur/)).toBeVisible();
    await expect(u.page.getByText('Non connecté')).toBeVisible();
    await expect(u.page.getByRole('button', { name: 'Connecter Notion' })).toHaveCount(0);
    await expect(u.page.getByRole('heading', { name: 'Importer depuis Notion' })).toHaveCount(0);
    await u.page.goto('/import');
    await expect(u.page.getByRole('heading', { name: 'Importer depuis Notion' })).toHaveCount(0);
    expect((await u.page.request.get('/api/integrations/notion/connect')).status()).toBe(503);
    const imp = await u.page.request.post('/api/integrations/notion/import', { headers: CSRF, data: { pageId: '1'.repeat(32) } });
    expect(imp.status()).toBe(409);
    await u.ctx.close();
  });

  test('REGRESSION : l’adresse de redirection suit le site visité (localhost, 127.0.0.1, ou le domaine de production)', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/integrations');
    await expect(page.getByText('http://localhost:3100/api/integrations/notion/callback')).toBeVisible();
    await expect(page.getByText(/localhost en développement, l’URL du site en production/)).toBeVisible();
    await ctx.close();

    const other = await browser.newContext();
    const p2 = await other.newPage();
    await p2.goto('http://127.0.0.1:3100/login');
    await p2.getByLabel('Adresse e-mail').fill(ADMIN.email);
    await p2.getByLabel('Mot de passe', { exact: true }).fill(ADMIN.password);
    await p2.getByRole('button', { name: 'Se connecter' }).click();
    await p2.waitForURL((u) => !u.pathname.startsWith('/login'));
    await p2.goto('http://127.0.0.1:3100/integrations');
    await expect(p2.getByText('http://127.0.0.1:3100/api/integrations/notion/callback')).toBeVisible(); // même serveur, autre adresse
    await other.close();
  });

  test('l’adresse de redirection derrière un proxy HTTPS reprend le domaine public', async ({ browser }) => {
    const u = await newUser(browser, 'Proxy');
    const r = await u.page.request.get('/api/integrations', { headers: { 'X-Forwarded-Proto': 'https', Host: 'summyvoc.onrender.com' } });
    expect((await r.json()).available.notion.redirectUri).toBe('https://summyvoc.onrender.com/api/integrations/notion/callback');
    await u.ctx.close();
  });
});
