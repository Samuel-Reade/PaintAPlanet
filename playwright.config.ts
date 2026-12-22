import { defineConfig, devices } from '@playwright/test';

const PORT = 5198;

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results/playwright',
  fullyParallel: true,
  // GitHub's machines have fewer cores and slower graphics, so tests get longer to finish there.
  // This does not touch any limit the tests check.
  workers: process.env.CI ? 2 : 4,
  timeout: process.env.CI ? 600_000 : 90_000,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://localhost:${PORT}/`,
    viewport: { width: 1280, height: 800 },
    // Use the real graphics chip on macOS instead of software rendering.
    launchOptions: { args: process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu'] : [] },
  },
  projects: [
    { name: 'behaviour', testIgnore: /speed/ },
    // Timing needs the machine to itself, so it never shares a run.
    { name: 'speed', testMatch: /speed/, fullyParallel: false, workers: 1 },
  ],
  webServer: {
    // The e2e mode is the production build plus a read-only window.planet.
    command: `npx vite build --mode e2e --outDir test-results/site --emptyOutDir && npx vite preview --outDir test-results/site --port ${PORT} --strictPort`,
    port: PORT,
    reuseExistingServer: false,
  },
});
