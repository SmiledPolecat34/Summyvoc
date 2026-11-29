import { randomBytes } from 'node:crypto';
import type { ProcessingJob } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { normalizeForSearch, notionConfigSchema } from '@summyvoc/shared';
import { env, isProd } from '../../config/env.js';
import { badRequest, conflict, decrypt, encrypt, forbidden, h, HttpError, logger, notFound, parse, prisma, safeEqual, sha256 } from '../../shared/core.js';
import { requireAuth } from '../auth/auth.js';
import { buildMarkdown, toBlocks } from '../exports/exports.js';
import { completionListeners, enqueue, PermanentError, registerHandler } from '../jobs/queue.js';
import { ownedRecording } from '../recordings/recordings.js';
import { fetchWithRetry } from '../transcription/groq.js';
import { chunkText, MAX_DOCUMENT_CHARS, saveDocumentPassages, toVirtualPages } from '../transcription/document.js';
import { assertStorage } from '../storage/storage.js';

const API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28'; // stable, supports parent pages and classic databases
const STATE_COOKIE = 'sv_notion_state';

export const notionConfigured = () => Boolean(env.NOTION_CLIENT_ID && env.NOTION_CLIENT_SECRET);

/**
 * Adresse par laquelle l'utilisateur accède à l'app, déduite de la requête : localhost:5173 en dev, l'URL Render en prod.
 * (Le proxy est de confiance : `trust proxy` donne le bon protocole derrière Render.) Aucune URL à configurer à la main.
 */
const originOf = (req: Request) => `${req.protocol}://${req.get('host')}`;
/** URI de retour OAuth : celle de l'adresse courante, sauf si NOTION_REDIRECT_URI force une valeur précise. */
export const notionRedirectUri = (req: Request) => env.NOTION_REDIRECT_URI || `${originOf(req)}/api/integrations/notion/callback`;

/* ------------------------------ Notion HTTP ------------------------------ */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;

async function notion(token: string, method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
  // Notion allows ~3 requests/second per integration: space calls out, and back off on 429 (fetchWithRetry).
  const wait = 350 - (Date.now() - lastCall);
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
  const res = await fetchWithRetry(() =>
    fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }),
  );
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = String(data.code ?? res.status);
    if (res.status === 401) throw new PermanentError('Accès Notion révoqué ou expiré : reconnectez Notion.', 'NOTION_AUTH');
    if (res.status === 403 || code === 'restricted_resource') throw new PermanentError('Notion n’autorise pas cette action : partagez la page/base de destination avec l’intégration Summyvoc.', 'NOTION_FORBIDDEN');
    if (res.status === 404) throw new PermanentError('Page ou base Notion introuvable (non partagée avec Summyvoc ?).', 'NOTION_NOT_FOUND');
    throw new HttpError(502, `Erreur Notion (${code})`, 'NOTION_ERROR');
  }
  return data;
}

/* ------------------------------ markdown -> Notion blocks ------------------------------ */
type RichText = { type: 'text'; text: { content: string }; annotations?: Record<string, boolean> };
const rt = (runs: { text: string; bold?: boolean; italics?: boolean; code?: boolean }[]): RichText[] => {
  const out: RichText[] = [];
  for (const r of runs) {
    for (let i = 0; i < Math.max(1, r.text.length); i += 1900) {
      const content = r.text.slice(i, i + 1900); // hard limit is 2000 chars per rich_text item
      if (!content) continue;
      out.push({ type: 'text', text: { content }, annotations: { bold: !!r.bold, italic: !!r.italics, code: !!r.code } });
    }
  }
  return out.slice(0, 95);
};

