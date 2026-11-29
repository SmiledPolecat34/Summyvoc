import { beforeAll, describe, expect, it } from 'vitest';
import { addResponder, drainQueue, fetchLog, installNetworkStubs, json, login, makeUser, post, prisma, resetDb } from './helpers.js';
import { encrypt } from '../src/shared/core.js';
import { blockToText } from '../src/modules/integrations/notion.js';

const rt = (s: string) => [{ plain_text: s }];
const P1 = '11111111-1111-1111-1111-111111111111';
const P_EMPTY = '22222222-2222-2222-2222-222222222222';

const TREE: Record<string, { results: unknown[] }> = {
  [P1]: {
    results: [
      { id: 'h1', type: 'heading_1', heading_1: { rich_text: rt('Plan du projet') } },
      { id: 'p1', type: 'paragraph', paragraph: { rich_text: rt('Le budget du projet Alpha est validé à 40 000 euros.') } },
      { id: 'b1', type: 'bulleted_list_item', bulleted_list_item: { rich_text: rt('Embaucher un designer') } },
      { id: 'tg1', type: 'toggle', has_children: true, toggle: { rich_text: rt('Détails') } },
      { id: 'img', type: 'image', image: {} },
      { id: 'cp', type: 'child_page', has_children: true, child_page: { title: 'Annexes' } },
    ],
  },
  tg1: { results: [{ id: 'p2', type: 'paragraph', paragraph: { rich_text: rt('La bêta sort en mars pour les testeurs.') } }] },
  [P_EMPTY]: { results: [{ id: 'e1', type: 'image', image: {} }] },
};

let alice: Awaited<ReturnType<typeof login>>;
let bob: Awaited<ReturnType<typeof login>>;

beforeAll(async () => {
  installNetworkStubs();
  addResponder((url, init) => {
    if (!url.startsWith('https://api.notion.com/v1')) return undefined;
    const path = url.replace('https://api.notion.com/v1', '');
    if (path === '/search' && init.method === 'POST') {
      return json({ results: [
        { id: P1, object: 'page', url: 'https://notion.so/p1', last_edited_time: '2026-11-20T10:00:00.000Z', properties: { Name: { type: 'title', title: [{ plain_text: 'Plan du projet' }] } } },
        { id: 'db1', object: 'database', url: 'https://notion.so/db1', title: [{ plain_text: 'Une base' }] },
      ] });
    }
    const page = path.match(/^\/pages\/([^/?]+)$/);
    if (page) return json({ id: page[1], url: `https://notion.so/${page[1]}` });
    const kids = path.match(/^\/blocks\/([^/?]+)\/children/);
    if (kids) return json({ ...(TREE[kids[1]!] ?? { results: [] }), has_more: false, next_cursor: null });
    return json({ code: 'object_not_found' }, 404);
  });
  await resetDb();
  const a = await makeUser('alice@test.io');
  await makeUser('bob@test.io');
  await prisma.integration.create({ data: { userId: a.id, provider: 'notion', accessTokenEnc: encrypt('secret_notion_token'), workspaceName: 'Espace' } });
  alice = await login('alice@test.io');
  bob = await login('bob@test.io');
});

describe('blockToText', () => {
  it('extrait le texte des blocs courants et ignore les médias', () => {
    expect(blockToText({ id: '1', type: 'to_do', to_do: { rich_text: rt('Appeler'), checked: true } })).toBe('[x] Appeler');
    expect(blockToText({ id: '2', type: 'table_row', table_row: { cells: [rt('A'), rt('B')] } })).toBe('A | B');
    expect(blockToText({ id: '3', type: 'image', image: {} })).toBe('');
    expect(blockToText({ id: '4', type: 'numbered_list_item', numbered_list_item: { rich_text: rt('Étape') } })).toBe('• Étape');
  });
});

describe('import d’une page Notion', () => {
  it('liste uniquement les pages partagées, avec leur titre', async () => {
    const r = await alice.get('/api/integrations/notion/pages?q=plan');
    expect(r.status).toBe(200);
    expect(r.body.pages).toEqual([{ id: P1, title: 'Plan du projet', url: 'https://notion.so/p1', lastEdited: '2026-11-20T10:00:00.000Z' }]); // la base est exclue
  });

  it('importe le texte (sous-blocs compris) comme source d’étude, sans appeler l’IA', async () => {
    const before = fetchLog.length;
    const res = await post(alice, '/api/integrations/notion/import', { pageId: P1, title: 'Plan du projet' });
    expect(res.status).toBe(202);
    expect(res.body.recording.source).toBe('DOCUMENT');
    await drainQueue(60_000);
    const id = res.body.recording.id as string;
    const rec = (await alice.get(`/api/recordings/${id}`)).body.recording;
    expect(rec.status).toBe('COMPLETED');
    expect(rec.title).toBe('Plan du projet');
    expect(rec.metadata.origin).toBe('notion');
    const segs = (await alice.get(`/api/recordings/${id}/transcript`)).body.segments as { text: string; startSec: number }[];
    const all = segs.map((s) => s.text).join(' ');
    expect(all).toContain('Plan du projet');
    expect(all).toContain('budget du projet Alpha');
    expect(all).toContain('Embaucher un designer');
    expect(all).toContain('bêta sort en mars'); // contenu d'un bloc imbriqué
    expect(all).toContain('Sous-page : Annexes'); // sous-page signalée, mais son contenu n'est pas aspiré
    expect(segs[0]!.startSec).toBe(1);
    expect(fetchLog.slice(before).some((f) => f.url.includes('groq.com'))).toBe(false);
    expect(fetchLog.slice(before).some((f) => f.url.includes('api.notion.com') && (f.headers.authorization ?? f.headers.Authorization) === 'Bearer secret_notion_token')).toBe(true);
  });

  it('page sans texte : échec clair', async () => {
    const res = await post(alice, '/api/integrations/notion/import', { pageId: P_EMPTY, title: 'Page vide' });
    await drainQueue(60_000);
    const rec = (await alice.get(`/api/recordings/${res.body.recording.id}`)).body.recording;
    expect(rec.status).toBe('FAILED');
    expect(rec.metadata.error).toContain('pas assez de texte');
  });

  it('refuse sans Notion connecté, un identifiant invalide, et reste privé', async () => {
    expect((await post(bob, '/api/integrations/notion/import', { pageId: P1, title: 'x' })).status).toBe(409);
    expect((await bob.get('/api/integrations/notion/pages')).status).toBe(409);
    expect((await post(alice, '/api/integrations/notion/import', { pageId: '../../etc', title: 'x' })).status).toBe(400);
  });
});
