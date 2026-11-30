import { normalizeForSearch } from '@summyvoc/shared';
import { prisma } from './helpers.js';

/** Jeux de données réalistes insérés directement en base (rapide, sans passer par l'IA). */
export const TEXT = [
  'Bonjour à tous, merci d’être présents pour cette réunion produit.',
  'Le budget du projet Alpha est validé à quarante mille euros.',
  'La bêta sera lancée en mars pour un petit groupe de testeurs.',
  'Il faut embaucher un designer avant la fin du trimestre.',
];

export async function seedRecording(userId: string, over: Partial<{ title: string; status: 'COMPLETED' | 'FAILED' | 'RECORDING' | 'UPLOADED' | 'PROCESSING'; language: string | null; folderId: string | null; favorite: boolean; tags: string[]; source: 'IMPORT' | 'MICROPHONE' | 'DOCUMENT'; segments: string[]; createdAt: Date }> = {}) {
  const rec = await prisma.recording.create({
    data: {
      userId, title: over.title ?? 'Réunion produit', status: over.status ?? 'COMPLETED', language: over.language === undefined ? 'fr' : over.language,
      folderId: over.folderId ?? null, favorite: over.favorite ?? false, tags: over.tags ?? [], source: over.source ?? 'IMPORT',
      durationSec: 60, searchText: normalizeForSearch([over.title ?? 'Réunion produit', ...(over.tags ?? [])].join(' ')), ...(over.createdAt ? { createdAt: over.createdAt } : {}),
    },
  });
  const texts = over.segments ?? TEXT;
  await prisma.transcriptSegment.createMany({
    data: texts.map((text, i) => ({ recordingId: rec.id, position: i, startSec: i * 15, endSec: i * 15 + 14, text, searchText: normalizeForSearch(text) })),
  });
  return rec;
}

export async function seedDocument(userId: string, recordingId: string, type: 'SUMMARY' | 'STUDY_SHEET' = 'SUMMARY', md = '# Compte rendu\n\n## Résumé général\nLe budget est validé.\n\n## Décisions\n- Lancer la bêta en mars\n') {
  return prisma.document.create({
    data: { userId, recordingId, type, title: type === 'SUMMARY' ? 'Compte rendu' : 'Fiche de révision', contentMd: md, searchText: normalizeForSearch(md), version: 1, versions: { create: { version: 1, contentMd: md, source: 'GENERATED' } } },
  });
}

export const QUESTIONS = [
  { id: 'q1', type: 'mcq_single', question: 'Quand la bêta est-elle lancée ?', options: ['Janvier', 'Mars', 'Juin'], answer: [1], explanation: 'Décision de lancer en mars.', topic: 'Planning', sourceRef: 30 },
  { id: 'q2', type: 'mcq_multi', question: 'Que faut-il faire ?', options: ['Embaucher', 'Licencier', 'Valider le budget'], answer: [0, 2], explanation: 'Les deux actions ont été décidées.', topic: 'Actions' },
  { id: 'q3', type: 'true_false', question: 'Le budget est validé.', answer: true, explanation: 'Dit au début.', topic: 'Budget' },
  { id: 'q4', type: 'open', question: 'Quel est le nom du projet ?', answer: 'Alpha', explanation: 'Projet Alpha.', topic: 'Projet' },
  { id: 'q5', type: 'cloze', question: 'La bêta sort en ____.', answer: 'mars', explanation: 'Lancement en mars.', topic: 'Planning' },
];

export async function seedQuiz(userId: string, recordingIds: string[], title = 'Quiz — Réunion produit') {
  return prisma.quiz.create({ data: { userId, title, recordingIds, params: { count: 5, difficulty: 'medium' }, questions: QUESTIONS as never } });
}

export async function seedCard(userId: string, recordingId: string, over: Partial<{ front: string; back: string; box: number; nextReviewAt: Date }> = {}) {
  return prisma.flashcard.create({ data: { userId, recordingId, front: over.front ?? 'Quand la bêta ?', back: over.back ?? 'En mars', box: over.box ?? 0, ...(over.nextReviewAt ? { nextReviewAt: over.nextReviewAt } : {}) } });
}

export async function seedConversation(userId: string, recordingIds: string[], title = 'Points essentiels') {
  const c = await prisma.chatConversation.create({ data: { userId, title, recordingIds } });
  await prisma.chatMessage.createMany({ data: [
    { conversationId: c.id, role: 'user', content: 'Quels sont les points essentiels ?' },
    { conversationId: c.id, role: 'assistant', content: 'Le budget a été validé [S1].', sources: [{ ref: 'S1', recordingId: recordingIds[0], title: 'Réunion produit', startSec: 15, endSec: 29, text: TEXT[1] }] as never },
  ] });
  return c;
}

export async function seedFolder(userId: string, name = 'Projets', parentId: string | null = null) {
  return prisma.folder.create({ data: { userId, name, color: '#0f766e', parentId } });
}

export async function seedJob(userId: string, over: Partial<{ type: 'TRANSCRIBE' | 'GENERATE_DOCUMENT' | 'GENERATE_QUIZ' | 'NOTION_EXPORT'; status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'WAITING_QUOTA'; recordingId: string | null; error: string | null }> = {}) {
  return prisma.processingJob.create({ data: { userId, type: over.type ?? 'GENERATE_DOCUMENT', status: over.status ?? 'COMPLETED', recordingId: over.recordingId ?? null, error: over.error ?? null, payload: {} } });
}
