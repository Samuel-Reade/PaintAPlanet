import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

/** The headers that public/_headers gives every page, for use in previews and browser tests. */
function siteHeaders(): Record<string, string> {
  const everyPage = readFileSync(new URL('public/_headers', import.meta.url), 'utf8').split(/^\/\*$/m)[1]!.split(/^\S/m)[0]!;
  return Object.fromEntries([...everyPage.matchAll(/^ +([\w-]+): (.+)$/gm)].map(([, name, value]) => [name!, value!]));
}

export default defineConfig({
  // Relative asset URLs, so the static build works from any path.
  base: './',
  build: { target: 'es2023' },
  preview: { headers: siteHeaders() },
  test: {
    include: ['tests/**/*.test.ts'],
    // GitHub's machines are slower. This is only how long a test may run, not a limit it checks.
    testTimeout: process.env.CI ? 600_000 : 180_000,
    // Acceptance files are independent; leave some of the machine free.
    maxWorkers: '80%',
    // Node runs these files as they are. Vite's module transform turns imported
    // constants into property lookups, which makes the simulation 2.5x slower.
    experimental: { viteModuleRunner: false },
  },
});
