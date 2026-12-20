import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // CI machines are slower, Windows most of all.
    testTimeout: process.env['CI'] ? 30_000 : 5_000,
    hookTimeout: process.env['CI'] ? 60_000 : 10_000,
  },
});
