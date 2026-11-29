import type { ProcessingJob } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import {
  generateFlashcardsSchema, generateQuizSchema, normalizeForSearch, QUESTION_TYPES, reviewFlashcardSchema,
  submitAttemptSchema, type GenerateQuizInput, type QuizQuestion,
} from '@summyvoc/shared';
import { env } from '../../config/env.js';
import { assertQuota, conflict, h, notFound, parse, prisma, sha256 } from '../../shared/core.js';
import { requireAuth } from '../auth/auth.js';
import { SAFETY_RULES } from '../documents/documents.js';
import { loadOwnedTranscripts, segmentsToPrompt } from '../documents/context.js';
import { enqueue, PermanentError, registerHandler } from '../jobs/queue.js';
import { ownedRecording } from '../recordings/recordings.js';
import { chatComplete } from '../transcription/groq.js';

const MAX_SOURCE_CHARS = env.AI_MAX_INPUT_CHARS; // keeps one request inside the provider's tokens-per-request limit

async function sourceFor(userId: string, ids: string[]) {
  const { recs, segments, docIds } = await loadOwnedTranscripts(userId, ids);
  if (!segments.length) throw new PermanentError('Transcription vide');
  const titles = new Map(recs.map((r) => [r.id, r.title]));
  let text = segmentsToPrompt(segments, titles, docIds);
  if (text.length > MAX_SOURCE_CHARS) {
    // Even sampling keeps coverage of the whole recording rather than only its start.
    const per = Math.ceil(text.length / MAX_SOURCE_CHARS);
    text = segmentsToPrompt(segments.filter((_, i) => i % per === 0), titles, docIds);
  }
  return { recs, text, allDocs: recs.length > 0 && recs.every((r) => docIds.has(r.id)) };
}

function extractJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('JSON IA invalide');
    return JSON.parse(m[0]);
  }
}

const rawQuestion = z.object({
  type: z.enum(QUESTION_TYPES),
  question: z.string().min(3),
  options: z.array(z.string()).optional(),
  answer: z.union([z.array(z.number().int()), z.boolean(), z.string(), z.number().int()]),
  explanation: z.string().default(''),
  topic: z.string().optional(),
  sourceSeconds: z.number().optional(),
});

export function normalizeQuestion(q: z.infer<typeof rawQuestion>, i: number): QuizQuestion | null {
  const base = { id: `q${i + 1}`, type: q.type, question: q.question, explanation: q.explanation, topic: q.topic, sourceRef: q.sourceSeconds };
  if (q.type === 'mcq_single' || q.type === 'mcq_multi') {
    const options = q.options ?? [];
    const ans = (Array.isArray(q.answer) ? q.answer : [Number(q.answer)]).filter((n) => Number.isInteger(n) && n >= 0 && n < options.length);
    if (options.length < 2 || ans.length === 0 || (q.type === 'mcq_single' && ans.length !== 1)) return null;
    return { ...base, options, answer: ans };
  }
  if (q.type === 'true_false') {
    const a = typeof q.answer === 'boolean' ? q.answer : String(q.answer).toLowerCase() === 'true' || String(q.answer).toLowerCase() === 'vrai';
    return { ...base, answer: a };
  }
  if (typeof q.answer !== 'string' || !q.answer.trim()) return null;
  return { ...base, answer: q.answer };
}

registerHandler('GENERATE_QUIZ', async (job: ProcessingJob) => {
  const p = job.payload as unknown as GenerateQuizInput;
  await assertQuota(job.userId, 'llm').catch((e) => {
    throw new PermanentError((e as Error).message, 'QUOTA');
  });
  const { recs, text, allDocs } = await sourceFor(job.userId, p.recordingIds);
  const out = await chatComplete({
    userId: job.userId,
    json: true,
    maxTokens: Math.min(3500, 500 + p.count * 250), // reserve only what the answer can need: quota is counted on it
    messages: [
      {
        role: 'system',
        content: `Tu génères un quiz fondé EXCLUSIVEMENT sur la transcription fournie.
${SAFETY_RULES}
Réponds en JSON strict : {"questions":[{"type":"mcq_single|mcq_multi|true_false|open|cloze","question":"...","options":["..."],"answer":...,"explanation":"...","topic":"notion testée","sourceSeconds":123}]}
- Exactement ${p.count} questions, difficulté ${p.difficulty}, types autorisés : ${p.types.join(', ')}. Langue : ${p.language}.${p.topic ? ` Sujet ciblé : ${p.topic}.` : ''}
- mcq_single : 3 à 5 options, "answer" = [indice de la bonne option] ; mcq_multi : "answer" = liste d'indices (≥2) ; true_false : "answer" = true/false ; open : "answer" = réponse modèle courte ; cloze : la question contient "____" et "answer" = le mot manquant.
- "explanation" justifie la réponse à partir de la source. "sourceSeconds" = horodatage (en secondes) du passage source, ou numéro de page pour un document ([p. N]).
- Ne pose aucune question dont la réponse n'est pas dans la transcription.`,
      },
      { role: 'user', content: `<transcript>\n${text}\n</transcript>` },
    ],
  });
  const parsed = z.object({ questions: z.array(rawQuestion) }).safeParse(extractJson(out));
  if (!parsed.success) throw new Error('Format de quiz invalide');
  const questions = parsed.data.questions.map(normalizeQuestion).filter((q): q is QuizQuestion => q !== null).slice(0, p.count)
    .map((q, i) => ({ ...q, id: `q${i + 1}` }));
  if (questions.length === 0) throw new Error('Aucune question valide générée');
  const quiz = await prisma.quiz.create({
    data: { userId: job.userId, title: `Quiz — ${recs.map((r) => r.title).join(', ').slice(0, 120)}`, recordingIds: recs.map((r) => r.id), params: { ...p, sourceKind: allDocs ? 'page' : 'time' } as never, questions: questions as never },
  });
  return { quizId: quiz.id };
});

