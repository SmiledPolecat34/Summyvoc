import { z } from 'zod';

/** Bump when the legal documents change materially: users are asked to accept again. */
export const CONSENT_VERSION = '2026-11-28';

export const ROLES = ['ADMIN', 'USER'] as const;
export const RECORDING_SOURCES = ['MICROPHONE', 'SYSTEM', 'TAB', 'MIC_SYSTEM', 'IMPORT', 'DOCUMENT'] as const;
/** Documents importables comme source d'étude (le texte est extrait, pas d'audio). */
export const ACCEPTED_DOCUMENT_EXTENSIONS = ['pdf'] as const;
export const ACCEPTED_AUDIO_EXTENSIONS = [
  'wav', 'mp4', 'mp3', 'm4a', 'webm', 'ogg', 'flac', 'aac', 'mov',
] as const;

export const SUMMARY_KINDS = [
  'meeting', 'daily', 'interview', 'lecture', 'training', 'video', 'podcast',
  'brainstorming', 'notes', 'general', 'custom',
] as const;
export const SUMMARY_LENGTHS = ['short', 'medium', 'long'] as const;
export const SUMMARY_TONES = ['neutral', 'formal', 'casual', 'pedagogical'] as const;
export const STUDY_LEVELS = ['concise', 'intermediate', 'in-depth'] as const;
export const QUESTION_TYPES = ['mcq_single', 'mcq_multi', 'true_false', 'open', 'cloze'] as const;
export const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;

const summaryDefaultsSchema = z.object({
  kind: z.enum(SUMMARY_KINDS).default('general'),
  length: z.enum(SUMMARY_LENGTHS).default('medium'),
  tone: z.enum(SUMMARY_TONES).default('neutral'),
  language: z.string().trim().min(2).max(40).default('français'),
  instructions: z.string().max(2000).default(''),
});
const studyDefaultsSchema = z.object({
  level: z.enum(STUDY_LEVELS).default('intermediate'),
  language: z.string().trim().min(2).max(40).default('français'),
  instructions: z.string().max(2000).default(''),
});
export const generationPreferencesSchema = z.object({
  summary: summaryDefaultsSchema.default(() => summaryDefaultsSchema.parse({})),
  studySheet: studyDefaultsSchema.default(() => studyDefaultsSchema.parse({})),
});
export type GenerationPreferences = z.infer<typeof generationPreferencesSchema>;
export const resolveGenerationPreferences = (value: unknown): GenerationPreferences => {
  const parsed = generationPreferencesSchema.safeParse(value);
  return parsed.success ? parsed.data : generationPreferencesSchema.parse({});
};

/** Suites évidentes (clavier, séquences, mots courants) : refusées même si la complexité est respectée. */
const PREDICTABLE = ['qwerty', 'azerty', 'qwertz', '123456', '654321', 'abcdef', 'password', 'motdepasse', 'azertyuiop', '000000', '111111', 'aaaaaa'];
export const isPredictablePassword = (v: string) => {
  const s = v.toLowerCase();
  return PREDICTABLE.some((p) => s.includes(p)) || /(.)\1{5,}/.test(s);
};

export const passwordSchema = z
  .string()
  .min(12, 'Au moins 12 caractères')
  .max(200)
  .refine((v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v), {
    message: 'Doit contenir majuscule, minuscule et chiffre',
  })
  .refine((v) => !isPredictablePassword(v), {
    message: 'Mot de passe trop prévisible (évitez « qwerty », « azerty », « 123456 », « password », les répétitions…)',
  });

export const REPORT_TYPES = ['BUG', 'TRANSCRIPTION', 'SUGGESTION', 'ACCOUNT', 'PRIVACY', 'OTHER'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];
export const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  BUG: 'Bug / problème technique',
  TRANSCRIPTION: 'Qualité de la transcription ou de l’IA',
  SUGGESTION: 'Idée / amélioration',
  ACCOUNT: 'Compte ou accès',
  PRIVACY: 'Données personnelles / confidentialité',
  OTHER: 'Autre',
};
export const createReportSchema = z.object({
  type: z.enum(REPORT_TYPES),
  message: z.string().trim().min(10, 'Décrivez votre demande en au moins 10 caractères').max(3000, '3000 caractères maximum'),
});

export const loginSchema = z.object({
  email: z.string().max(300).transform((v) => v.trim().toLowerCase()).pipe(z.string().email().max(200)), // nettoyé AVANT validation : « Alice@Test.io » avec espaces est accepté
  password: z.string().min(1).max(200),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: passwordSchema,
});

export const createUserSchema = z.object({
  name: z.string().min(1).max(100),
  email: z.string().max(300).transform((v) => v.trim().toLowerCase()).pipe(z.string().email().max(200)), // nettoyé AVANT validation : « Alice@Test.io » avec espaces est accepté
  password: passwordSchema,
  role: z.enum(ROLES).default('USER'),
});

export const userLimitsSchema = z.object({
  dailyAudioMinutes: z.number().int().min(0).max(100000).optional(),
  dailyLlmRequests: z.number().int().min(0).max(100000).optional(),
  storageMb: z.number().int().min(0).max(100000).optional(),
  /** Audio en attente dans le stockage cloud, en Mo (au-delà : nouveaux imports bloqués). */
  cloudMb: z.number().int().min(0).max(100000).optional(),
});

export const createRecordingSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  source: z.enum(RECORDING_SOURCES).default('MICROPHONE'),
  language: z.string().min(2).max(10).optional(),
  folderId: z.string().optional(),
  glossary: z.string().max(2000).optional(),
  highQuality: z.boolean().optional(),
});

