import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: ['@summyvoc/shared'],
  external: ['@prisma/client', 'argon2', '@ffmpeg-installer/ffmpeg'],
});