registerHandler('GENERATE_FLASHCARDS', async (job: ProcessingJob) => {
  const recordingId = job.recordingId;
  if (!recordingId) throw new PermanentError('Enregistrement manquant');
  const p = job.payload as unknown as z.infer<typeof generateFlashcardsSchema>;
  await assertQuota(job.userId, 'llm').catch((e) => {
    throw new PermanentError((e as Error).message, 'QUOTA');
  });
  const { text } = await sourceFor(job.userId, [recordingId]);
  const out = await chatComplete({
    userId: job.userId,
    json: true,
    maxTokens: Math.min(2500, 300 + p.count * 90),
    messages: [
      {
        role: 'system',
        content: `Tu crées des flashcards de révision fondées EXCLUSIVEMENT sur la transcription.
${SAFETY_RULES}
JSON strict : {"cards":[{"front":"question ou notion","back":"réponse concise","sourceSeconds":123}]}. ${p.count} cartes maximum, langue : ${p.language}. Une idée par carte.`,
      },
      { role: 'user', content: `<transcript>\n${text}\n</transcript>` },
    ],
  });
  const parsed = z.object({ cards: z.array(z.object({ front: z.string().min(2), back: z.string().min(1), sourceSeconds: z.number().optional() })) }).safeParse(extractJson(out));
  if (!parsed.success || parsed.data.cards.length === 0) throw new Error('Format de flashcards invalide');
  await prisma.flashcard.createMany({
    data: parsed.data.cards.slice(0, p.count).map((c) => ({ userId: job.userId, recordingId, front: c.front, back: c.back, sourceRef: c.sourceSeconds ?? null })),
  });
  return { created: Math.min(parsed.data.cards.length, p.count) };
});

/* ------------------------------ grading ------------------------------ */
export function gradeQuestion(q: QuizQuestion, given: unknown, selfGrade?: boolean): boolean {
  switch (q.type) {
    case 'mcq_single':
    case 'mcq_multi': {
      const exp = [...(q.answer as number[])].sort();
      const got = (Array.isArray(given) ? given : given === null || given === undefined ? [] : [given]).map(Number).sort();
      return exp.length === got.length && exp.every((v, i) => v === got[i]);
    }
    case 'true_false':
      return typeof given === 'boolean' && given === q.answer;
    case 'cloze': {
      const norm = (s: string) => normalizeForSearch(s).trim().replace(/[.,;:!?]+$/g, '');
      return typeof given === 'string' && String(q.answer).split('|').some((a) => norm(a) === norm(given));
    }
    case 'open':
      return selfGrade === true; // an open answer cannot be auto-graded reliably: the learner self-assesses
  }
}

/* ------------------------------ routes ------------------------------ */
export const quizzesRouter = Router();
quizzesRouter.use(requireAuth);

async function ownedQuiz(userId: string, id: string) {
  const q = await prisma.quiz.findFirst({ where: { id, userId } });
  if (!q) throw notFound('Quiz introuvable');
  return q;
}

quizzesRouter.post(
  '/quizzes/generate',
  h(async (req, res) => {
    const p = parse(generateQuizSchema, req.body);
    await loadOwnedTranscripts(req.user!.id, p.recordingIds); // ownership check up-front
    await assertQuota(req.user!.id, 'llm');
    const job = await enqueue({ userId: req.user!.id, type: 'GENERATE_QUIZ', recordingId: p.recordingIds.length === 1 ? p.recordingIds[0] : undefined, payload: p as never, dedupKey: sha256(JSON.stringify(p)) });
    res.status(202).json({ job });
  }),
);

