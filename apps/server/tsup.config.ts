import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  clean: true,
  // Bundle the workspace shared package (it exports raw TS source); keep
  // Prisma client/engine external so the generated client is resolved at runtime.
  external: ['@prisma/client', '.prisma'],
  noExternal: ['@krikbuzz/shared'],
});
