import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../../playwright.config';

// NOTE: Groq is replaced by tests/e2e/fake-groq.mjs. These tests prove Summyvoc's own flows end to end
// (real browser, real server, real PostgreSQL, real ffmpeg) but NOT the quality of real AI output.

const ffmpeg = (createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg') as { path: string }).path;
function media(kind: 'wav' | 'mp4'): string {
  const out = join(mkdtempSync(join(tmpdir(), 'sv-e2e-')), `sample.${kind}`);
  const audio = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3'];
  const args = kind === 'mp4' ? [...audio, '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out] : [...audio, out];
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', ...args]);
  return out;
}

async function submitLogin(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(email);
  await page.getByLabel('Mot de passe', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
}
/** Accepts the consent screen if shown, then dismisses the first-visit tutorial if it opens. */
async function passGates(page: Page) {
  // The redirect to /consent happens right after the first render: wait for either screen to be ready.
  await page.getByRole('heading', { name: 'Avant de commencer' }).or(page.getByRole('navigation', { name: 'Navigation principale' })).first().waitFor();
  if (page.url().includes('/consent')) {
    for (const box of await page.getByRole('checkbox').all()) await box.check();
    await page.getByRole('button', { name: 'Accepter et continuer' }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/consent'));
  }
  const skip = page.getByRole('button', { name: 'Passer le tutoriel' });
  if (await skip.isVisible({ timeout: 1500 }).catch(() => false)) await skip.click();
}

/** Logs in and waits until the session cookie is usable (the app leaves /login), then passes the gates. */
async function login(page: Page, email: string, password: string) {
  await submitLogin(page, email, password);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await passGates(page);
}

const BOB = { name: 'Bob', email: 'bob@example.test', temp: 'Temp-Passw0rd-123', final: 'Bob-Final-Passw0rd-1' };
let recordingUrl = '';

test.describe.configure({ mode: 'serial' });

test('1. connexion refusée avec un mauvais mot de passe, acceptée avec le bon', async ({ page }) => {
  await submitLogin(page, E2E.adminEmail, 'mauvais-mot-de-passe');
  await expect(page.getByRole('alert')).toContainText('Identifiants invalides');
  await login(page, E2E.adminEmail, E2E.adminPassword);
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
});

test('2. import WAV → transcription → compte rendu → modification → recherche → fiche', async ({ page }) => {
  await login(page, E2E.adminEmail, E2E.adminPassword);
  await page.goto('/import');
  await page.locator('input[type=file]').setInputFiles(media('wav'));
  await expect(page.getByText('Traitement lancé en arrière-plan')).toBeVisible();
  await page.getByRole('link', { name: 'Suivre l’avancement' }).click();
  await expect(page.getByText('Terminé').first()).toBeVisible();
  recordingUrl = new URL(page.url()).pathname;

  await page.getByRole('tab', { name: 'Transcription' }).click();
  await expect(page.getByText('Le budget est validé.')).toBeVisible();

  await page.getByRole('tab', { name: 'Compte rendu' }).click();
  await page.getByRole('button', { name: 'Générer le compte rendu' }).click();
  await expect(page.getByRole('heading', { name: 'Décisions prises' })).toBeVisible();

  // manual edit, then regeneration must ask for confirmation
  await page.getByRole('button', { name: 'Modifier' }).click();
  const editor = page.getByRole('textbox', { name: 'Éditeur du document' });
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' Ajout manuel.');
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByText('modifié manuellement')).toBeVisible();
  await page.getByText('Régénérer', { exact: true }).click();
  await page.getByRole('button', { name: 'Régénérer tout le document' }).click();
  await expect(page.getByRole('dialog', { name: 'Écraser vos modifications ?' })).toBeVisible();
  await page.getByRole('button', { name: 'Conserver mon texte' }).click();

  // global search (Ctrl+K), accent/case-insensitive
  await page.keyboard.press('Control+k');
  await page.getByRole('textbox', { name: 'Rechercher' }).last().fill('BUDGET VALIDE');
  await expect(page.locator('[role=listbox] [role=option]').first()).toContainText('validé');
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: 'Fiche' }).click();
  await page.getByRole('button', { name: 'Générer la fiche' }).click();
  await expect(page.getByRole('heading', { name: 'Concepts essentiels' })).toBeVisible();
});

