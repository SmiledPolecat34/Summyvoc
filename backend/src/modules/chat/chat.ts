import type { Response } from 'express';
import { Router } from 'express';
import { CHAT_MAX_SOURCES, chatSendSchema, chatUpdateSchema, formatPosition } from '@summyvoc/shared';
import { assertQuota, badRequest, h, logger, notFound, parse, prisma } from '../../shared/core.js';
import { requireAuth } from '../auth/auth.js';
import { retrieveContext } from '../documents/context.js';
import { SAFETY_RULES } from '../documents/documents.js';
import { chatStream, type ChatMessage } from '../transcription/groq.js';

export const chatRouter = Router();
chatRouter.use(requireAuth);

const CHAT_SYSTEM = `Tu es Sumi, l'assistant de Summyvoc, un carnet de sources (enregistrements audio et documents PDF). Tu réponds aux questions de l'utilisateur à partir des PASSAGES numérotés fournis.
${SAFETY_RULES}
RÈGLES DE RÉPONSE
- Cite tes sources avec les marqueurs [S1], [S2]... correspondant aux passages utilisés, juste après l'affirmation concernée.
- Si la réponse n'est pas dans les passages, dis-le clairement ("Cette information ne figure pas dans la source") avant tout complément.
- Tout complément issu de tes connaissances générales doit être introduit par "Hors sources :".
- Réponds dans la langue de la question. Markdown autorisé (listes, tableaux, code, formules LaTeX entre $...$).`;

const sse = (res: Response, event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

async function answer(res: Response, userId: string, conversationId: string, recordingIds: string[], question: string) {
  const ctx = await retrieveContext(userId, recordingIds, question);
  const numbered = ctx.sources.map((s, i) => `[S${i + 1}] (${s.title} @ ${formatPosition(s.startSec, s.isDoc)}) ${s.text}`).join('\n');
  const history = await prisma.chatMessage.findMany({ where: { conversationId }, orderBy: { createdAt: 'desc' }, take: 7 });
  const messages: ChatMessage[] = [
    { role: 'system', content: CHAT_SYSTEM },
    ...history.reverse().slice(0, -1).map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content.slice(0, 1200) })),
    { role: 'user', content: `<transcript>\n${numbered}\n</transcript>\n\nQuestion : ${question}` },
  ];
  sse(res, 'meta', { conversationId, mode: ctx.mode, sources: ctx.sources.map((s, i) => ({ ref: `S${i + 1}`, ...s })) });
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const text = await chatStream({ userId, messages, signal: ac.signal, onDelta: (t) => sse(res, 'delta', { t }) });
  // Persist only the sources actually cited (or all if none could be parsed).
  const cited = new Set([...text.matchAll(/\[S(\d+)\]/g)].map((m) => Number(m[1])));
  const sources = ctx.sources.map((s, i) => ({ ref: `S${i + 1}`, ...s })).filter((_, i) => cited.size === 0 || cited.has(i + 1));
  const msg = await prisma.chatMessage.create({ data: { conversationId, role: 'assistant', content: text, sources: sources as never } });
  await prisma.chatConversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
  sse(res, 'done', { messageId: msg.id, sources });
}

function startSse(res: Response) {
  res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
}

async function ownedConversation(userId: string, id: string) {
  const c = await prisma.chatConversation.findFirst({ where: { id, userId } });
  if (!c) throw notFound('Conversation introuvable');
  return c;
}

chatRouter.post(
  '/chat/send',
  h(async (req, res) => {
    const body = parse(chatSendSchema, req.body);
    const userId = req.user!.id;
    await assertQuota(userId, 'llm');
    const conv = body.conversationId
      ? await ownedConversation(userId, body.conversationId)
      : await (async () => {
          if (!body.recordingIds?.length) throw notFound('Sélectionnez au moins un enregistrement');
          const owned = await prisma.recording.count({ where: { userId, id: { in: body.recordingIds } } });
          if (owned !== new Set(body.recordingIds).size) throw notFound('Enregistrement introuvable');
          const recordingIds = [...new Set(body.recordingIds)];
          return prisma.chatConversation.create({ data: { userId, title: body.message.slice(0, 60), recordingIds, initialRecordingIds: recordingIds } });
        })();
    await prisma.chatMessage.create({ data: { conversationId: conv.id, role: 'user', content: body.message } });
    startSse(res);
    try {
      await answer(res, userId, conv.id, conv.recordingIds, body.message);
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'chat failed');
      sse(res, 'error', { message: (e as Error).message });
    }
    res.end();
  }),
);

