import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@twiggy/config': path.resolve(import.meta.dirname, 'packages/config/src/index.ts'),
      '@twiggy/contracts': path.resolve(import.meta.dirname, 'packages/contracts/src/index.ts'),
      '@twiggy/domain': path.resolve(import.meta.dirname, 'packages/domain/src/index.ts'),
      '@twiggy/db/seed': path.resolve(import.meta.dirname, 'packages/db/src/seed.ts'),
      '@twiggy/db': path.resolve(import.meta.dirname, 'packages/db/src/index.ts'),
      '@twiggy/api': path.resolve(import.meta.dirname, 'apps/api/src/index.ts'),
      '@twiggy/mcp': path.resolve(import.meta.dirname, 'apps/mcp/src/index.ts'),
      '@twiggy/server': path.resolve(import.meta.dirname, 'apps/server/src/app.ts'),
      '@twiggy/worker': path.resolve(import.meta.dirname, 'apps/worker/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    fileParallelism: false,
    include: [
      'packages/**/__tests__/**/*.test.ts',
      'apps/**/__tests__/**/*.test.ts',
      'evals/**/*.test.ts',
    ],
  },
});