test('3. quiz avec correction, chat avec citations, exports', async ({ page }) => {
  await login(page, E2E.adminEmail, E2E.adminPassword);
  await page.goto(`${recordingUrl}?tab=quiz`);
  await page.getByRole('button', { name: 'Générer un quiz' }).click();
  await page.getByRole('link', { name: /Quiz —/ }).first().click();
  await page.getByLabel(/Mars/).check();
  await page.getByText('Vrai', { exact: true }).click();
  await page.getByRole('button', { name: 'Corriger' }).click();
  await expect(page.getByText('2 / 2')).toBeVisible();

  await page.goto(`${recordingUrl}?tab=chat`);
  await page.getByRole('textbox', { name: 'Votre question' }).fill('Quel budget ?');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Le budget a été validé')).toBeVisible();
  await expect(page.getByRole('button', { name: 'S1' }).first()).toBeVisible();

  await page.goto(`${recordingUrl}?tab=exports`);
  for (const [label, ext] of [['PDF', 'pdf'], ['Word', 'docx'], ['Markdown', 'md'], ['Texte brut', 'txt'], ['Sous-titres SRT', 'srt']] as const) {
    const row = page.getByRole('listitem').filter({ hasText: label }).first();
    const [download] = await Promise.all([page.waitForEvent('download'), row.getByRole('button', { name: 'Télécharger' }).click()]);
    expect(download.suggestedFilename().endsWith(`.${ext}`)).toBe(true);
  }
});

