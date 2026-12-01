import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Each test file builds its own temp library + DB, so files can run in parallel.
    testTimeout: 15_000,
  },
});
