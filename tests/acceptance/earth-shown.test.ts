import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { checkRegion } from '../../src/earth/check.ts';
import { EARTH_LEVELS, readEarth } from '../../src/earth/earth.ts';
import { REGIONS } from '../../src/earth/regions.ts';
import { BIOME } from '../../src/sim/biomes.ts';
import { getGrid, nearestCell, type Grid } from '../../src/sim/grid.ts';
import { NOT_OBSERVED, type Calibration, type Observed } from '../../src/sim/observed.ts';
import { calibrationSteps, climateSteps, type Climate } from '../../src/sim/simulate.ts';
import { finish } from '../../src/sim/steps.ts';
import { DEFAULT_SETTINGS, type WorldSettings } from '../../src/sim/world.ts';
import { record } from '../support/record.ts';

/** Mean flow near the mouth, m³/s, rounded from published figures. */
const RIVERS = [
  { name: 'Amazon', lat: -2, lon: -54, m3s: 175_000 }, { name: 'Congo', lat: -5, lon: 14, m3s: 41_000 },
  { name: 'Orinoco', lat: 8.5, lon: -62, m3s: 36_000 }, { name: 'Yangtze', lat: 31, lon: 118, m3s: 30_000 },
  { name: 'Mississippi', lat: 31, lon: -91, m3s: 17_500 }, { name: 'Yenisei', lat: 68, lon: 87, m3s: 19_600 },
  { name: 'Lena', lat: 70, lon: 127, m3s: 17_000 }, { name: 'Ob', lat: 65, lon: 66, m3s: 12_500 },
  { name: 'Mekong', lat: 12, lon: 106, m3s: 15_000 }, { name: 'Volga', lat: 47, lon: 47, m3s: 8000 },
  { name: 'Danube', lat: 45, lon: 28.5, m3s: 6500 }, { name: 'Mackenzie', lat: 67, lon: -134, m3s: 9900 },
  { name: 'Nile', lat: 19, lon: 32, m3s: 2800 }, { name: 'Zambezi', lat: -17.5, lon: 35.5, m3s: 3400 },
];
const SEAS = { 'Black Sea': [43, 34], 'Red Sea': [20, 38.5], Baltic: [57.5, 19.5], 'Persian Gulf': [27, 51], Mediterranean: [35, 18] } as const;
const LAKES = { Caspian: [42, 50.5], Superior: [47.7, -88], Victoria: [-1, 33] } as const;
/** Hollows that the coarse grid used to fill with water. */
const DRY = { Congo: [-1, 19], Hungary: [47, 20], Amazon: [-3, -62], Sahara: [23, 10], Kazakhstan: [48, 60] } as const;

function vector(lat: number, lon: number): [number, number, number] {
  const a = (lat * Math.PI) / 180, o = (lon * Math.PI) / 180;
  return [Math.cos(a) * Math.sin(o), Math.sin(a), Math.cos(a) * Math.cos(o)];
}

function load(level: number): { grid: Grid; earth: Observed; calibration: Calibration } {
  const grid = getGrid(level), { buffer, byteOffset, length } = readFileSync(new URL('../../src/earth/earth.bin', import.meta.url));
  const earth = readEarth(buffer.slice(byteOffset, byteOffset + length) as ArrayBuffer, grid);
  return { grid, earth, calibration: finish(calibrationSteps(grid, undefined, earth, true)) };
}

function flowNear(grid: Grid, climate: Climate, lat: number, lon: number): number {
  const [x, y, z] = vector(lat, lon), near = Math.cos(300 / 6371);
  let most = 0;
  for (let i = 0; i < grid.cellCount; i++) {
    const dot = grid.centers[3 * i]! * x + grid.centers[3 * i + 1]! * y + grid.centers[3 * i + 2]! * z;
    if (dot > near && !climate.ocean[i]) most = Math.max(most, climate.hydrology.dischargeM3S[i]!);
  }
  return most;
}

