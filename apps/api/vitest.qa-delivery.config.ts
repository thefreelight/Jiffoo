import { defineConfig } from 'vitest/config';
import integration from './vitest.config';

export default defineConfig({
  ...integration,
  test: {
    ...integration.test,
    include: ['tests/routes/digital-delivery-postgres.test.ts'],
    setupFiles: [],
  },
});
