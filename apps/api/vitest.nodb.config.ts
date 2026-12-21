import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: [],
    coverage: { enabled: false },
    environment: 'node',
    globals: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@core': path.resolve(__dirname, './src/core'),
      '@config': path.resolve(__dirname, './src/config'),
      '@jiffoo/shared/versioning': path.resolve(__dirname, '../../packages/shared/src/versioning'),
      '@jiffoo/shared': path.resolve(__dirname, '../../packages/shared/src/core-runtime.ts'),
    },
  },
});
