import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative asset URLs, so the static build works from any path.
  base: './',
  build: { target: 'es2023' },
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 180_000,
    // Acceptance files are independent; leave some of the machine free.
    maxWorkers: '80%',
    // Node runs these files as they are. Vite's module transform turns imported
    // constants into property lookups, which makes the simulation 2.5x slower.
    experimental: { viteModuleRunner: false },
  },
});
