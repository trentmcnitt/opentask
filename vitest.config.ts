import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/integration/**', 'tests/quality/**', 'tests/upgrade/**'],
    // Run test files sequentially to avoid database conflicts
    // Each test file resets the database, so parallel execution causes conflicts
    fileParallelism: false,
    // The behavioral suite gets its own database. setupTestDb() calls resetDb(), which
    // deletes the file at OPENTASK_DB_PATH; without this it fell back to data/tasks.db,
    // the `npm run dev` database, so every quick check wiped a contributor's dev data.
    // Integration (data/test-integration.db), E2E (data/test-e2e.db) and quality
    // (data/test-quality.db) already set their own.
    env: {
      OPENTASK_DB_PATH: path.resolve(__dirname, 'data', 'test-behavioral.db'),
    },
    reporters: ['default', 'github-actions', 'json'],
    outputFile: {
      json: 'test-results/behavioral.json',
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/core/**/*.ts'],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