export function markdownToNotionBlocks(md: string): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  for (const b of toBlocks(md)) {
    switch (b.t) {
      case 'h': blocks.push({ object: 'block', type: `heading_${Math.min(3, Math.max(1, b.level))}`, [`heading_${Math.min(3, Math.max(1, b.level))}`]: { rich_text: rt(b.runs) } }); break;
      case 'p': if (b.runs.length) blocks.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: rt(b.runs) } }); break;
      case 'li': {
        const type = b.ordered ? 'numbered_list_item' : 'bulleted_list_item';
        blocks.push({ object: 'block', type, [type]: { rich_text: rt(b.runs) } }); // nesting is flattened
        break;
      }
      case 'code': blocks.push({ object: 'block', type: 'code', code: { language: 'plain text', rich_text: rt([{ text: b.text }]) } }); break;
      case 'hr': blocks.push({ object: 'block', type: 'divider', divider: {} }); break;
      case 'table': {
        const width = b.head.length;
        const row = (cells: typeof b.head) => ({ object: 'block', type: 'table_row', table_row: { cells: Array.from({ length: width }, (_, i) => rt(cells[i] ?? [])) } });
        blocks.push({ object: 'block', type: 'table', table: { table_width: width, has_column_header: true, has_row_header: false, children: [row(b.head), ...b.rows.slice(0, 98).map(row)] } });
        break;
      }
    }
  }
  return blocks;
}

/* ------------------------------ zero-config destination ------------------------------ */
interface SearchResult { id: string; object: string; url?: string; title?: { plain_text: string }[]; properties?: Record<string, { type: string; title?: { plain_text: string }[] }> }
const pageTitle = (r: SearchResult) => r.title?.map((t) => t.plain_text).join('') || Object.values(r.properties ?? {}).find((p) => p.type === 'title')?.title?.map((t) => t.plain_text).join('') || 'Sans titre';
const APP_PAGE = 'Summyvoc';

/**
 * Right after the OAuth consent the user has already shared at least one page with the integration. We use it to set
 * everything up without any manual step: reuse (or create) a "Summyvoc" page under a shared page, make it the export
 * destination and turn on automatic export. Failures are non-fatal: the user can still choose a destination by hand.
 */
export async function autoConfigureDestination(userId: string, token: string): Promise<{ destinationTitle: string } | null> {
  const search = async (query: string) => ((await notion(token, 'POST', '/search', { query, filter: { property: 'object', value: 'page' }, page_size: 20 })) as { results: SearchResult[] }).results;
  const existing = (await search(APP_PAGE)).find((r) => pageTitle(r) === APP_PAGE);
  let destinationId = existing?.id;
  if (!destinationId) {
    const parent = (await search('')).find((r) => r.object === 'page');
    if (!parent) return null; // nothing shared yet: the UI explains how to share a page
    const page = (await notion(token, 'POST', '/pages', {
      parent: { page_id: parent.id },
      properties: { title: { title: [{ type: 'text', text: { content: APP_PAGE } }] } },
      children: [{ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'Comptes rendus, fiches et transcriptions exportés automatiquement depuis Summyvoc.' } }] } }],
    })) as { id: string };
    destinationId = page.id;
  }
  const integ = await prisma.integration.findUniqueOrThrow({ where: { userId_provider: { userId, provider: 'notion' } } });
  const config = { ...(integ.config as object), destinationId, destinationType: 'page', destinationTitle: APP_PAGE, autoExport: true };
  await prisma.integration.update({ where: { id: integ.id }, data: { config } });
  return { destinationTitle: APP_PAGE };
}

/* ------------------------------ export logic ------------------------------ */
async function getToken(userId: string) {
  const integ = await prisma.integration.findUnique({ where: { userId_provider: { userId, provider: 'notion' } } });
  if (!integ || integ.status !== 'CONNECTED') throw new PermanentError('Notion n’est pas connecté.', 'NOTION_NOT_CONNECTED');
  return { integ, token: decrypt(integ.accessTokenEnc) };
}

async function clearChildren(token: string, pageId: string) {
  for (;;) {
    const list = (await notion(token, 'GET', `/blocks/${pageId}/children?page_size=100`)) as { results: { id: string }[]; has_more: boolean };
    if (!list.results.length) break;
    for (const b of list.results) await notion(token, 'DELETE', `/blocks/${b.id}`);
    if (!list.has_more) break;
  }
}

async function appendChildren(token: string, pageId: string, blocks: Record<string, unknown>[]) {
  for (let i = 0; i < blocks.length; i += 90) await notion(token, 'PATCH', `/blocks/${pageId}/children`, { children: blocks.slice(i, i + 90) });
}

