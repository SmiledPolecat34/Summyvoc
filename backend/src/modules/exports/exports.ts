import { Router } from 'express';
import { marked, type Token, type Tokens } from 'marked';
import PDFDocument from 'pdfkit';
import {
  AlignmentType, Document as DocxDocument, Footer, HeadingLevel, Packer, PageNumber, Paragraph, Table, TableCell,
  TableRow, TextRun, WidthType,
} from 'docx';
import { exportQuerySchema, formatTimestamp, type QuizQuestion } from '@summyvoc/shared';
import { h, notFound, parse, prisma } from '../../shared/core.js';
import { requireAuth } from '../auth/auth.js';
import { ownedRecording } from '../recordings/recordings.js';

export const exportsRouter = Router();
exportsRouter.use(requireAuth);

/* --------------------------- canonical content --------------------------- */
interface Seg { startSec: number; endSec: number; text: string }
export interface ExportOpts { content: 'transcript' | 'summary' | 'study' | 'quiz' | 'full'; timestamps: boolean; references: boolean; corrections: boolean }

export function quizToMarkdown(title: string, questions: QuizQuestion[], corrections: boolean): string {
  const out = [`## ${title}`, ''];
  questions.forEach((q, i) => {
    out.push(`**${i + 1}. ${q.question}**`, '');
    if (q.options) q.options.forEach((o, k) => out.push(`- ${String.fromCharCode(65 + k)}. ${o}`));
    if (q.type === 'true_false') out.push('- Vrai', '- Faux');
    if (q.options || q.type === 'true_false') out.push('');
    if (corrections) {
      const ans = Array.isArray(q.answer) ? q.answer.map((n) => String.fromCharCode(65 + n)).join(', ') : typeof q.answer === 'boolean' ? (q.answer ? 'Vrai' : 'Faux') : q.answer;
      out.push(`*Réponse : ${ans}*${q.explanation ? ` — ${q.explanation}` : ''}`, '');
    }
  });
  return out.join('\n');
}

export function transcriptToMarkdown(segments: Seg[], timestamps: boolean): string {
  return ['## Transcription', '', ...segments.map((s) => (timestamps ? `**[${formatTimestamp(s.startSec)}]** ${s.text}` : s.text)).flatMap((l) => [l, ''])].join('\n');
}

export function toSrt(segments: Seg[]): string {
  let prevEnd = 0;
  return segments
    .map((s, i) => {
      const start = Math.max(s.startSec, prevEnd);
      const end = Math.max(s.endSec, start + 0.4);
      prevEnd = end;
      return `${i + 1}\n${formatTimestamp(start, true)} --> ${formatTimestamp(end, true)}\n${s.text.replace(/\r?\n/g, ' ')}\n`;
    })
    .join('\n');
}

export async function buildMarkdown(userId: string, recordingId: string, o: ExportOpts, quizId?: string) {
  const rec = await ownedRecording(userId, recordingId);
  const parts: string[] = [];
  const want = (k: ExportOpts['content']) => o.content === 'full' || o.content === k;
  const docs = await prisma.document.findMany({ where: { recordingId, userId } });
  const summary = docs.find((d) => d.type === 'SUMMARY');
  const study = docs.find((d) => d.type === 'STUDY_SHEET');
  if (want('summary') && summary) parts.push(summary.contentMd);
  if (want('study') && study) parts.push(study.contentMd);
  if (want('quiz')) {
    const quiz = quizId
      ? await prisma.quiz.findFirst({ where: { id: quizId, userId } })
      : await prisma.quiz.findFirst({ where: { userId, recordingIds: { has: recordingId } }, orderBy: { createdAt: 'desc' } });
    if (quizId && !quiz) throw notFound('Quiz introuvable');
    if (quiz) parts.push(quizToMarkdown(quiz.title, quiz.questions as unknown as QuizQuestion[], o.corrections));
  }
  if (want('transcript')) {
    const segments = await prisma.transcriptSegment.findMany({ where: { recordingId }, orderBy: { position: 'asc' }, select: { startSec: true, endSec: true, text: true } });
    parts.push(transcriptToMarkdown(segments, o.timestamps));
  }
  if (parts.length === 0) throw notFound('Aucun contenu disponible pour cet export');
  let body = parts.join('\n\n');
  if (!o.references) body = body.replace(/\s?\[\d{2}:\d{2}:\d{2}\]/g, '');
  const header = `# ${rec.title}\n\n*${rec.createdAt.toLocaleDateString('fr-FR')}${rec.language ? ` · ${rec.language}` : ''} · exporté depuis Summyvoc*\n`;
  // Avoid two H1 when the generated doc already starts with its own title.
  return { title: rec.title, date: rec.createdAt, markdown: `${header}\n${body.replace(/^# /gm, '## ')}` };
}