test.each(EARTH_LEVELS)('the Earth on show is the measured one, grid %i', (level) => {
  const { grid, earth, calibration } = load(level);
  const run = (change: Partial<WorldSettings> = {}, ground = earth.elevationM): Climate =>
    finish(climateSteps(grid, ground, { ...DEFAULT_SETTINGS, ...change }, undefined, calibration));
  const climate = run(), at = (lat: number, lon: number): number => climate.biome[nearestCell(grid, ...vector(lat, lon))]!;

  let known = 0, right = 0, rainError = 0, warmthError = 0;
  for (let i = 0; i < grid.cellCount; i++) {
    rainError = Math.max(rainError, Math.abs(climate.moisture.rainfallMm[i]! - earth.rainfallMm[i]!));
    warmthError = Math.max(warmthError, Math.abs(climate.temperatureC[i]! - earth.temperatureC[i]!));
    if (earth.biome[i] === NOT_OBSERVED) continue;
    known++;
    if (climate.biome[i] === earth.biome[i]) right++;
  }
  expect(rainError).toBeLessThan(0.1);
  expect(warmthError).toBeLessThan(0.001);
  const hits = REGIONS.map((region) => checkRegion(grid, climate, region)).filter(({ hit }) => hit).length;
  const flows = RIVERS.map((river) => ({ ...river, ratio: flowNear(grid, climate, river.lat, river.lon) / river.m3s }));
  const close = flows.filter(({ ratio }) => ratio > 0.5 && ratio < 2);
  const off = flows.filter((flow) => !close.includes(flow)).map(({ name, ratio }) => `${name} ${ratio.toFixed(1)} times`);
  record(`earth-shown-${level}`, {
    test: 11.5,
    label: 'Earth',
    title: `Earth as it is shown, ${grid.cellCount.toLocaleString('en')} cells`,
    target: 'measured biome on 99% of land, all 12 regions right, at least 10 of 14 great rivers within a factor of 2',
    measured: `${((100 * right) / known).toFixed(1)}% of ${known} land cells, ${hits} of 12 regions, ${close.length} of ${flows.length} rivers`
      + `${off.length > 0 ? `; off: ${off.join(', ')}` : ''}`,
    passed: right >= 0.99 * known && hits === 12 && close.length >= 10,
  });
  expect(right / known).toBeGreaterThanOrEqual(0.99);
  expect(hits).toBe(12);
  expect(close.length).toBeGreaterThanOrEqual(10);

  for (const [lat, lon] of Object.values(SEAS)) expect(at(lat, lon)).toBe(BIOME.ocean);
  for (const [lat, lon] of Object.values(LAKES)) expect(at(lat, lon)).toBe(BIOME.lake);
  for (const [lat, lon] of Object.values(DRY)) expect(at(lat, lon)).not.toBe(BIOME.lake);

  // Edits still matter. Warmth melts ice, and without the Andes their rain shadow is gone.
  const ice = (c: Climate): number => c.biome.filter((b) => b === BIOME.ice || b === BIOME.seaIce).length;
  const amounts = [-10, -5, 0, 5, 10].map((warmthC) => ice(run({ warmthC })));
  expect(amounts).toEqual(amounts.toSorted((a, b) => b - a));
  const isAndes = (i: number): boolean => {
    const lat = (grid.latitude[i]! * 180) / Math.PI, lon = (Math.atan2(grid.centers[3 * i]!, grid.centers[3 * i + 2]!) * 180) / Math.PI;
    return lat < -36 && lat > -55 && lon > -76 && lon < -68;
  };
  const flat = run({}, earth.elevationM.map((h, i) => (isAndes(i) ? Math.min(h, 200) : h)));
  const steppe = REGIONS.find(({ name }) => name === 'Patagonian steppe')!;
  expect(checkRegion(grid, flat, steppe).rainfallMm).toBeGreaterThan(1.3 * checkRegion(grid, climate, steppe).rainfallMm);
});
