import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { checkRegion, type RegionResult } from '../../src/earth/check.ts';
import { readEarth } from '../../src/earth/earth.ts';
import { EARTH_TARGET, REGIONS } from '../../src/earth/regions.ts';
import { GRID_LEVEL } from '../../src/sim/constants.ts';
import { getGrid } from '../../src/sim/grid.ts';
import { simulateClimate } from '../../src/sim/simulate.ts';
import { DEFAULT_SETTINGS } from '../../src/sim/world.ts';
import { record } from '../support/record.ts';

const file = (path: string): Buffer => readFileSync(new URL(`../../${path}`, import.meta.url));

function runEarth(level: number): RegionResult[] {
  const grid = getGrid(level), data = file('src/earth/earth.bin');
  const { elevationM } = readEarth(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer, grid);
  const climate = simulateClimate(grid, elevationM, DEFAULT_SETTINGS);
  return REGIONS.map((region) => checkRegion(grid, climate, region));
}

test('the unchanged simulation on real terrain gets most famous climates right', () => {
  const results = runEarth(GRID_LEVEL.full), onPhones = runEarth(GRID_LEVEL.coarse);
  const hits = results.filter((r) => r.hit).length;
  const missed = results.filter((r) => !r.hit)
    .map((r) => `${r.region.name} came out ${r.simulated} (${r.rainfallMm.toFixed(0)} mm, really ${r.region.observedMm})`);
  console.table(results.map(({ region, cells, rainfallMm, aridity, simulated, hit }) => ({
    region: region.name, expected: region.expected, simulated, hit, 'rain mm': Math.round(rainfallMm),
    'observed mm': region.observedMm, aridity: aridity.toFixed(2), cells,
  })));
  record('earth', {
    test: 11,
    label: 'Earth',
    title: 'Earth check',
    target: `at least ${EARTH_TARGET} of ${REGIONS.length} well-known regions wet or dry as predicted before the run`,
    measured: `${hits} of ${REGIONS.length} (${onPhones.filter((r) => r.hit).length} on the phone grid); missed: ${missed.join('; ')}`,
    passed: hits >= EARTH_TARGET,
  });
  expect(results).toHaveLength(12);
  expect(Math.min(...results.map((r) => r.cells))).toBeGreaterThan(10);
  expect(hits).toBeGreaterThanOrEqual(EARTH_TARGET);
  // The lab view quotes this score, so the two may not drift apart.
  expect(file('index.html').toString()).toContain(`it gets ${hits} of ${REGIONS.length} famous`);
});
