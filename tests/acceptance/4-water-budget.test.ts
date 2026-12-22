import { expect, test } from 'vitest';
import { DAYS_PER_YEAR, GRID_LEVEL } from '../../src/sim/constants.ts';
import { getGrid } from '../../src/sim/grid.ts';
import { simulateWorld } from '../../src/sim/simulate.ts';
import type { WorldSettings } from '../../src/sim/world.ts';
import { record, seeds } from '../support/record.ts';

const SETTINGS: readonly WorldSettings[] = [
  { seaLevelM: 0, warmthC: 0, spin: 1, living: true },
  { seaLevelM: 0, warmthC: 10, spin: -1, living: true },
  { seaLevelM: 300, warmthC: -10, spin: 1, living: true },
  { seaLevelM: -300, warmthC: 0, spin: -1, living: true },
];

test('evaporation equals rainfall plus water still in the air', () => {
  const grid = getGrid(GRID_LEVEL.full);
  let worstBudget = 0, worstMap = 0, worstSettling = 0;
  for (const seed of seeds(1, 20)) {
    const { moisture } = simulateWorld(grid, { seed, settings: SETTINGS[seed % SETTINGS.length]!, strokes: [] });
    const { evaporated, rained, evaporationPerDay, rainPerDay } = moisture.budget;
    // Sum the published fields here instead of trusting the simulation's totals.
    let airborne = 0, mappedRain = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      airborne += moisture.vapourMm[i]! * grid.areaKm2[i]!;
      mappedRain += (moisture.rainfallMm[i]! / DAYS_PER_YEAR) * grid.areaKm2[i]!;
    }
    worstBudget = Math.max(worstBudget, Math.abs(evaporated - rained - airborne) / evaporated);
    worstMap = Math.max(worstMap, Math.abs(mappedRain - rainPerDay) / rainPerDay);
    worstSettling = Math.max(worstSettling, Math.abs(1 - rainPerDay / evaporationPerDay));
  }
  record('4-water-budget', {
    test: 4,
    title: 'Water budget',
    target: 'evaporation = rainfall + airborne water within 0.1%',
    measured: `worst error ${(100 * worstBudget).toExponential(1)}% over 20 worlds with mixed settings; `
      + `at the end of the run daily rain is within ${(100 * worstSettling).toFixed(2)}% of daily evaporation`,
    passed: worstBudget < 0.001,
  });
  expect(worstBudget).toBeLessThan(0.001);
  expect(worstMap).toBeLessThan(1e-5);
});
