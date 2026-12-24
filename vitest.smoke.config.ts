import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';

// Kept apart from vitest.config.ts so `pnpm test` can never make paid calls.
export default defineConfig(({ mode }) => ({
  test: {
    include: ['tests/smoke/**/*.smoke.ts'],
    testTimeout: 150_000,
    fileParallelism: false,
    env: loadEnv(mode, process.cwd(), ''),
  },
}));