/* --------------------------- markdown -> blocks --------------------------- */
interface Run { text: string; bold?: boolean; italics?: boolean; code?: boolean }
type Block =
  | { t: 'h'; level: number; runs: Run[] }
  | { t: 'p'; runs: Run[] }
  | { t: 'li'; ordered: boolean; n: number; depth: number; runs: Run[] }
  | { t: 'table'; head: Run[][]; rows: Run[][][] }
  | { t: 'code'; text: string }
  | { t: 'hr' };

function inline(tokens: Token[] | undefined, st: Partial<Run> = {}): Run[] {
  const out: Run[] = [];
  for (const tk of tokens ?? []) {
    if (tk.type === 'strong') out.push(...inline((tk as Tokens.Strong).tokens, { ...st, bold: true }));
    else if (tk.type === 'em') out.push(...inline((tk as Tokens.Em).tokens, { ...st, italics: true }));
    else if (tk.type === 'codespan') out.push({ ...st, text: (tk as Tokens.Codespan).text, code: true });
    else if (tk.type === 'link') out.push(...inline((tk as Tokens.Link).tokens, st));
    else if (tk.type === 'br') out.push({ ...st, text: '\n' });
    else if ('tokens' in tk && Array.isArray(tk.tokens)) out.push(...inline(tk.tokens, st));
    else if ('text' in tk && typeof tk.text === 'string') out.push({ ...st, text: tk.type === 'escape' || tk.type === 'text' ? unescape(tk.text) : tk.text });
  }
  return out;
}
const unescape = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

export function toBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  const walk = (tokens: Token[], depth = 0) => {
    for (const tk of tokens) {
      switch (tk.type) {
        case 'heading': blocks.push({ t: 'h', level: (tk as Tokens.Heading).depth, runs: inline((tk as Tokens.Heading).tokens) }); break;
        case 'paragraph': blocks.push({ t: 'p', runs: inline((tk as Tokens.Paragraph).tokens) }); break;
        case 'text': blocks.push({ t: 'p', runs: inline((tk as Tokens.Text).tokens ?? [{ type: 'text', raw: tk.raw, text: (tk as Tokens.Text).text } as Token]) }); break;
        case 'list': {
          const l = tk as Tokens.List;
          l.items.forEach((it, i) => {
            const own = it.tokens.filter((x) => x.type !== 'list');
            blocks.push({ t: 'li', ordered: l.ordered, n: i + 1, depth, runs: own.flatMap((x) => inline('tokens' in x ? (x.tokens as Token[]) : [x])) });
            walk(it.tokens.filter((x) => x.type === 'list'), depth + 1);
          });
          break;
        }
        case 'table': {
          const t = tk as Tokens.Table;
          blocks.push({ t: 'table', head: t.header.map((c) => inline(c.tokens)), rows: t.rows.map((r) => r.map((c) => inline(c.tokens))) });
          break;
        }
        case 'code': blocks.push({ t: 'code', text: (tk as Tokens.Code).text }); break;
        case 'hr': blocks.push({ t: 'hr' }); break;
        case 'blockquote': walk((tk as Tokens.Blockquote).tokens, depth); break;
        default: break;
      }
    }
  };
  walk(marked.lexer(md));
  return blocks;
}

const plain = (runs: Run[]) => runs.map((r) => r.text).join('');

