import { defineConfig } from 'vitest/config';

const PORT = 54331;
const url = `postgresql://postgres:postgres@localhost:${PORT}/summyvoc_test`;

export default defineConfig({
  test: {
    globalSetup: ['./tests/global-setup.ts'],
    include: ['tests/**/*.test.ts'],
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
      NOTION_CLIENT_ID: 'test-client',
      NOTION_CLIENT_SECRET: 'test-secret',
      NOTION_REDIRECT_URI: 'http://localhost:5173/api/integrations/notion/callback',
      APP_URL: 'http://localhost:5173',
      MAX_UPLOAD_SIZE_MB: '20',
      AUDIO_SEGMENT_SECONDS: '240',
      GROQ_TRANSCRIPTION_FALLBACKS: 'whisper-large-v3',
      MAX_CONCURRENT_JOBS: '2',
      TMP_DIR: '.pg-test/tmp',
    },
  },
});