export const updateRecordingSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  language: z.string().min(2).max(10).nullable().optional(),
  folderId: z.string().nullable().optional(),
  favorite: z.boolean().optional(),
  tags: z.array(z.string().min(1).max(40)).max(20).optional(),
});

export const mergeRecordingsSchema = z.object({
  recordingIds: z.array(z.string().min(1).max(100)).min(2, 'Choisissez au moins deux transcriptions').max(50, '50 transcriptions maximum par fusion')
    .refine((ids) => new Set(ids).size === ids.length, 'Choisissez des transcriptions différentes'),
  title: z.string().trim().min(1).max(200),
  deleteOriginals: z.boolean().default(false),
});

export const finalizeRecordingSchema = z.object({
  durationSec: z.number().min(0).max(60 * 60 * 12).optional(),
  language: z.string().min(2).max(10).optional(),
});

export const generateDocumentSchema = z.object({
  type: z.enum(['SUMMARY', 'STUDY_SHEET']),
  kind: z.enum(SUMMARY_KINDS).default('general'),
  language: z.string().min(2).max(40).default('français'),
  length: z.enum(SUMMARY_LENGTHS).default('medium'),
  tone: z.enum(SUMMARY_TONES).default('neutral'),
  level: z.enum(STUDY_LEVELS).default('intermediate'),
  instructions: z.string().max(2000).optional(),
  force: z.boolean().default(false),
});

export const regenerateSectionSchema = z.object({
  heading: z.string().min(1).max(200),
  instructions: z.string().max(1000).optional(),
});

export const updateDocumentSchema = z.object({
  contentMd: z.string().max(400_000),
  title: z.string().min(1).max(200).optional(),
});

export const generateQuizSchema = z.object({
  recordingIds: z.array(z.string()).min(1).max(10),
  count: z.number().int().min(1).max(30).default(10),
  difficulty: z.enum(DIFFICULTIES).default('medium'),
  types: z.array(z.enum(QUESTION_TYPES)).min(1).default(['mcq_single', 'true_false']),
  topic: z.string().max(200).optional(),
  language: z.string().min(2).max(40).default('français'),
});

export const submitAttemptSchema = z.object({
  answers: z.record(z.string(), z.unknown()),
  /** Self-assessment for open questions: id -> correct? */
  selfGrades: z.record(z.string(), z.boolean()).default({}),
});

export const generateFlashcardsSchema = z.object({
  count: z.number().int().min(1).max(40).default(15),
  language: z.string().min(2).max(40).default('français'),
});

export const reviewFlashcardSchema = z.object({ known: z.boolean() });

/** Nombre maximal d'enregistrements dans une même conversation (dossiers entiers compris). */
export const CHAT_MAX_SOURCES = 50;

export const chatSendSchema = z.object({
  conversationId: z.string().optional(),
  recordingIds: z.array(z.string()).min(1).max(CHAT_MAX_SOURCES).optional(),
  message: z.string().min(1).max(4000),
});

export const chatUpdateSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  recordingIds: z.array(z.string().min(1)).min(1).max(CHAT_MAX_SOURCES).optional(),
}).strict().refine((v) => v.title !== undefined || v.recordingIds !== undefined, 'Aucune modification fournie');

export const folderSchema = z.object({
  name: z.string().min(1).max(80),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#64748b'),
  parentId: z.string().nullable().optional(),
});

const boolParam = (def: boolean) =>
  z.enum(['true', 'false']).transform((v) => v === 'true').default(def);

export const exportQuerySchema = z.object({
  format: z.enum(['pdf', 'docx', 'md', 'txt', 'srt']),
  content: z.enum(['transcript', 'summary', 'study', 'quiz', 'full']).default('full'),
  timestamps: boolParam(true),
  references: boolParam(true),
  corrections: boolParam(true),
  quizId: z.string().optional(),
});

export const notionConfigSchema = z.object({
  destinationId: z.string().nullable().optional(),
  destinationType: z.enum(['page', 'database']).optional(),
  destinationTitle: z.string().nullable().optional(),
  autoExport: z.boolean().optional(),
});

export type Role = (typeof ROLES)[number];
export type GenerateDocumentInput = z.infer<typeof generateDocumentSchema>;
export type GenerateQuizInput = z.infer<typeof generateQuizSchema>;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export interface QuizQuestion {
  id: string;
  type: QuestionType;
  question: string;
  options?: string[];
  /** indices for MCQ, boolean for true_false, string for open/cloze */
  answer: number[] | boolean | string;
  explanation: string;
  topic?: string;
  sourceRef?: number;
}

/** Normalises text for accent/case-insensitive search. Output has the SAME length as the input. */
export function normalizeForSearch(input: string): string {
  let out = '';
  for (const ch of input) {
    const base = ch.length === 1 ? (ch.normalize('NFD')[0] ?? ch) : ch;
    out += base.toLowerCase().length === 1 ? base.toLowerCase() : base;
  }
  return out;
}

/** Repère dans la source : « p. 12 » pour un document (startSec = numéro de page), horodatage pour un enregistrement. */
export function formatPosition(sec: number, isDoc: boolean): string {
  return isDoc ? `p. ${Math.max(1, Math.round(sec))}` : formatTimestamp(sec);
}

export function formatTimestamp(sec: number, withMs = false): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = Math.floor(s % 60);
  const base = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return withMs ? `${base},${String(Math.round((s % 1) * 1000)).padStart(3, '0')}` : base;
}