chatRouter.post(
  '/chat/conversations/:id/regenerate',
  h(async (req, res) => {
    const userId = req.user!.id;
    const conv = await ownedConversation(userId, String(req.params.id));
    await assertQuota(userId, 'llm');
    const msgs = await prisma.chatMessage.findMany({ where: { conversationId: conv.id }, orderBy: { createdAt: 'asc' } });
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
    if (!lastUser) throw notFound('Aucune question à régénérer');
    const lastAssistant = msgs[msgs.length - 1];
    if (lastAssistant?.role === 'assistant') await prisma.chatMessage.delete({ where: { id: lastAssistant.id } });
    startSse(res);
    try {
      await answer(res, userId, conv.id, conv.recordingIds, lastUser.content);
    } catch (e) {
      sse(res, 'error', { message: (e as Error).message });
    }
    res.end();
  }),
);

chatRouter.get('/chat/conversations', h(async (req, res) => {
  const recordingId = typeof req.query.recordingId === 'string' ? req.query.recordingId : undefined;
  const conversations = await prisma.chatConversation.findMany({
    where: { userId: req.user!.id, ...(recordingId ? { recordingIds: { has: recordingId } } : {}) },
    orderBy: { updatedAt: 'desc' }, take: 100,
  });
  res.json({ conversations });
}));

chatRouter.get('/chat/conversations/:id', h(async (req, res) => {
  const c = await ownedConversation(req.user!.id, String(req.params.id));
  res.json({ conversation: c, messages: await prisma.chatMessage.findMany({ where: { conversationId: c.id }, orderBy: { createdAt: 'asc' } }) });
}));

chatRouter.patch('/chat/conversations/:id', h(async (req, res) => {
  const c = await ownedConversation(req.user!.id, String(req.params.id));
  const body = parse(chatUpdateSchema, req.body);
  // Legacy conversations created before the migration keep their existing sources as the immutable baseline.
  const initial = c.initialRecordingIds.length ? c.initialRecordingIds : c.recordingIds;
  const recordingIds = body.recordingIds ? [...new Set(body.recordingIds)] : undefined;
  if (recordingIds) {
    if (initial.some((id) => !recordingIds.includes(id))) throw badRequest('Les sources choisies à la création de la discussion doivent être conservées.');
    const added = recordingIds.filter((id) => !initial.includes(id));
    const count = await prisma.recording.count({ where: { userId: req.user!.id, status: 'COMPLETED', id: { in: added } } });
    if (count !== added.length) throw notFound('Source terminée introuvable');
  }
  const conversation = await prisma.chatConversation.update({ where: { id: c.id }, data: { ...(body.title !== undefined && { title: body.title }), ...(recordingIds && { recordingIds, initialRecordingIds: initial }) } });
  res.json({ conversation });
}));

chatRouter.delete('/chat/conversations/:id', h(async (req, res) => {
  const c = await ownedConversation(req.user!.id, String(req.params.id));
  await prisma.chatConversation.delete({ where: { id: c.id } });
  res.status(204).end();
}));

// Sources disponibles pour une conversation : dossiers (arborescence) et enregistrements terminés. Pas d'appel IA.
chatRouter.get('/chat/sources', h(async (req, res) => {
  const userId = req.user!.id;
  const [folders, recordings] = await Promise.all([
    prisma.folder.findMany({ where: { userId }, orderBy: { name: 'asc' }, select: { id: true, name: true, color: true, parentId: true } }),
    prisma.recording.findMany({ where: { userId, status: 'COMPLETED' }, orderBy: { title: 'asc' }, take: 2000, select: { id: true, title: true, folderId: true, source: true, durationSec: true, createdAt: true } }),
  ]);
  res.json({ folders, recordings, max: CHAT_MAX_SOURCES });
}));

// Static (no AI call): generic starters that work for any recording.
chatRouter.get('/chat/suggestions', (_req, res) => {
  res.json({
    suggestions: [
      'Quels sont les points essentiels ?',
      'Quelles décisions ont été prises ?',
      'Quelles sont les actions à réaliser et par qui ?',
      'Explique la notion principale plus simplement.',
      'À quel moment le sujet principal est-il abordé ?',
      'Quels sujets dois-je réviser ?',
    ],
  });
});
