import 'dotenv/config';
import { z } from 'zod';

const hex32 = z.string().regex(/^[0-9a-fA-F]{64}$/, '64 caractères hexadécimaux requis (32 octets)');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3000),
  APP_URL: z.string().url().default('http://localhost:5173'),
  DATABASE_URL: z.string().min(1),
  DIRECT_URL: z.string().optional(),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET: 32 caractères minimum'),
  ENCRYPTION_KEY: hex32,
  ADMIN_EMAIL: z.string().email().optional().or(z.literal('')),
  ADMIN_PASSWORD: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  /** Plusieurs clés Groq (séparées par des virgules ou des retours à la ligne) : rotation + quota cumulé. S'ajoute à GROQ_API_KEY. */
  GROQ_API_KEYS: z.string().optional(),
  /** Signalements : envoi par e-mail (Resend). Le destinataire n'est jamais montré aux utilisateurs. */
  RESEND_API_KEY: z.string().optional(),
  REPORT_TO_EMAIL: z.string().email().optional().or(z.literal('')),
  REPORT_FROM_EMAIL: z.string().default('Summyvoc <onboarding@resend.dev>'),
  /** Override only for tests (fake Groq server). */
  GROQ_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
  /** Max characters of source text per AI request. Free tiers cap tokens/request (~8k): keep the default unless your plan allows more. */
  AI_MAX_INPUT_CHARS: z.coerce.number().int().min(2000).max(200000).default(9000),
  /** Comma-separated models tried when the primary model's quota window is exhausted (each model has its own quota). */
  GROQ_TRANSCRIPTION_FALLBACKS: z.string().default('whisper-large-v3'),
  GROQ_GENERATION_FALLBACKS: z.string().default('openai/gpt-oss-20b'),
  /** Fraction of each provider limit we allow ourselves to use (safety margin). */
  AI_LIMIT_MARGIN: z.coerce.number().min(0.3).max(1).default(0.85),
  /** Optional JSON overriding per-model limits, e.g. {"openai/gpt-oss-120b":{"tpm":30000}} */
  GROQ_LIMITS_JSON: z.string().optional(),
  /** Audio is cut into pieces of this length (3-5 min keeps requests small and gives fine-grained resume). */
  AUDIO_SEGMENT_SECONDS: z.coerce.number().int().min(60).max(600).default(240),
  GROQ_TRANSCRIPTION_MODEL: z.string().default('whisper-large-v3-turbo'),
  GROQ_GENERATION_MODEL: z.string().default('openai/gpt-oss-120b'),
  NOTION_CLIENT_ID: z.string().optional(),
  NOTION_CLIENT_SECRET: z.string().optional(),
  NOTION_REDIRECT_URI: z.string().optional(),
  /** Anti brute force (fenêtre de 15 min, échecs seulement) : par adresse IP, par adresse e-mail visée, par utilisateur connecté (actions sensibles). */
  RATE_LOGIN_IP: z.coerce.number().int().min(1).default(30),
  RATE_LOGIN_EMAIL: z.coerce.number().int().min(1).default(5),
  RATE_SENSITIVE: z.coerce.number().int().min(1).default(8),
  MAX_UPLOAD_SIZE_MB: z.coerce.number().int().min(1).max(2000).default(200),
  MAX_CONCURRENT_JOBS: z.coerce.number().int().min(1).max(8).default(2),
  DEFAULT_DAILY_AUDIO_MINUTES: z.coerce.number().int().default(120),
  DEFAULT_DAILY_LLM_REQUESTS: z.coerce.number().int().default(200),
  DEFAULT_STORAGE_MB: z.coerce.number().int().min(1).default(100),
  TMP_DIR: z.string().optional(),
  /** URL publique du service (renseignée automatiquement par Render) : sert à empêcher la mise en veille pendant un traitement. */
  RENDER_EXTERNAL_URL: z.string().url().optional(),
  /** Stockage durable de l'audio en cours de traitement (Cloudflare R2). Facultatif : sans ces variables, disque local seul. */
  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET: z.string().optional(),
  /** Remplace l'adresse déduite de R2_ACCOUNT_ID (autre service compatible S3, MinIO en local...). */
  R2_ENDPOINT: z.string().url().optional(),
  /** Audio en attente dans R2 par utilisateur : au-delà, ses nouveaux imports sont bloqués jusqu'à ce qu'il libère de la place. */
  /** Durée de conservation de l'audio après la transcription (jours, 7 au plus : la règle de cycle de vie du bucket applique 7 jours). */
  AUDIO_RETENTION_DAYS: z.coerce.number().int().min(1).max(7).default(7),
  R2_USER_LIMIT_MB: z.coerce.number().int().min(1).default(500),
  /** Plafond du bucket entier (palier gratuit de R2 : 10 Go) : au-delà, les nouveaux imports de tous sont refusés pour éviter un surcoût. */
  R2_TOTAL_LIMIT_MB: z.coerce.number().int().min(1).default(9000),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  // Fail fast with a clear message; never print values.
  console.error(`Configuration invalide :\n${issues}`);
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
