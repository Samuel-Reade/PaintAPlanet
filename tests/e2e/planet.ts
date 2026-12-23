import { expect, type Page } from '@playwright/test';
import type { Session } from '../../src/app/session.ts';
import type { DetailGovernor } from '../../src/render/detail.ts';
import type { Globe } from '../../src/render/globe.ts';
import type { Grid } from '../../src/sim/grid.ts';
import type { Climate } from '../../src/sim/simulate.ts';
import { linkTo } from '../../src/share/link.ts';
import { DEFAULT_SETTINGS } from '../../src/sim/world.ts';

declare global {
  interface Window {
    /** Present only in builds made with --mode e2e. */
    planet: { grid: Grid; session: Session; globe: Globe; governor: DetailGovernor; climate: Climate | undefined; faceMainland: () => void };
  }
}

/** Generated land with a living climate. Its largest continent starts out green. */
export const CONTINENT = linkTo({ seed: 53, settings: DEFAULT_SETTINGS, strokes: [] }, '/')!;
/** The page as a new visitor gets it: open sea and a steady climate. */
export const BLANK = '/';

/** Opens the page and fails the test on any script error. */
export async function openPlanet(page: Page, address: typeof CONTINENT | typeof BLANK = CONTINENT): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(address);
  await settled(page);
  // Stops the idle turning, so that a screen position always means the same place.
  await page.evaluate(() => window.planet.faceMainland());
  // The camera moves when the next frame is drawn.
  await frameDrawn(page);
  return errors;
}

/** Opens the natural view. The map stays on screen until the graphics chip is ready for it. */
export async function showNatural(page: Page): Promise<void> {
  await page.locator('#layer label', { hasText: 'Natural' }).click();
  await expect.poll(() => page.evaluate(() => window.planet.globe.isNatural), { timeout: 20_000 }).toBe(true);
}

/**
 * Keeps the resolution as it is. A slow machine would otherwise lower it partway,
 * and then the same pixels show another part of the planet.
 */
export async function holdDetail(page: Page): Promise<void> {
  await page.evaluate(() => { window.planet.governor.frame = () => {}; });
}

/** Waits until at least one whole frame has been drawn. */
export async function frameDrawn(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** Picks one of the six tools in the tray. */
export async function choose(page: Page, tool: 'land' | 'water' | 'river' | 'raise' | 'lower' | 'smooth'): Promise<void> {
  await page.locator(`#tools label[data-tool="${tool}"]`).click();
}

export async function settled(page: Page): Promise<void> {
  // A frame first, so a change made just now has reached the scheduler.
  await frameDrawn(page);
  await expect(page.locator('html')).toHaveAttribute('data-climate', 'settled', { timeout: 15_000 });
}

export interface PlanetState {
  strokes: number;
  points: number;
  /** Changes whenever any height changes. */
  ground: number;
  camera: [number, number, number];
}

export function readState(page: Page): Promise<PlanetState> {
  return page.evaluate(() => {
    const { session, globe } = window.planet;
    let ground = 0;
    for (const h of session.elevationM) ground = (Math.imul(ground, 31) + Math.round(h * 64)) | 0;
    const { strokes } = session.world;
    return {
      strokes: strokes.length, points: strokes.reduce((sum, s) => sum + s.points.length / 2, 0),
      ground, camera: globe.orbit.center,
    };
  });
}
