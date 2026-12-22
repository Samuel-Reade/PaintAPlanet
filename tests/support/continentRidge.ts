import { GRID_LEVEL } from '../../src/sim/constants.ts';
import { getGrid } from '../../src/sim/grid.ts';
import { eastwardFrame, raiseRidge, rainfallBySide, testContinent } from '../../src/sim/scenarios.ts';
import { simulateClimate } from '../../src/sim/simulate.ts';
import { DEFAULT_SETTINGS, type Spin } from '../../src/sim/world.ts';

/** Wind belts under test. `downwind` is the dry side on an Earth-like spin. */
export const BELTS = {
  westerlies: { latitudeDeg: 45, downwind: 'east' },
  trades: { latitudeDeg: 15, downwind: 'west' },
} as const;

export type Belt = keyof typeof BELTS;

/**
 * Mean rainfall on all land west and east of the continent's midline, mm/yr.
 * Nothing is left out: both slopes of the ridge count toward their side.
 */
export function continentRainfall(belt: Belt, seed: number, ridge: boolean, spin: Spin): { west: number; east: number } {
  const grid = getGrid(GRID_LEVEL.full);
  const frame = eastwardFrame(BELTS[belt].latitudeDeg);
  const elevation = testContinent(grid, seed, BELTS[belt].latitudeDeg);
  if (ridge) raiseRidge(grid, elevation, frame, 1900);
  const climate = simulateClimate(grid, elevation, { ...DEFAULT_SETTINGS, spin });
  const sides = rainfallBySide(grid, climate, frame, Infinity, Infinity);
  return { west: sides.behind, east: sides.ahead };
}