export function toPlainText(md: string): string {
  return toBlocks(md)
    .map((b) => {
      switch (b.t) {
        case 'h': return `\n${plain(b.runs).toUpperCase()}\n`;
        case 'p': return plain(b.runs);
        case 'li': return `${'  '.repeat(b.depth)}${b.ordered ? `${b.n}.` : '-'} ${plain(b.runs)}`;
        case 'table': return [b.head, ...b.rows].map((r) => r.map(plain).join(' | ')).join('\n');
        case 'code': return b.text;
        case 'hr': return '----';
      }
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';
}

/* --------------------------- PDF --------------------------- */
// Built-in PDF fonts only cover WinAnsi: map the rest to safe equivalents.
const winAnsi = (s: string) =>
  [...s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[→⇒]/g, '->')]
    .filter((c) => { const n = c.codePointAt(0)!; return n === 9 || n === 10 || (n >= 32 && n <= 126) || (n >= 160 && n <= 255) || '€œŒ–—…•'.includes(c); })
    .join('');

export function toPdf(title: string, date: Date, md: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 64, bottom: 64, left: 60, right: 60 }, bufferPages: true, info: { Title: title, Producer: 'Summyvoc' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const INK = '#1c1917';
    const MUTED = '#78716c';
    const ACCENT = '#0f766e';
    const width = doc.page.width - 120;

    const write = (runs: Run[], opts: { size?: number; indent?: number; gap?: number; color?: string; bold?: boolean } = {}) => {
      const size = opts.size ?? 10.5;
      runs.forEach((r, i) => {
        const font = r.code ? 'Courier' : (r.bold || opts.bold) && r.italics ? 'Helvetica-BoldOblique' : r.bold || opts.bold ? 'Helvetica-Bold' : r.italics ? 'Helvetica-Oblique' : 'Helvetica';
        doc.font(font).fontSize(size).fillColor(opts.color ?? INK).text(winAnsi(r.text), { continued: i < runs.length - 1, lineGap: 3, width: width - (opts.indent ?? 0), indent: i === 0 ? 0 : 0 });
      });
      if (runs.length === 0) doc.text('');
      doc.moveDown(opts.gap ?? 0.5);
    };

    doc.font('Helvetica-Bold').fontSize(22).fillColor(INK).text(winAnsi(title), { width });
    doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text(`${date.toLocaleDateString('fr-FR', { dateStyle: 'long' })}  ·  Summyvoc`);
    doc.moveDown(0.5);
    doc.moveTo(60, doc.y).lineTo(60 + width, doc.y).lineWidth(0.8).strokeColor(ACCENT).stroke();
    doc.moveDown(1);

    for (const b of toBlocks(md)) {
      if (doc.y > doc.page.height - 110) doc.addPage();
      switch (b.t) {
        case 'h': {
          if (b.level <= 1) break; // the document title is already in the header
          const size = b.level === 2 ? 15 : 12.5;
          doc.moveDown(0.4);
          write(b.runs, { size, bold: true, color: b.level === 2 ? ACCENT : INK, gap: 0.4 });
          break;
        }
        case 'p': write(b.runs); break;
        case 'li': {
          const marker = b.ordered ? `${b.n}.` : '•';
          const x = 60 + 14 + b.depth * 16;
          const y = doc.y;
          doc.font('Helvetica').fontSize(10.5).fillColor(MUTED).text(marker, x - 14, y, { width: 14, lineBreak: false });
          doc.x = x;
          doc.y = y;
          write(b.runs, { indent: 14 + b.depth * 16, gap: 0.25 });
          doc.x = 60;
          break;
        }
        case 'table': {
          const cols = Math.max(1, b.head.length);
          const cw = width / cols;
          const drawRow = (cells: Run[][], head: boolean) => {
            const texts = cells.map((c) => winAnsi(plain(c)));
            const hgt = Math.max(...texts.map((t) => doc.font(head ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).heightOfString(t, { width: cw - 8 }))) + 8;
            if (doc.y + hgt > doc.page.height - 70) doc.addPage();
            const y = doc.y;
            texts.forEach((t, i) => {
              if (head) doc.rect(60 + i * cw, y, cw, hgt).fill('#f1f5f4');
              doc.rect(60 + i * cw, y, cw, hgt).lineWidth(0.4).strokeColor('#d6d3d1').stroke();
              doc.fillColor(INK).font(head ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).text(t, 64 + i * cw, y + 4, { width: cw - 8 });
            });
            doc.x = 60;
            doc.y = y + hgt;
          };
          drawRow(b.head, true);
          b.rows.forEach((r) => drawRow(r, false));
          doc.moveDown(0.8);
          break;
        }
        case 'code': doc.font('Courier').fontSize(9).fillColor(INK).text(winAnsi(b.text), { width }); doc.moveDown(0.5); break;
        case 'hr': doc.moveTo(60, doc.y).lineTo(60 + width, doc.y).lineWidth(0.4).strokeColor('#d6d3d1').stroke(); doc.moveDown(0.6); break;
      }
    }

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const old = doc.page.margins.bottom;
      doc.page.margins.bottom = 0; // allow drawing inside the bottom margin without spawning pages
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(`Summyvoc  ·  ${winAnsi(title).slice(0, 60)}`, 60, doc.page.height - 40, { width: width - 60, lineBreak: false });
      doc.text(`${i + 1} / ${range.count}`, 60 + width - 60, doc.page.height - 40, { width: 60, align: 'right', lineBreak: false });
      doc.page.margins.bottom = old;
    }
    doc.end();
  });
}

