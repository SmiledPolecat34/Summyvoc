import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { E2E } from '../../playwright.config';

// Groq est remplacé par tests/e2e/fake-groq.mjs : ces tests prouvent les parcours de Summyvoc (vrai navigateur, vrai serveur,
// vraie base PostgreSQL, vrai ffmpeg) mais PAS la qualité des réponses réelles de l'IA.

export const CSRF = { 'X-Requested-With': 'summyvoc' };
export const ADMIN = { email: E2E.adminEmail, password: E2E.adminPassword };

const ffmpeg = (createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg') as { path: string }).path;
const tmp = () => mkdtempSync(join(tmpdir(), 'sv-e2e-'));

export function wavFile(seconds = 3): string {
  const out = join(tmp(), 'sample.wav');
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, out]);
  return out;
}
export const wavBuffer = (seconds = 3) => readFileSync(wavFile(seconds));

/** PDF minimal mais valide : une ligne de texte par entrée, une page par tableau. */
export function pdfBuffer(pages: string[][]): Buffer {
  const objs: string[] = [];
  const fontId = 3 + pages.length * 2;
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  pages.forEach((lines, i) => {
    const content = lines.length ? `BT /F1 12 Tf 50 740 Td ${lines.map((l) => `(${l}) Tj 0 -16 Td`).join(' ')} ET` : '';
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Boîte de confirmation de l'application (remplace window.confirm) : la valide par son bouton principal. */
export async function acceptConfirm(page: Page, name: string | RegExp, opts: { type?: string } = {}) {
  const dialog = page.getByRole('dialog', { name });
  await expect(dialog).toBeVisible();
  if (opts.type) await dialog.getByRole('textbox').fill(opts.type);
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog).toHaveCount(0);
}
/** La refuse (bouton Annuler) et vérifie qu'elle se ferme. */
export async function cancelConfirm(page: Page, name: string | RegExp) {
  const dialog = page.getByRole('dialog', { name });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /^(Annuler|Continuer)/ }).click();
  await expect(dialog).toHaveCount(0);
}

export async function submitLogin(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(email);
  await page.getByLabel('Mot de passe', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
}

/** Accepte l'écran de consentement s'il apparaît, puis ferme le tutoriel du premier lancement. */
export async function passGates(page: Page) {
  await page.getByRole('heading', { name: 'Avant de commencer' }).or(page.getByRole('navigation', { name: 'Navigation principale' })).first().waitFor();
  if (page.url().includes('/consent')) {
    for (const box of await page.getByRole('checkbox').all()) await box.check();
    await page.getByRole('button', { name: 'Accepter et continuer' }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/consent'));
  }
  const me = await (await page.request.get('/api/auth/me')).json();
  if (me.user.mustChangePassword) return;
  await expect(page.getByRole('navigation', { name: 'Navigation principale' })).toBeVisible();
  if (!me.user.preferences?.tutorialDone) {
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/auth/preferences') && r.request().method() === 'PATCH');
    await page.getByRole('button', { name: 'Passer le tutoriel', exact: true }).click();
    await saved;
    await expect(page.getByRole('dialog', { name: 'Tutoriel' })).toHaveCount(0);
  }
}

/** Keyboard shortcuts are installed by the hydrated shell, after the initial HTML navigation. */
export async function openGlobalSearch(page: Page) {
  await expect(page.getByRole('navigation', { name: 'Navigation principale' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Recherche globale' });
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function login(page: Page, email: string, password: string) {
  await submitLogin(page, email, password);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await passGates(page);
}

export async function newAdminPage(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, ADMIN.email, ADMIN.password);
  return { ctx, page };
}

export interface TestUser { email: string; password: string; name: string; id: string; ctx: BrowserContext; page: Page }

let counter = 0;
/** Crée un compte neuf (via l'administration), se connecte, choisit son mot de passe et passe les écrans d'accueil. */
export async function newUser(browser: Browser, label: string, opts: { limits?: Record<string, number>; permissions?: string[]; launch?: object } = {}): Promise<TestUser> {
  const admin = await newAdminPage(browser);
  const email = `${label.toLowerCase().replace(/[^a-z0-9]/g, '')}-${Date.now()}-${counter++}@example.test`;
  const temp = 'Temp-Phase-Zero-12';
  const password = 'Final-Phase-One-34';
  const created = await admin.page.request.post('/api/admin/users', { headers: CSRF, data: { name: label, email, password: temp } });
  expect(created.ok(), await created.text()).toBe(true);
  const id = (await created.json()).user.id as string;
  if (opts.limits) {
    const r = await admin.page.request.patch(`/api/admin/users/${id}`, { headers: CSRF, data: { limits: opts.limits } });
    expect(r.ok()).toBe(true);
  }
  await admin.ctx.close();

  const ctx = await browser.newContext({ permissions: opts.permissions });
  const page = await ctx.newPage();
  await login(page, email, temp);
  await expect(page).toHaveURL(/\/settings$/);
  await page.getByLabel('Mot de passe actuel', { exact: true }).fill(temp);
  await page.getByLabel('Nouveau mot de passe', { exact: true }).fill(password);
  await page.getByLabel('Retapez le nouveau mot de passe', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Modifier', exact: true }).click();
  await expect(page.getByText('Mot de passe modifié')).toBeVisible();
  await passGates(page);
  return { email, password, name: label, id, ctx, page };
}

/** Importe un fichier par l'API et attend la fin du traitement. Renvoie l'identifiant de l'enregistrement. */
export async function importAndWait(page: Page, file: { name: string; mimeType: string; buffer: Buffer }, title?: string, timeoutMs = 60_000): Promise<string> {
  const r = await page.request.post('/api/recordings/import', { headers: CSRF, multipart: { file, ...(title ? { title } : {}) } });
  expect(r.ok(), await r.text()).toBe(true);
  const id = (await r.json()).recording.id as string;
  await expect.poll(async () => (await (await page.request.get(`/api/recordings/${id}`)).json()).recording.status, { timeout: timeoutMs }).toMatch(/COMPLETED|FAILED/);
  return id;
}

export const wavUpload = (name = 'reunion.wav') => ({ name, mimeType: 'audio/wav', buffer: wavBuffer() });
export const pdfUpload = (pages: string[][], name = 'cours.pdf') => ({ name, mimeType: 'application/pdf', buffer: pdfBuffer(pages) });
