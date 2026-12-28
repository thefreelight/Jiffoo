import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: { alias: {
    '@': fileURLToPath(new URL('.', import.meta.url)),
    'storefront-build-brand': fileURLToPath(new URL('./brands/default/index.tsx', import.meta.url)),
    'storefront-build-presentation': fileURLToPath(new URL('./brands/default/presentation.tsx', import.meta.url)),
    'shared/src': fileURLToPath(new URL('../../packages/shared/src', import.meta.url)),
  } },
  test: { environment: 'node', include: ['tests/**/*.test.{ts,tsx}', 'brands/*/tests/**/*.test.{ts,tsx}'] },
});
