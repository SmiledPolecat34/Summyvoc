import { beforeAll, describe, expect, it } from 'vitest';
import { normalizeForSearch } from '@summyvoc/shared';
import { decrypt, encrypt } from '../src/shared/core.js';
import { toPlainText, toSrt, quizToMarkdown } from '../src/modules/exports/exports.js';
import { markdownToNotionBlocks } from '../src/modules/integrations/notion.js';
import { toIsoLanguage } from '../src/modules/transcription/groq.js';
import { gradeQuestion, normalizeQuestion } from '../src/modules/quizzes/quizzes.js';
import { splitSections } from '../src/modules/documents/documents.js';
import { makeSnippet, queryWords } from '../src/modules/search/search.js';
import { chunkLines } from '../src/modules/documents/context.js';

beforeAll(() => undefined);

describe('normalisation / recherche', () => {
  it('conserve la longueur et retire accents + casse', () => {
    const s = 'Éléphant à l’ÉCOLE — naïve ŒUF 😀';
    const n = normalizeForSearch(s);
    expect(n.length).toBe(s.length);
    expect(n.startsWith('elephant a l')).toBe(true);
    expect(n).toContain('naive');
  });
  it('construit un extrait avec surlignage insensible aux accents', () => {
    const text = 'Le budget a été validé hier soir par la direction.';
    const parts = makeSnippet(text, normalizeForSearch(text), queryWords('VALIDE budget'));
    expect(parts.filter((p) => p.match).map((p) => p.text)).toEqual(['budget', 'validé']);
    expect(parts.map((p) => p.text).join('')).toBe(text);
  });
});

describe('chiffrement des jetons', () => {
  it('AES-256-GCM : aller-retour, aléatoire, détection de falsification', () => {
    const c1 = encrypt('secret_token');
    expect(c1).not.toContain('secret_token');
    expect(encrypt('secret_token')).not.toBe(c1);
    expect(decrypt(c1)).toBe('secret_token');
    const tampered = Buffer.from(c1, 'base64');
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    expect(() => decrypt(tampered.toString('base64'))).toThrow();
  });
});

describe('quiz', () => {
  const q = (o: object) => normalizeQuestion({ explanation: '', ...o } as never, 0)!;
  it('valide et corrige chaque type', () => {
    const single = q({ type: 'mcq_single', question: 'Q ?', options: ['a', 'b'], answer: [1] });
    expect(gradeQuestion(single, [1])).toBe(true);
    expect(gradeQuestion(single, [0])).toBe(false);
    const multi = q({ type: 'mcq_multi', question: 'Q ?', options: ['a', 'b', 'c'], answer: [0, 2] });
    expect(gradeQuestion(multi, [2, 0])).toBe(true);
    expect(gradeQuestion(multi, [0])).toBe(false);
    const tf = q({ type: 'true_false', question: 'Q ?', answer: 'Vrai' });
    expect(gradeQuestion(tf, true)).toBe(true);
    const cloze = q({ type: 'cloze', question: 'Un ____', answer: 'été|ete' });
    expect(gradeQuestion(cloze, 'ETE')).toBe(true);
    const open = q({ type: 'open', question: 'Q ?', answer: 'x' });
    expect(gradeQuestion(open, 'n’importe', false)).toBe(false);
    expect(gradeQuestion(open, 'n’importe', true)).toBe(true);
  });
  it('rejette les questions incohérentes générées par l’IA', () => {
    expect(normalizeQuestion({ type: 'mcq_single', question: 'Q ?', options: ['a'], answer: [0], explanation: '' }, 0)).toBeNull();
    expect(normalizeQuestion({ type: 'mcq_single', question: 'Q ?', options: ['a', 'b'], answer: [5], explanation: '' }, 0)).toBeNull();
    expect(normalizeQuestion({ type: 'cloze', question: 'Q ____', answer: '', explanation: '' }, 0)).toBeNull();
  });
});

describe('exports', () => {
  it('SRT conforme : numérotation, séparateur virgule, pas de chevauchement', () => {
    const srt = toSrt([{ startSec: 0, endSec: 2.5, text: 'A' }, { startSec: 2, endSec: 3.2, text: 'B\nsuite' }, { startSec: 3661.5, endSec: 3661.5, text: 'C' }]);
    expect(srt).toBe('1\n00:00:00,000 --> 00:00:02,500\nA\n\n2\n00:00:02,500 --> 00:00:03,200\nB suite\n\n3\n01:01:01,500 --> 01:01:01,900\nC\n');
  });
  it('texte brut sans balisage Markdown', () => {
    const t = toPlainText('# Titre\n\n**Gras** et *italique*\n\n- un\n- deux\n\n| a | b |\n|---|---|\n| 1 | 2 |\n');
    expect(t).toContain('TITRE');
    expect(t).toContain('Gras et italique');
    expect(t).toContain('- un');
    expect(t).toContain('a | b');
    expect(t).not.toMatch(/\*\*|\|---/);
  });
  it('quiz avec / sans correction', () => {
    const qs = [{ id: 'q1', type: 'true_false' as const, question: 'Ok ?', answer: true, explanation: 'Parce que' }];
    expect(quizToMarkdown('Q', qs, true)).toContain('Réponse : Vrai');
    expect(quizToMarkdown('Q', qs, false)).not.toContain('Réponse');
  });
});

describe('Notion : limites de l’API', () => {
  it('découpe les textes > 2000 caractères et convertit les types de blocs', () => {
    const long = 'x'.repeat(4500);
    const blocks = markdownToNotionBlocks(`## Titre\n\n${long}\n\n- a\n1. b\n\n| h1 | h2 |\n|---|---|\n| c | d |\n`);
    const para = blocks.find((b) => b.type === 'paragraph') as { paragraph: { rich_text: { text: { content: string } }[] } };
    expect(para.paragraph.rich_text.length).toBeGreaterThan(1);
    expect(para.paragraph.rich_text.every((r) => r.text.content.length <= 2000)).toBe(true);
    expect(blocks.map((b) => b.type)).toEqual(expect.arrayContaining(['heading_2', 'paragraph', 'bulleted_list_item', 'numbered_list_item', 'table']));
  });
});

describe('documents', () => {
  it('découpe en sections pour la régénération ciblée', () => {
    const { preamble, sections } = splitSections('# T\n\n## A\nx\n\n## B\ny\n');
    expect(preamble).toBe('# T\n\n');
    expect(sections.map((s) => s.heading)).toEqual(['A', 'B']);
  });
  it('chunkLines respecte la taille maximale', () => {
    const chunks = chunkLines(Array.from({ length: 50 }, (_, i) => `ligne ${i} `.repeat(5)), 300);
    expect(chunks.every((c) => c.length <= 300)).toBe(true);
    expect(chunks.join('\n').split('\n')).toHaveLength(50);
  });
});

describe('langues Whisper', () => {
  it('convertit les noms renvoyés par Whisper en codes ISO acceptés en entrée', () => {
    expect(toIsoLanguage('French')).toBe('fr');
    expect(toIsoLanguage('english')).toBe('en');
    expect(toIsoLanguage('fr')).toBe('fr');
    expect(toIsoLanguage('Klingon')).toBeUndefined();
    expect(toIsoLanguage('')).toBeUndefined();
  });
});