/* --------------------------- DOCX --------------------------- */
const toRuns = (runs: Run[], extra: { bold?: boolean } = {}) =>
  runs.map((r) => new TextRun({ text: r.text, bold: r.bold || extra.bold, italics: r.italics, font: r.code ? 'Consolas' : undefined }));

export async function toDocx(title: string, date: Date, md: string): Promise<Buffer> {
  const children: (Paragraph | Table)[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: title })] }),
    new Paragraph({ spacing: { after: 240 }, children: [new TextRun({ text: `${date.toLocaleDateString('fr-FR', { dateStyle: 'long' })} · Summyvoc`, color: '78716C', size: 18 })] }),
  ];
  const H = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_1, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_3, HeadingLevel.HEADING_3];
  for (const b of toBlocks(md)) {
    switch (b.t) {
      case 'h': if (b.level > 1) children.push(new Paragraph({ heading: H[b.level] ?? HeadingLevel.HEADING_3, spacing: { before: 240, after: 120 }, children: toRuns(b.runs) })); break;
      case 'p': children.push(new Paragraph({ spacing: { after: 120 }, children: toRuns(b.runs) })); break;
      case 'li': children.push(new Paragraph({ spacing: { after: 60 }, ...(b.ordered ? { numbering: { reference: 'ol', level: Math.min(b.depth, 4) } } : { bullet: { level: Math.min(b.depth, 4) } }), children: toRuns(b.runs) })); break;
      case 'code': children.push(new Paragraph({ children: [new TextRun({ text: b.text, font: 'Consolas', size: 18 })] })); break;
      case 'hr': children.push(new Paragraph({ border: { bottom: { style: 'single', size: 4, color: 'D6D3D1', space: 1 } } })); break;
      case 'table': {
        const mk = (cells: Run[][], head: boolean) => new TableRow({ tableHeader: head, children: cells.map((c) => new TableCell({ children: [new Paragraph({ children: toRuns(c, { bold: head }) })] })) });
        children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [mk(b.head, true), ...b.rows.map((r) => mk(r, false))] }), new Paragraph({}));
        break;
      }
    }
  }
  const doc = new DocxDocument({
    creator: 'Summyvoc', title,
    numbering: { config: [{ reference: 'ol', levels: Array.from({ length: 5 }, (_, i) => ({ level: i, format: 'decimal' as const, text: `%${i + 1}.`, alignment: AlignmentType.START })) }] },
    sections: [{
      children,
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: 'Summyvoc · page ', size: 16, color: '78716C' }), new TextRun({ children: [PageNumber.CURRENT], size: 16, color: '78716C' })] })] }) },
    }],
  });
  return Packer.toBuffer(doc);
}

/* --------------------------- route --------------------------- */
const safeName = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60) || 'export';
const MIME = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', md: 'text/markdown; charset=utf-8', txt: 'text/plain; charset=utf-8', srt: 'application/x-subrip; charset=utf-8' } as const;

exportsRouter.get(
  '/recordings/:id/export',
  h(async (req, res) => {
    const q = parse(exportQuerySchema, req.query);
    const id = String(req.params.id);
    const userId = req.user!.id;
    let body: Buffer | string;
    if (q.format === 'srt') {
      await ownedRecording(userId, id);
      const segments = await prisma.transcriptSegment.findMany({ where: { recordingId: id }, orderBy: { position: 'asc' }, select: { startSec: true, endSec: true, text: true } });
      if (!segments.length) throw notFound('Aucune transcription');
      body = toSrt(segments);
    } else {
      const built = await buildMarkdown(userId, id, q, q.quizId);
      if (q.format === 'md') body = built.markdown;
      else if (q.format === 'txt') body = toPlainText(built.markdown);
      else if (q.format === 'pdf') body = await toPdf(built.title, built.date, built.markdown);
      else body = await toDocx(built.title, built.date, built.markdown);
    }
    const rec = await ownedRecording(userId, id);
    res.set({ 'Content-Type': MIME[q.format], 'Content-Disposition': `attachment; filename="${safeName(rec.title)}.${q.format}"`, 'Cache-Control': 'no-store' });
    res.send(body);
  }),
);
