import { beforeAll, describe, expect, it } from 'vitest';
import { chunkText, normalizePageText } from '../src/modules/transcription/document.js';
import { drainQueue, fetchLog, H, installNetworkStubs, login, makeUser, post, prisma, resetDb } from './helpers.js';

/** PDF minimal mais valide : une ligne de texte par entrée, une page par tableau. */
function makePdf(pages: string[][]): Buffer {
  const objs: string[] = [];
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  const fontId = 3 + pages.length * 2;
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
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

describe('texte de document : nettoyage et découpage', () => {
  it('recolle les mots coupés et les retours à la ligne parasites', () => {
    expect(normalizePageText('Le bud-\nget  est\nvalidé.\n\n\n\nFin')).toBe('Le budget est\nvalidé.\n\nFin');
  });

  it('découpe en passages sur les fins de phrase, sans rien perdre', () => {
    const phrase = 'Ceci est une phrase de test assez longue pour remplir un passage correctement.';
    const text = Array.from({ length: 30 }, () => phrase).join(' ');
    const chunks = chunkText(text, 300);
    expect(chunks.length).toBeGreaterThan(5);
    expect(chunks.every((c) => c.length <= 450)).toBe(true);
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toBe(text);
    expect(chunkText('')).toEqual([]);
  });

  it('coupe aux espaces une « phrase » interminable', () => {
    const chunks = chunkText('mot '.repeat(600), 300);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.every((c) => c.length <= 450)).toBe(true);
  });
});

describe('import de PDF', () => {
  let agent: Awaited<ReturnType<typeof login>>;
  beforeAll(async () => {
    installNetworkStubs();
    await resetDb();
    await makeUser('pdf@test.io');
    agent = await login('pdf@test.io');
  });

  const importPdf = (buf: Buffer, name = 'cours.pdf') => agent.post('/api/recordings/import').set(H).attach('file', buf, name);

  it('extrait le texte par page, sans appeler l’IA, puis le supprime du serveur', async () => {
    const before = fetchLog.length;
    const res = await importPdf(makePdf([['Le budget du projet Alpha est valide.', 'La beta sort en mars.'], ['Il faut embaucher un designer.']]));
    expect(res.status).toBe(202);
    expect(res.body.recording.source).toBe('DOCUMENT');
    await drainQueue();
    const id = res.body.recording.id as string;
    const rec = (await agent.get(`/api/recordings/${id}`)).body.recording;
    expect(rec.status).toBe('COMPLETED');
    expect(rec.metadata.pages).toBe(2);
    const segs = (await agent.get(`/api/recordings/${id}/transcript`)).body.segments as { startSec: number; text: string }[];
    expect(segs.length).toBeGreaterThanOrEqual(2);
    expect(segs[0]!.text).toContain('budget du projet Alpha');
    expect(segs.at(-1)!.text).toContain('designer');
    expect(segs[0]!.startSec).toBe(1); // le repère d'un passage est sa page
    expect(segs.at(-1)!.startSec).toBe(2);
    expect(fetchLog.slice(before).some((f) => f.url.includes('groq.com'))).toBe(false); // aucun appel IA à l'import
  });

  it('compte rendu : la source est présentée à l’IA avec des repères de page', async () => {
    const res = await importPdf(makePdf([['Alpha est le nom du projet.'], ['Le lancement est prevu en mars.']]), 'projet.pdf');
    await drainQueue();
    const id = res.body.recording.id as string;
    const gen = await post(agent, `/api/recordings/${id}/documents/generate`, { type: 'SUMMARY' });
    expect(gen.status).toBe(202);
    await drainQueue();
    const chat = fetchLog.filter((f) => f.url.includes('chat/completions')).pop()!.body as { messages: { content: string }[] };
    const all = chat.messages.map((m) => m.content).join('\n');
    expect(all).toContain('[p. 1]');
    expect(all).toContain('[p. 2]');
    expect(all).not.toMatch(/\[\d\d:\d\d:\d\d\]/);
    expect(all).toContain('numéro de page [p. N] pour un document');
  });

  it('PDF sans texte (scanné) : échec clair, pas de segments', async () => {
    const res = await importPdf(makePdf([[], []]), 'scan.pdf');
    await drainQueue();
    const id = res.body.recording.id as string;
    const rec = (await agent.get(`/api/recordings/${id}`)).body.recording;
    expect(rec.status).toBe('FAILED');
    expect(rec.metadata.error).toContain('OCR');
    expect(await prisma.transcriptSegment.count({ where: { recordingId: id } })).toBe(0);
  });

  it('PDF corrompu : échec clair', async () => {
    const res = await importPdf(Buffer.from('%PDF-1.4 pas vraiment un pdf'), 'casse.pdf');
    await drainQueue();
    const rec = (await agent.get(`/api/recordings/${res.body.recording.id}`)).body.recording;
    expect(rec.status).toBe('FAILED');
    expect(rec.metadata.error).toMatch(/illisible|corrompu/);
  });

  it('envoi par morceaux accepté pour un PDF', async () => {
    const pdf = makePdf([['Texte envoye par morceaux pour verifier le parcours complet.']]);
    const init = await post(agent, '/api/recordings/uploads', { name: 'gros.pdf', size: pdf.length });
    expect(init.status).toBe(201);
    const id = init.body.id as string;
    const half = Math.floor(pdf.length / 2);
    await agent.put(`/api/recordings/uploads/${id}?offset=0`).set(H).set('Content-Type', 'application/octet-stream').send(pdf.subarray(0, half));
    await agent.put(`/api/recordings/uploads/${id}?offset=${half}`).set(H).set('Content-Type', 'application/octet-stream').send(pdf.subarray(half));
    const done = await post(agent, `/api/recordings/uploads/${id}/complete`);
    expect(done.status).toBe(202);
    await drainQueue();
    const rec = await prisma.recording.findUniqueOrThrow({ where: { id } });
    expect(rec.source).toBe('DOCUMENT');
    expect(rec.status).toBe('COMPLETED');
  });
});

describe('Notion : URI de retour déduite de l’adresse du site', () => {
  it('suit l’adresse visitée (dev ou prod) sans configuration', async () => {
    await resetDb();
    await makeUser('n@test.io');
    const a = await login('n@test.io');
    const dev = (await a.get('/api/integrations').set(H)).body.available.notion.redirectUri as string;
    expect(dev).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/integrations\/notion\/callback$/);
    const prod = (await a.get('/api/integrations').set(H).set('Host', 'summyvoc.onrender.com').set('X-Forwarded-Proto', 'https')).body.available.notion.redirectUri as string;
    expect(prod).toBe('https://summyvoc.onrender.com/api/integrations/notion/callback');
    const url = (await a.get('/api/integrations/notion/connect').set(H).set('Host', 'summyvoc.onrender.com').set('X-Forwarded-Proto', 'https')).body.url as string;
    expect(new URL(url).searchParams.get('redirect_uri')).toBe(prod);
  });
});
