import path from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    setupFiles: ['src/__tests__/vitest.setup.ts'],
    include: ['src/__tests__/**/*.spec.ts'],
  },
  resolve: {
    alias: {
      '@erp/shared': path.resolve(import.meta.dirname, '../../packages/shared/src'),
      '@erp/database': path.resolve(import.meta.dirname, '../../packages/database/src'),
    },
  },
  plugins: [
    swc.vite({
      module: { type: 'es6' },
    }),
  ],
});
