import { expect, test, type Page } from '@playwright/test';
import { ADMIN, CSRF, importAndWait, login, newUser, wavUpload } from './helpers';

// Petite fenêtre exprès : c'est là qu'une page « déborde » le plus facilement et qu'une 2e barre de défilement apparaît.
const SMALL = { width: 1280, height: 480 };

async function metrics(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector('main');
    return {
      docH: document.documentElement.scrollHeight, winH: window.innerHeight,
      docW: document.documentElement.scrollWidth, winW: window.innerWidth,
      bodyH: document.body.scrollHeight,
      mainScrollable: main ? main.scrollHeight > main.clientHeight : false,
    };
  });
}
async function expectSingleScrollbar(page: Page, label: string) {
  const m = await metrics(page);
  expect(m.docH, `${label} : la page entière ne doit pas défiler (2e barre)`).toBeLessThanOrEqual(m.winH + 1);
  expect(m.bodyH, `${label} : le corps de la page ne doit pas déborder`).toBeLessThanOrEqual(m.winH + 1);
  expect(m.docW, `${label} : pas de défilement horizontal`).toBeLessThanOrEqual(m.winW + 1);
}

test.describe('une seule barre de défilement', () => {
  test('REGRESSION : un quiz long ne déclenche pas de 2e barre (cases invisibles en position absolue)', async ({ browser }) => {
    const u = await newUser(browser, 'Scroll');
    await u.page.setViewportSize({ ...SMALL, height: 320 });
    const id = await importAndWait(u.page, wavUpload('quiz.wav'), 'Source du quiz');
    const g = await u.page.request.post('/api/quizzes/generate', { headers: CSRF, data: { recordingIds: [id], count: 2, types: ['mcq_single', 'true_false'] } });
    expect(g.status()).toBe(202);
    let quizId = '';
    await expect.poll(async () => { quizId = (await (await u.page.request.get('/api/quizzes')).json()).quizzes[0]?.id ?? ''; return quizId; }, { timeout: 60_000 }).not.toBe('');
    await u.page.goto(`/quizzes/${quizId}`);
    await expect(u.page.getByRole('button', { name: 'Corriger' })).toBeVisible();
    expect((await metrics(u.page)).mainScrollable).toBe(true); // la zone de contenu défile bien…
    await expectSingleScrollbar(u.page, 'quiz'); // …mais la page elle-même jamais
    await u.page.locator('main').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expectSingleScrollbar(u.page, 'quiz (bas de page)');
    await u.ctx.close();
  });

  test('toutes les pages de l’application : aucune barre de défilement de page ajoutée', async ({ browser }) => {
    const u = await newUser(browser, 'Pages');
    await u.page.setViewportSize(SMALL);
    await importAndWait(u.page, wavUpload('pages.wav'), 'Pour les pages');
    for (const path of ['/', '/recordings', '/favorites', '/summaries', '/study-sheets', '/study', '/chat', '/jobs', '/record', '/import', '/storage', '/folders', '/integrations', '/settings', '/help', '/report']) {
      await u.page.goto(path);
      await u.page.waitForLoadState('networkidle');
      await expectSingleScrollbar(u.page, path);
    }
    await u.ctx.close();
  });

  test('administration et fiche d’un enregistrement', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, ADMIN.email, ADMIN.password);
    await page.setViewportSize(SMALL);
    await page.goto('/admin');
    await page.waitForLoadState('networkidle');
    await expectSingleScrollbar(page, '/admin');
    await ctx.close();

    const u = await newUser(browser, 'Fiche');
    await u.page.setViewportSize(SMALL);
    const id = await importAndWait(u.page, wavUpload('fiche.wav'), 'Fiche détaillée');
    for (const tab of ['overview', 'transcript', 'summary', 'study', 'quiz', 'chat', 'exports']) {
      await u.page.goto(`/recordings/${id}?tab=${tab}`);
      await u.page.waitForLoadState('networkidle');
      await expectSingleScrollbar(u.page, `fiche (${tab})`);
    }
    await u.ctx.close();
  });

  test('sur téléphone : pas de défilement horizontal ni de 2e barre', async ({ browser }) => {
    const u = await newUser(browser, 'Mobile');
    await u.page.setViewportSize({ width: 375, height: 700 });
    for (const path of ['/', '/recordings', '/import', '/storage', '/settings', '/report']) {
      await u.page.goto(path);
      await u.page.waitForLoadState('networkidle');
      await expectSingleScrollbar(u.page, `mobile ${path}`);
    }
    await u.ctx.close();
  });
});
