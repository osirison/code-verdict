import { defineConfig } from 'vitest/config';

/**
 * The click-timing suite (`npm run timing`). Kept out of `vitest.config.ts` so `npm test` does not
 * run it: its files are `*.timing.ts`, which the default `include` never matches.
 */
export default defineConfig({
  test: {
    include: ['src/testing/**/*.timing.ts'],
    environment: 'node',
    // The suite prints one table at the end; keep vitest's own reporter quiet around it.
    reporters: ['dot'],
    testTimeout: 60_000,
  },
});
