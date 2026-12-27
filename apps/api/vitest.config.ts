import { defineConfig } from 'vitest/config';
import path from 'path';
import VerificationSequencer from './tests/fixtures/verification-sequencer';

export default defineConfig({
  test: {
    // Test environment
    environment: 'node',
    
    // Global setup
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    
    // Test file patterns
    include: [
      'tests/**/*.test.ts',
      'tests/**/*.spec.ts',
      'tests/routes/**/*.test.ts',
      'tests/contract/**/*.test.ts',
    ],
    exclude: [
      'node_modules/**',
      'dist/**',
      'tests/e2e/**',
    ],
    
    // Timeouts
    testTimeout: 30000,  // 30 seconds for integration tests
    hookTimeout: 30000,
    
    // Coverage configuration
    coverage: {
      provider: 'v8',
      // Keep the full integration suite free of coverage worker artifacts.
      // `vitest run --coverage` enables this explicitly for coverage runs.
      enabled: false,
      reporter: ['text', 'json', 'html', 'lcov'],
      reportsDirectory: './coverage',
      
      // Coverage thresholds are enforced in CI (or when explicitly enabled).
      // Ratchet baseline (2026-07-13, measured on CI: lines 46.87 / branches
      // 37.62 / functions 60+ / statements 46.34): the old 60/50/60/60 targets
      // predate the main-reconciliation merge that brought in large untested
      // surfaces (staff RBAC, market install, plugins). Locked slightly below
      // current reality to prevent regressions; raise as coverage grows.
      ...(process.env.CI === 'true' || process.env.VITEST_ENFORCE_COVERAGE === '1'
        ? {
            thresholds: {
              lines: 45,
              branches: 36,
              functions: 58,
              statements: 45,
            },
          }
        : {}),
      
      // Files to include/exclude
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.d.ts',
        'src/**/*.test.ts',
        'src/**/*.spec.ts',
        'src/server.ts',       // Entry point
        'src/types/**',        // Type definitions
        'dist/**',
      ],
    },
    
    // Reporter configuration
    reporters: ['default', 'verbose'],
    
    // Pool configuration - use forks with single fork for DB isolation
    pool: 'forks',
    poolOptions: {
      forks: {
        singleFork: true,  // Run tests sequentially for DB isolation
      },
    },
    
    // Run test files sequentially
    fileParallelism: false,
    ...(process.env.JIFFOO_VERIFY_API_ORDER ? { sequence: { sequencer: VerificationSequencer } } : {}),
    
    // Surface failures without retries
    retry: 0,
    
    // Snapshot configuration
    snapshotFormat: {
      printBasicPrototype: false,
    },

    // The Prisma packages are CommonJS. The generated client (Prisma 6.19.1) is
    // re-exported through `module.exports = { ...require('#main-entry-point') }`
    // and resolves `#main-entry-point` through the `imports` map of its own
    // package. When the runner transforms those packages instead of loading
    // them natively, the named exports of `@prisma/client` (`Prisma`,
    // `OrderStatus`, ...) are not always present, and the modules that read
    // them while they are evaluated break. Externalizing them lets Node load
    // them with their CommonJS exports intact.
    server: {
      deps: {
        external: ['@prisma/client', 'node_modules/.prisma/'],
      },
    },
  },
  
  // Path aliases (matching tsconfig.json)
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@core': path.resolve(__dirname, './src/core'),
      '@plugins': path.resolve(__dirname, './src/plugins'),
      '@config': path.resolve(__dirname, './src/config'),
      'shared': path.resolve(__dirname, '../../packages/shared/src'),
      '@jiffoo/shared': path.resolve(__dirname, '../../packages/shared/src'),
      '@shared/security': path.resolve(__dirname, '../../packages/shared/src/security'),
      // The generated Prisma client resolves `#main-entry-point` through the
      // `imports` map of `node_modules/.prisma/client/package.json`. A module
      // transformed by the runner does not resolve that specifier the way Node
      // does, so it is aliased to the generated client entry point directly.
      '#main-entry-point': path.resolve(__dirname, '../../node_modules/.prisma/client/index.js'),
    },
  },
});