quizzesRouter.get('/quizzes', h(async (req, res) => {
  const quizzes = await prisma.quiz.findMany({
    where: { userId: req.user!.id }, orderBy: { createdAt: 'desc' }, take: 100,
    select: { id: true, title: true, recordingIds: true, createdAt: true, params: true, questions: true, attempts: { select: { score: true, total: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  res.json({ quizzes: quizzes.map(({ questions, ...q }) => ({ ...q, questionCount: (questions as unknown[]).length })) });
}));

quizzesRouter.get('/quizzes/:id', h(async (req, res) => {
  const q = await ownedQuiz(req.user!.id, String(req.params.id));
  // Answers/explanations are stripped for taking the quiz; they come back in the attempt result.
  const questions = (q.questions as unknown as QuizQuestion[]).map(({ answer: _a, explanation: _e, ...rest }) => rest);
  const attempts = await prisma.quizAttempt.findMany({ where: { quizId: q.id }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, score: true, total: true, createdAt: true } });
  res.json({ quiz: { id: q.id, title: q.title, recordingIds: q.recordingIds, params: q.params, questions }, attempts });
}));

quizzesRouter.delete('/quizzes/:id', h(async (req, res) => {
  const q = await ownedQuiz(req.user!.id, String(req.params.id));
  await prisma.quiz.delete({ where: { id: q.id } });
  res.status(204).end();
}));

quizzesRouter.post(
  '/quizzes/:id/attempts',
  h(async (req, res) => {
    const quiz = await ownedQuiz(req.user!.id, String(req.params.id));
    const { answers, selfGrades } = parse(submitAttemptSchema, req.body);
    const all = quiz.questions as unknown as QuizQuestion[];
    const asked = all.filter((q) => q.id in answers); // supports "retry only the missed ones"
    if (asked.length === 0) throw conflict('Aucune réponse fournie');
    const results = asked.map((q) => ({
      id: q.id, topic: q.topic ?? null, correct: gradeQuestion(q, answers[q.id], selfGrades[q.id]),
      given: answers[q.id] ?? null, expected: q.answer, explanation: q.explanation, sourceRef: q.sourceRef ?? null,
    }));
    const score = results.filter((r) => r.correct).length;
    const attempt = await prisma.quizAttempt.create({ data: { quizId: quiz.id, userId: req.user!.id, answers: answers as never, results: results as never, score, total: results.length } });
    const weak = new Map<string, number>();
    for (const r of results) if (!r.correct) weak.set(r.topic ?? 'Divers', (weak.get(r.topic ?? 'Divers') ?? 0) + 1);
    res.status(201).json({ attempt: { id: attempt.id, score, total: results.length }, results, weakTopics: [...weak].map(([topic, misses]) => ({ topic, misses })).sort((a, b) => b.misses - a.misses) });
  }),
);

/* flashcards */
const BOX_DAYS = [0, 1, 3, 7, 14, 30];

quizzesRouter.post(
  '/recordings/:id/flashcards/generate',
  h(async (req, res) => {
    const rec = await ownedRecording(req.user!.id, String(req.params.id));
    const p = parse(generateFlashcardsSchema, req.body);
    if (rec.status !== 'COMPLETED') throw conflict('La transcription n’est pas terminée');
    await assertQuota(req.user!.id, 'llm');
    res.status(202).json({ job: await enqueue({ userId: req.user!.id, type: 'GENERATE_FLASHCARDS', recordingId: rec.id, payload: p as never, dedupKey: sha256(JSON.stringify(p)) }) });
  }),
);

quizzesRouter.get('/flashcards', h(async (req, res) => {
  const q = parse(z.object({ recordingId: z.string().optional(), due: z.enum(['true']).optional() }), req.query);
  const cards = await prisma.flashcard.findMany({
    where: { userId: req.user!.id, ...(q.recordingId ? { recordingId: q.recordingId } : {}), ...(q.due ? { nextReviewAt: { lte: new Date() } } : {}) },
    orderBy: [{ nextReviewAt: 'asc' }, { createdAt: 'asc' }], take: 300,
  });
  res.json({ cards });
}));

quizzesRouter.post('/flashcards/:id/review', h(async (req, res) => {
  const { known } = parse(reviewFlashcardSchema, req.body);
  const c = await prisma.flashcard.findFirst({ where: { id: String(req.params.id), userId: req.user!.id } });
  if (!c) throw notFound();
  const box = known ? Math.min(BOX_DAYS.length - 1, c.box + 1) : 0;
  const next = new Date(Date.now() + BOX_DAYS[box]! * 864e5);
  res.json({ card: await prisma.flashcard.update({ where: { id: c.id }, data: { box, reviews: c.reviews + 1, nextReviewAt: next } }) });
}));

quizzesRouter.delete('/flashcards/:id', h(async (req, res) => {
  const c = await prisma.flashcard.findFirst({ where: { id: String(req.params.id), userId: req.user!.id } });
  if (!c) throw notFound();
  await prisma.flashcard.delete({ where: { id: c.id } });
  res.status(204).end();
}));