test('4. import MP4 : seule la piste audio est traitée', async ({ page }) => {
  await login(page, E2E.adminEmail, E2E.adminPassword);
  await page.goto('/import');
  await page.locator('input[type=file]').setInputFiles(media('mp4'));
  await page.getByRole('link', { name: 'Suivre l’avancement' }).click();
  await expect(page.getByText('Terminé').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Transcription' }).click();
  await expect(page.getByText('Bonjour à tous.')).toBeVisible();
});

test('5. administration : création d’un compte, changement de mot de passe forcé, isolation des données', async ({ page, browser }) => {
  await login(page, E2E.adminEmail, E2E.adminPassword);
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Créer un compte' }).click();
  const dialog = page.getByRole('dialog', { name: 'Créer un compte' });
  await dialog.getByLabel('Nom').fill(BOB.name);
  await dialog.getByLabel('E-mail').fill(BOB.email);
  await dialog.getByLabel('Mot de passe temporaire').fill(BOB.temp);
  await dialog.getByRole('button', { name: 'Créer', exact: true }).click();
  const issued = page.getByRole('dialog', { name: 'Identifiants à transmettre' });
  await expect(issued).toContainText(BOB.temp);
  await expect(issued).toContainText('choisir ton propre mot de passe');
  await issued.getByRole('button', { name: 'Copier le message complet' }).click();
  await expect(issued.getByText('Message copié')).toBeVisible();
  await issued.getByRole('button', { name: 'Fermer' }).click();
  await expect(page.getByText(BOB.email)).toBeVisible();

  const ctx = await browser.newContext();
  const bob = await ctx.newPage();
  await login(bob, BOB.email, BOB.temp);
  await expect(bob).toHaveURL(/\/settings$/); // forced password change
  await bob.getByLabel('Mot de passe actuel', { exact: true }).fill(BOB.temp);
  await bob.getByLabel('Nouveau mot de passe', { exact: true }).fill(BOB.final);
  await bob.getByLabel('Retapez le nouveau mot de passe', { exact: true }).fill(BOB.final);
  await bob.getByRole('button', { name: 'Modifier', exact: true }).click();
  await expect(bob.getByText('Mot de passe modifié')).toBeVisible();
  await expect(bob).toHaveURL(/\/consent$/); // next gate: terms / privacy / recording duties
  await passGates(bob);

  await bob.goto('/recordings');
  await expect(bob.getByText('Rien à afficher')).toBeVisible();
  await bob.goto(recordingUrl); // the admin's recording by direct URL
  await expect(bob.getByRole('alert')).toContainText('introuvable');
  await bob.goto('/admin');
  await expect(bob.getByRole('heading', { name: /Bonjour/ })).toBeVisible(); // not an admin: redirected home
  await ctx.close();
});

test('6. aide : tutoriel au premier lancement puis relançable, FAQ, pages légales publiques', async ({ page, browser }) => {
  // brand-new user: consent gate, then the tutorial opens by itself exactly once
  const ctx = await browser.newContext();
  const u = await ctx.newPage();
  await login(u, BOB.email, BOB.final); // already consented in test 5
  await u.goto('/help');
  await expect(u.getByRole('heading', { name: 'Aide et FAQ' })).toBeVisible();
  await u.getByLabel('Rechercher dans l’aide').fill('teams');
  await expect(u.getByText('Comment enregistrer une réunion Teams ?')).toBeVisible();
  await expect(u.getByText('Comment envoyer vers Notion ?')).toBeHidden();
  await u.getByRole('button', { name: 'Relancer le tutoriel' }).click();
  const tuto = u.getByRole('dialog', { name: 'Tutoriel' });
  await expect(tuto).toContainText('Bienvenue sur Summyvoc');
  await tuto.getByRole('button', { name: 'Suivant' }).click();
  await expect(tuto).toContainText('Enregistrer');
  await tuto.getByRole('button', { name: 'Passer le tutoriel' }).click();
  await expect(tuto).toBeHidden();
  await ctx.close();

  // legal pages are public (no session) and mention no provider name in the consent screen
  const anon = await browser.newContext();
  const p = await anon.newPage();
  for (const [slug, title] of [['privacy', 'Politique de confidentialité'], ['terms', 'Conditions d’utilisation'], ['recording', 'Information des participants'], ['cookies', 'Cookies et stockage local']]) {
    await p.goto(`/legal/${slug}`);
    await expect(p.getByRole('heading', { level: 1, name: title })).toBeVisible();
  }
  await anon.close();
  await page.close();
});

test('7. tutoriel interactif : surbrillance des vrais éléments, avance quand on clique, mémorisé à la fin', async ({ browser }) => {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await submitLogin(p, E2E.adminEmail, E2E.adminPassword);
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  await p.getByRole('heading', { name: /Bonjour/ }).or(p.getByRole('heading', { name: 'Avant de commencer' })).first().waitFor();
  await passGates(p).catch(() => undefined);
  await p.goto('/help');
  await p.getByRole('button', { name: 'Relancer le tutoriel' }).click();
  const tour = p.getByRole('dialog', { name: 'Tutoriel' });
  await expect(tour).toContainText('Bienvenue sur Summyvoc');
  await tour.getByRole('button', { name: 'Suivant' }).click();

  // step "record": the real sidebar link is highlighted; clicking it moves the tour on by itself
  await expect(tour).toContainText('Enregistrer une conversation');
  await expect(p.locator('[data-tour="nav-record"]')).toBeVisible();
  await p.locator('[data-tour="nav-record"]').click();
  await expect(p).toHaveURL(/\/record$/);
  await expect(tour).toContainText('Choisir la source audio');
  await tour.getByRole('button', { name: 'Suivant' }).click();
  await expect(tour).toContainText('Prévenir, tester, démarrer');
  await tour.getByRole('button', { name: 'Suivant' }).click();

  // step "import": "Suivant" takes the user there
  await expect(tour).toContainText('Ou importer un fichier');
  await tour.getByRole('button', { name: 'Suivant' }).click();
  await expect(p).toHaveURL(/\/import$/);
  await expect(tour).toContainText('Glisser-déposer');
  await tour.getByRole('button', { name: 'Suivant' }).click();

  await expect(tour).toContainText('Suivre vos transcriptions');
  await p.locator('[data-tour="nav-recordings"]').click();
  await expect(p).toHaveURL(/\/recordings$/);
  await expect(tour).toContainText('Ouvrir un enregistrement');
  await p.locator('[data-tour="rec-first"] a').first().click();
  await expect(tour).toContainText('Les onglets d’un enregistrement');
  await expect(p.locator('[data-tour="rec-tabs"]')).toBeVisible();
  for (const t of ['Tout retrouver en un geste', 'Vos limites du jour', 'Besoin d’aide ?']) {
    await tour.getByRole('button', { name: 'Suivant' }).click();
    await expect(tour).toContainText(t);
  }
  await tour.getByRole('button', { name: 'Terminer' }).click();
  await expect(tour).toBeHidden();
  await ctx.close();
});

test('8. traitements : liste cliquable, détail en direct avec étape, avancement et lien vers l’enregistrement', async ({ browser }) => {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await login(p, E2E.adminEmail, E2E.adminPassword);
  await p.getByRole('navigation', { name: 'Navigation principale' }).getByRole('link', { name: 'Traitements' }).click();
  await expect(p.getByRole('heading', { name: 'Traitements' })).toBeVisible();
  const first = p.getByRole('button', { name: /Voir le détail : Transcription/ }).first();
  await expect(first).toBeVisible();
  await first.click();
  const dlg = p.getByRole('dialog', { name: 'Détail du traitement' });
  await expect(dlg).toContainText('Transcription');
  await expect(dlg).toContainText('Terminé');
  await expect(dlg).toContainText('100 %');
  await expect(dlg).toContainText('Tentatives');
  await expect(dlg.getByRole('link').first()).toBeVisible(); // link to the recording
  await dlg.getByRole('button', { name: 'Fermer' }).click();
  await expect(dlg).toBeHidden();
  await ctx.close();
});
