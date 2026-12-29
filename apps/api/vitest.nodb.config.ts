import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { apiNoDatabaseSuites } from '../../scripts/verify-selection.mjs';

export default defineConfig({
  test: {
    setupFiles: [],
    include: apiNoDatabaseSuites,
    coverage: { enabled: false },
    environment: 'node',
    globals: true,
    testTimeout: 30000,
    hookTimeout: 30000,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@core': path.resolve(__dirname, './src/core'),
      '@config': path.resolve(__dirname, './src/config'),
      '@jiffoo/shared': path.resolve(__dirname, '../../packages/shared/src'),
      'shared': path.resolve(__dirname, '../../packages/shared/src'),
    },
  },
});
