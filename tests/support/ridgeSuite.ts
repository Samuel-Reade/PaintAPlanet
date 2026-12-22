import { expect, test } from 'vitest';
import { GRID_LEVEL } from '../../src/sim/constants.ts';
import { getGrid } from '../../src/sim/grid.ts';
import { findRidgeSite, raiseRidge, rainfallBySide } from '../../src/sim/scenarios.ts';
import { simulateClimate } from '../../src/sim/simulate.ts';
import { buildElevation } from '../../src/sim/terrain.ts';
import { DEFAULT_SETTINGS } from '../../src/sim/world.ts';
import { BELTS, continentRainfall, type Belt } from './continentRidge.ts';
import { mean, range, record, seeds } from './record.ts';

/**
 * Seeds run in blocks of ten at the same time. The spec asks for 18 of 20;
 * asking each block for 9 of 10 is the same bar or slightly higher.
 */
const REQUIRED_PER_BLOCK = 9;

/** Tests 1 and 2 on the standard continent, which share the same ridge run. */
export function continentRidgeSuite(belt: Belt, from: number, to: number): void {
  test(`a ridge across the ${belt} dries the downwind side, and spin swaps it (seeds ${from} to ${to})`, () => {
    const block = seeds(from, to);
    const downwindIsEast = BELTS[belt].downwind === 'east';
    // Rain on the side that is downwind for an Earth-like spin, over the other.
    const ratio = (seed: number, ridge: boolean, spin: 1 | -1): number => {
      const { west, east } = continentRainfall(belt, seed, ridge, spin);
      return downwindIsEast ? east / west : west / east;
    };
    const flat = block.map((seed) => ratio(seed, false, 1));
    const ridge = block.map((seed) => ratio(seed, true, 1));
    const reversed = block.map((seed) => ratio(seed, true, -1));

    const halved = ridge.filter((r) => r <= 0.5).length;
    const id = `${belt}-${String(from).padStart(2, '0')}`;
    record(`1-rain-shadow-${id}`, {
      test: 1,
      title: `Rain shadow, ${belt}, seeds ${from} to ${to}`,
      target: `downwind rain at most 0.5 of upwind in ${REQUIRED_PER_BLOCK} of 10 seeds`,
      measured: `${halved} of 10; ratio ${range(ridge)}, mean ${mean(ridge).toFixed(2)} `
        + `(same land without the ridge: mean ${mean(flat).toFixed(2)})`,
      passed: halved >= REQUIRED_PER_BLOCK,
    });

    const swapped = block.filter((_, i) => ridge[i]! < 1 && reversed[i]! > 1).length;
    const decisive = block.filter((_, i) => ridge[i]! <= 0.5 && reversed[i]! >= 2).length;
    record(`2-spin-${id}`, {
      test: 2,
      title: `Spin reversal, ${belt}, seeds ${from} to ${to}`,
      target: `wet and dry sides swap in every seed, at least 2 to 1 each way in ${REQUIRED_PER_BLOCK} of 10`,
      measured: `${swapped} of 10 swap, ${decisive} of 10 at least 2 to 1 both ways; `
        + `ratio ${range(ridge)} becomes ${range(reversed)}`,
      passed: swapped === block.length && decisive >= REQUIRED_PER_BLOCK,
    });

    expect(halved).toBeGreaterThanOrEqual(REQUIRED_PER_BLOCK);
    // Guards against passing only because rain always fades inland.
    expect(Math.max(...ridge)).toBeLessThan(Math.min(...flat));
    expect(swapped).toBe(block.length);
    expect(decisive).toBeGreaterThanOrEqual(REQUIRED_PER_BLOCK);
  });
}

/**
 * Beyond the spec: the same question on generated planets, which is what a
 * visitor sees. The site is picked from the map alone, never from the result.
 */
export function generatedRidgeSuite(from: number, to: number): void {
  test(`a ridge on generated planets dries the downwind side (seeds ${from} to ${to})`, () => {
    const grid = getGrid(GRID_LEVEL.full);
    const before: number[] = [], after: number[] = [];
    for (const seed of seeds(from, to)) {
      const elevation = buildElevation(grid, { seed, strokes: [] });
      const plain = simulateClimate(grid, elevation, DEFAULT_SETTINGS);
      const site = findRidgeSite(grid, plain.ocean, DEFAULT_SETTINGS.spin);
      raiseRidge(grid, elevation, site, 1500);
      const ridged = simulateClimate(grid, elevation, DEFAULT_SETTINGS);
      const a = rainfallBySide(grid, plain, site, 1500, 1500);
      const b = rainfallBySide(grid, ridged, site, 1500, 1500);
      before.push(a.ahead / a.behind);
      after.push(b.ahead / b.behind);
    }
    const halved = after.filter((r) => r <= 0.5).length;
    record(`1-rain-shadow-generated-${String(from).padStart(2, '0')}`, {
      test: 1,
      title: `Rain shadow, generated planets, seeds ${from} to ${to} (beyond spec)`,
      target: `downwind rain at most 0.5 of upwind within 1,500 km in ${REQUIRED_PER_BLOCK} of 10 seeds`,
      measured: `${halved} of 10; ratio ${range(after)}, mean ${mean(after).toFixed(2)} `
        + `(before the ridge: ${range(before)})`,
      passed: halved >= REQUIRED_PER_BLOCK,
    });
    expect(halved).toBeGreaterThanOrEqual(REQUIRED_PER_BLOCK);
  });
}