interface ExportPayload { content: 'transcript' | 'summary' | 'study' | 'quiz' | 'full' }

registerHandler('NOTION_EXPORT', async (job: ProcessingJob, ctx) => {
  const recordingId = job.recordingId;
  if (!recordingId) throw new PermanentError('Enregistrement manquant');
  const { content } = job.payload as unknown as ExportPayload;
  const { integ, token } = await getToken(job.userId);
  const cfg = (integ.config ?? {}) as { destinationId?: string; destinationType?: 'page' | 'database' };
  const built = await buildMarkdown(job.userId, recordingId, { content, timestamps: true, references: true, corrections: true });
  const hash = sha256(built.markdown);
  const existing = await prisma.externalExport.findUnique({ where: { recordingId_provider_contentKind: { recordingId, provider: 'notion', contentKind: content } } });
  if (existing?.contentHash === hash && existing.status === 'SYNCED') return { url: existing.url, unchanged: true };

  const blocks = markdownToNotionBlocks(built.markdown.replace(/^# .+\n/, '')); // page title carries the H1
  const title = `${built.title}${content === 'full' ? '' : ` — ${{ summary: 'Compte rendu', study: 'Fiche de révision', transcript: 'Transcription', quiz: 'Quiz' }[content]}`}`.slice(0, 190);
  await ctx.progress(30);

  let pageId = existing?.externalId;
  let url = existing?.url;
  if (pageId) {
    try {
      const page = await notion(token, 'GET', `/pages/${pageId}`);
      if (page.archived) throw new PermanentError('archived', 'NOTION_NOT_FOUND');
      await clearChildren(token, pageId); // update in place: no duplicate page
      await notion(token, 'PATCH', `/pages/${pageId}`, { properties: { title: { title: rt([{ text: title }]) } } }).catch(() => undefined);
      await appendChildren(token, pageId, blocks);
    } catch (e) {
      if ((e as { code?: string }).code !== 'NOTION_NOT_FOUND') throw e;
      pageId = undefined; // page was deleted in Notion: recreate it
    }
  }
  if (!pageId) {
    if (!cfg.destinationId) throw new PermanentError('Choisissez d’abord une page ou base de destination Notion.', 'NOTION_NO_DESTINATION');
    let parent: Record<string, string>;
    let titleProp = 'title';
    if (cfg.destinationType === 'database') {
      const db = (await notion(token, 'GET', `/databases/${cfg.destinationId}`)) as { properties: Record<string, { type: string }> };
      titleProp = Object.entries(db.properties).find(([, v]) => v.type === 'title')?.[0] ?? 'Name';
      parent = { database_id: cfg.destinationId };
    } else parent = { page_id: cfg.destinationId };
    const page = (await notion(token, 'POST', '/pages', { parent, properties: { [titleProp]: { title: rt([{ text: title }]) } }, children: blocks.slice(0, 90) })) as { id: string; url: string };
    pageId = page.id;
    url = page.url;
    await appendChildren(token, pageId, blocks.slice(90));
  }
  if (!url) url = ((await notion(token, 'GET', `/pages/${pageId}`)) as { url: string }).url;
  await prisma.externalExport.upsert({
    where: { recordingId_provider_contentKind: { recordingId, provider: 'notion', contentKind: content } },
    create: { userId: job.userId, recordingId, provider: 'notion', contentKind: content, externalId: pageId, url, contentHash: hash },
    update: { externalId: pageId, url, contentHash: hash, status: 'SYNCED', lastError: null, syncedAt: new Date() },
  });
  return { url };
});

// Auto-export: when a document finishes generating, push it if the user enabled it.
completionListeners.push(async (job) => {
  if (job.type !== 'GENERATE_DOCUMENT' || !job.recordingId) return;
  const integ = await prisma.integration.findUnique({ where: { userId_provider: { userId: job.userId, provider: 'notion' } } });
  const cfg = (integ?.config ?? {}) as { autoExport?: boolean; destinationId?: string };
  if (!integ || integ.status !== 'CONNECTED' || !cfg.autoExport || !cfg.destinationId) return;
  const type = (job.payload as { type?: string }).type;
  await enqueue({ userId: job.userId, type: 'NOTION_EXPORT', recordingId: job.recordingId, payload: { content: type === 'STUDY_SHEET' ? 'study' : 'summary' }, dedupKey: `auto:${type}` });
});

/* ------------------------------ import : Notion -> Summyvoc ------------------------------ */
type NBlock = { id: string; type: string; has_children?: boolean } & Record<string, unknown>;
const plainText = (rich: unknown) => (Array.isArray(rich) ? (rich as { plain_text?: string }[]).map((r) => r.plain_text ?? '').join('') : '');
const MAX_NOTION_BLOCKS = 6000;
const MAX_NOTION_DEPTH = 6;

/** Texte lisible d'un bloc Notion (les médias sans texte donnent une chaîne vide). */
export function blockToText(b: NBlock): string {
  const data = (b[b.type] ?? {}) as Record<string, unknown>;
  const text = plainText(data.rich_text);
  switch (b.type) {
    case 'bulleted_list_item':
    case 'numbered_list_item': return text ? `• ${text}` : '';
    case 'to_do': return text ? `${data.checked ? '[x]' : '[ ]'} ${text}` : '';
    case 'equation': return String(data.expression ?? '');
    case 'table_row': return Array.isArray(data.cells) ? (data.cells as unknown[]).map(plainText).join(' | ') : '';
    case 'child_page': return data.title ? `Sous-page : ${String(data.title)}` : '';
    case 'bookmark':
    case 'link_preview': return String(data.url ?? '');
    case 'paragraph': case 'heading_1': case 'heading_2': case 'heading_3': case 'quote': case 'callout': case 'toggle': case 'code': return text;
    default: return '';
  }
}

async function collectBlocks(token: string, blockId: string, depth: number, out: string[], budget: { left: number }): Promise<void> {
  let cursor: string | undefined;
  do {
    const data = (await notion(token, 'GET', `/blocks/${blockId}/children?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ''}`)) as { results: NBlock[]; has_more?: boolean; next_cursor?: string | null };
    for (const b of data.results) {
      if (--budget.left < 0) throw new PermanentError('Cette page Notion est trop volumineuse pour être importée.', 'TOO_LARGE');
      const line = blockToText(b).trim();
      if (line) out.push(line);
      if (b.has_children && depth < MAX_NOTION_DEPTH && b.type !== 'child_page' && b.type !== 'child_database') await collectBlocks(token, b.id, depth + 1, out, budget);
    }
    cursor = data.has_more && data.next_cursor ? data.next_cursor : undefined;
  } while (cursor);
}

registerHandler('NOTION_IMPORT', async (job: ProcessingJob, ctx) => {
  const recordingId = job.recordingId;
  if (!recordingId) throw new PermanentError('Enregistrement manquant');
  const { pageId } = job.payload as unknown as { pageId: string };
  const { token } = await getToken(job.userId);
  await prisma.recording.update({ where: { id: recordingId }, data: { status: 'PROCESSING' } });
  await ctx.progress(5, { step: 'Lecture de la page Notion' });
  const page = (await notion(token, 'GET', `/pages/${pageId}`)) as { url?: string };
  const lines: string[] = [];
  await collectBlocks(token, pageId, 0, lines, { left: MAX_NOTION_BLOCKS });
  await ctx.progress(60, { step: 'Préparation du texte' });
  const text = lines.join('\n\n');
  if (text.replace(/\s/g, '').length < 30) throw new PermanentError('Cette page Notion ne contient pas assez de texte (les images et fichiers ne sont pas importés).', 'NO_TEXT');
  if (text.length > MAX_DOCUMENT_CHARS) throw new PermanentError('Cette page Notion contient trop de texte pour être importée.', 'TOO_LARGE');
  const passages = toVirtualPages(chunkText(text));
  await saveDocumentPassages(recordingId, passages);
  const pages = passages.at(-1)?.page ?? 1;
  await prisma.recording.update({ where: { id: recordingId }, data: { status: 'COMPLETED', durationSec: 0, metadata: { kind: 'document', origin: 'notion', pages, passages: passages.length, ...(page.url ? { notionUrl: page.url } : {}) } } });
  return { segments: passages.length };
});

/* ------------------------------ routes ------------------------------ */
export const integrationsRouter = Router();
integrationsRouter.use(requireAuth);

integrationsRouter.get('/integrations', h(async (req, res) => {
  const list = await prisma.integration.findMany({ where: { userId: req.user!.id }, select: { provider: true, workspaceName: true, status: true, config: true } });
  res.json({
    integrations: list,
    available: {
      notion: { configured: notionConfigured(), redirectUri: notionRedirectUri(req) },
      // Honest status: there is no public API for personal NotebookLM accounts (see docs/notebooklm.md).
      notebooklm: { configured: false, mode: 'manual-export' },
    },
  });
}));

integrationsRouter.get('/integrations/notion/connect', h(async (req, res) => {
  if (!notionConfigured()) throw new HttpError(503, 'Notion n’est pas configuré sur ce serveur (NOTION_CLIENT_ID / NOTION_CLIENT_SECRET).', 'NOTION_NOT_CONFIGURED');
  const state = randomBytes(24).toString('base64url');
  res.cookie(STATE_COOKIE, state, { httpOnly: true, secure: isProd, sameSite: 'lax', maxAge: 10 * 60_000, path: '/' });
  const u = new URL('https://api.notion.com/v1/oauth/authorize');
  u.search = new URLSearchParams({ client_id: env.NOTION_CLIENT_ID!, response_type: 'code', owner: 'user', redirect_uri: notionRedirectUri(req), state }).toString();
  res.json({ url: u.toString() });
}));

integrationsRouter.get('/integrations/notion/callback', h(async (req, res) => {
  const back = (q: string) => res.redirect(`${originOf(req)}/integrations?${q}`);
  const { code, state, error } = req.query as Record<string, string | undefined>;
  const cookie = req.cookies?.[STATE_COOKIE] as string | undefined;
  res.clearCookie(STATE_COOKIE, { path: '/' });
  if (error) return back('notion=denied');
  if (!code || !state || !cookie || !safeEqual(state, cookie)) throw forbidden('État OAuth invalide');
  const basic = Buffer.from(`${env.NOTION_CLIENT_ID}:${env.NOTION_CLIENT_SECRET}`).toString('base64');
  const r = await fetch(`${API}/oauth/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/json', 'Notion-Version': NOTION_VERSION },
    body: JSON.stringify({ grant_type: 'authorization_code', code, redirect_uri: notionRedirectUri(req) }),
  });
  if (!r.ok) {
    logger.warn({ status: r.status }, 'notion token exchange failed');
    return back('notion=error');
  }
  const t = (await r.json()) as { access_token: string; workspace_id?: string; workspace_name?: string };
  await prisma.integration.upsert({
    where: { userId_provider: { userId: req.user!.id, provider: 'notion' } },
    create: { userId: req.user!.id, provider: 'notion', accessTokenEnc: encrypt(t.access_token), workspaceId: t.workspace_id, workspaceName: t.workspace_name },
    update: { accessTokenEnc: encrypt(t.access_token), workspaceId: t.workspace_id, workspaceName: t.workspace_name, status: 'CONNECTED' },
  });
  try {
    await autoConfigureDestination(req.user!.id, t.access_token);
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'notion auto-configuration skipped');
  }
  const configured = ((await prisma.integration.findUnique({ where: { userId_provider: { userId: req.user!.id, provider: 'notion' } } }))?.config as { destinationId?: string } | undefined)?.destinationId;
  back(configured ? 'notion=ready' : 'notion=connected');
}));

integrationsRouter.post('/integrations/notion/auto-setup', h(async (req, res) => {
  const { token } = await getToken(req.user!.id).catch(() => { throw conflict('Notion non connecté', 'NOTION_NOT_CONNECTED'); });
  const done = await autoConfigureDestination(req.user!.id, token);
  if (!done) throw conflict('Aucune page Notion partagée avec Summyvoc : partagez-en une (••• → Connexions → Summyvoc), puis réessayez.', 'NOTION_NO_SHARED_PAGE');
  res.json(done);
}));

integrationsRouter.delete('/integrations/notion', h(async (req, res) => {
  await prisma.integration.deleteMany({ where: { userId: req.user!.id, provider: 'notion' } });
  await prisma.externalExport.deleteMany({ where: { userId: req.user!.id, provider: 'notion' } });
  res.status(204).end();
}));

integrationsRouter.get('/integrations/notion/destinations', h(async (req, res) => {
  const { token } = await getToken(req.user!.id).catch(() => { throw conflict('Notion non connecté', 'NOTION_NOT_CONNECTED'); });
  const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '';
  const data = (await notion(token, 'POST', '/search', { query: q, page_size: 25 })) as { results: { id: string; object: string; url: string; title?: { plain_text: string }[]; properties?: Record<string, { type: string; title?: { plain_text: string }[] }> }[] };
  res.json({
    destinations: data.results.filter((r) => r.object === 'page' || r.object === 'database').map((r) => ({
      id: r.id, type: r.object === 'database' ? 'database' : 'page', url: r.url, title: pageTitle(r as SearchResult),
    })),
  });
}));

/** Pages que l'utilisateur a partagées avec Summyvoc dans Notion (les plus récemment modifiées d'abord). */
integrationsRouter.get('/integrations/notion/pages', h(async (req, res) => {
  const { token } = await getToken(req.user!.id).catch(() => { throw conflict('Notion non connecté', 'NOTION_NOT_CONNECTED'); });
  const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '';
  const data = (await notion(token, 'POST', '/search', { query: q, filter: { property: 'object', value: 'page' }, sort: { direction: 'descending', timestamp: 'last_edited_time' }, page_size: 30 })) as { results: (SearchResult & { last_edited_time?: string })[] };
  res.json({ pages: data.results.filter((r) => r.object === 'page').map((r) => ({ id: r.id, title: pageTitle(r), url: r.url, lastEdited: r.last_edited_time ?? null })) });
}));

/** Importe une page Notion (texte, sous-blocs compris) comme source d'étude : compte rendu, fiches, quiz, chat... */
integrationsRouter.post('/integrations/notion/import', h(async (req, res) => {
  const { pageId, title } = parse(z.object({ pageId: z.string().regex(/^[0-9a-fA-F-]{32,40}$/, 'Identifiant de page invalide'), title: z.string().trim().max(200).optional() }), req.body);
  await getToken(req.user!.id).catch(() => { throw conflict('Notion non connecté', 'NOTION_NOT_CONNECTED'); });
  await assertStorage(req.user!.id);
  const name = (title || 'Page Notion').slice(0, 200);
  const rec = await prisma.recording.create({
    data: { userId: req.user!.id, title: name, source: 'DOCUMENT', status: 'UPLOADED', searchText: normalizeForSearch(name), metadata: { origin: 'notion', kind: 'document' } },
  });
  const job = await enqueue({ userId: req.user!.id, type: 'NOTION_IMPORT', recordingId: rec.id, payload: { pageId } });
  res.status(202).json({ recording: rec, job });
}));

integrationsRouter.put('/integrations/notion/config', h(async (req, res) => {
  const cfg = parse(notionConfigSchema, req.body);
  const integ = await prisma.integration.findUnique({ where: { userId_provider: { userId: req.user!.id, provider: 'notion' } } });
  if (!integ) throw notFound('Notion non connecté');
  const next = { ...(integ.config as object), ...cfg };
  await prisma.integration.update({ where: { id: integ.id }, data: { config: next } });
  res.json({ config: next });
}));

integrationsRouter.post('/recordings/:id/notion/export', h(async (req, res) => {
  const rec = await ownedRecording(req.user!.id, String(req.params.id));
  const { content } = parse(z.object({ content: z.enum(['transcript', 'summary', 'study', 'quiz', 'full']).default('full') }), req.body);
  const integ = await prisma.integration.findUnique({ where: { userId_provider: { userId: req.user!.id, provider: 'notion' } } });
  if (!integ) throw badRequest('Connectez Notion dans Intégrations avant d’exporter.');
  res.status(202).json({ job: await enqueue({ userId: req.user!.id, type: 'NOTION_EXPORT', recordingId: rec.id, payload: { content }, dedupKey: `manual:${content}` }) });
}));
