import { defineConfig } from 'vitest/config';

// Surchargeables (TEST_PG_PORT / TEST_PG_DIR) si un Postgres de test orphelin bloque le port ou le dossier par défaut.
const PORT = Number(process.env.TEST_PG_PORT ?? 54331);
const PG_DIR = process.env.TEST_PG_DIR ?? '.pg-test';
const url = `postgresql://postgres:postgres@localhost:${PORT}/summyvoc_test`;

export default defineConfig({
  test: {
    globalSetup: ['./tests/global-setup.ts'],
    include: ['tests/**/*.test.ts'],
    coverage: { provider: 'v8', include: ['src/**/*.ts'], exclude: ['src/server.ts', 'src/openapi.ts'], reporter: ['text-summary', 'json-summary', 'lcov'], reportsDirectory: './coverage' },
    fileParallelism: false, // all files share one database
    testTimeout: 60_000,
    hookTimeout: 120_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: url,
      DIRECT_URL: url,
      SESSION_SECRET: 'test-session-secret-test-session-secret-123',
      ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      GROQ_API_KEY: 'gsk_test_key_not_real',
      RESEND_API_KEY: 're_test_key_not_real',
      REPORT_TO_EMAIL: 'proprietaire@example.test',
      NOTION_CLIENT_ID: 'test-client',
      NOTION_CLIENT_SECRET: 'test-secret',
      APP_URL: 'http://localhost:5173',
      MAX_UPLOAD_SIZE_MB: '20',
      RATE_LOGIN_IP: '100000',
      RATE_LOGIN_EMAIL: '100000',
      RATE_SENSITIVE: '100000',
      AUDIO_SEGMENT_SECONDS: '240',
      GROQ_TRANSCRIPTION_FALLBACKS: 'whisper-large-v3',
      MAX_CONCURRENT_JOBS: '2',
      TMP_DIR: `${PG_DIR}/tmp`,
      R2_USER_LIMIT_MB: '1',
      R2_TOTAL_LIMIT_MB: '5',
    },
  },
});
