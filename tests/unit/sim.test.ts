import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { BIOME, landBiome } from '../../src/sim/biomes.ts';
import { CellQueue } from '../../src/sim/cellQueue.ts';
import { PLANET_RADIUS_KM, TEMPERATURE } from '../../src/sim/constants.ts';
import { gradient, smoothField } from '../../src/sim/fields.ts';
import { getGrid, nearestCell, RING, ringSize } from '../../src/sim/grid.ts';
import { computeHydrology, LAKE } from '../../src/sim/hydrology.ts';
import { createRandom } from '../../src/sim/noise.ts';
import { findOcean } from '../../src/sim/ocean.ts';
import { distanceToPath, eastwardFrame, toLocal } from '../../src/sim/scenarios.ts';
import { computeTemperature } from '../../src/sim/temperature.ts';
import { actualEvaporation, potentialEvaporation } from '../../src/sim/waterBalance.ts';
import { prevailingWind } from '../../src/sim/wind.ts';

const grid = getGrid(4);

/** Fills a field by distance (km) from a point on the equator. */
function radial(value: (km: number) => number): Float32Array {
  return Float32Array.from({ length: grid.cellCount }, (_, i) =>
    value(PLANET_RADIUS_KM * Math.acos(Math.min(1, grid.centers[3 * i + 2]!))));
}

describe('grid', () => {
  test('has the expected cells and exactly twelve pentagons', () => {
    expect(grid.cellCount).toBe(10 * 4 ** 4 + 2);
    let pentagons = 0;
    for (let i = 0; i < grid.cellCount; i++) if (ringSize(grid.neighbors, i) === 5) pentagons++;
    expect(pentagons).toBe(12);
  });

  test('covers the sphere with near-equal cells', () => {
    expect(grid.totalAreaKm2 / (4 * Math.PI * PLANET_RADIUS_KM ** 2)).toBeCloseTo(1, 9);
    expect(Math.max(...grid.areaKm2) / Math.min(...grid.areaKm2)).toBeLessThan(1.5);
  });

  test('neighbours agree with each other', () => {
    for (let i = 0; i < grid.cellCount; i++) {
      for (let k = 0; k < ringSize(grid.neighbors, i); k++) {
        const j = grid.neighbors[RING * i + k]!;
        expect(grid.neighbors.subarray(RING * j, RING * j + RING)).toContain(i);
      }
    }
  });

  test('keeps coarse cells as the first cells of the finer level', () => {
    const fine = getGrid(5);
    expect(fine.centers.subarray(0, grid.centers.length)).toEqual(grid.centers);
  });

  test('finds the nearest cell from any starting point', () => {
    const random = createRandom(3);
    for (let n = 0; n < 50; n++) {
      const cell = Math.floor(random() * grid.cellCount);
      const [x, y, z] = grid.centers.subarray(3 * cell, 3 * cell + 3);
      expect(nearestCell(grid, x!, y!, z!, Math.floor(random() * grid.cellCount))).toBe(cell);
    }
  });
});

describe('fields', () => {
  test('smoothing leaves a constant alone and lowers a peak', () => {
    const flat = smoothField(grid, new Float32Array(grid.cellCount).fill(5), 800);
    expect(Math.max(...flat)).toBeCloseTo(5, 9);
    const peak = radial((km) => (km < 600 ? 1000 : 0));
    expect(Math.max(...smoothField(grid, peak, 800))).toBeLessThan(700);
  });

  test('gradient measures a known slope, better on finer grids', () => {
    // The slope of y is the spin axis flattened onto the surface.
    const errors = (level: number): { mean: number; worst: number } => {
      const g = getGrid(level);
      const slope = gradient(g, Float64Array.from({ length: g.cellCount }, (_, i) => g.centers[3 * i + 1]!));
      let sum = 0, worst = 0;
      for (let i = 0; i < g.cellCount; i++) {
        const [x, y, z] = g.centers.subarray(3 * i, 3 * i + 3) as unknown as [number, number, number];
        const error = Math.hypot(
          slope[3 * i]! * PLANET_RADIUS_KM + y * x,
          slope[3 * i + 1]! * PLANET_RADIUS_KM - (1 - y * y),
          slope[3 * i + 2]! * PLANET_RADIUS_KM + y * z,
        );
        sum += error;
        worst = Math.max(worst, error);
      }
      return { mean: sum / g.cellCount, worst };
    };
    const coarse = errors(4), fine = errors(5);
    expect(coarse.mean).toBeLessThan(0.005);
    expect(fine.mean).toBeLessThan(coarse.mean / 2.5);
    // A few cells beside irregular neighbours stay about 6% off at any level.
    expect(fine.worst).toBeLessThan(0.07);
  });
});

describe('terrain', () => {
  test('distance to a path is measured to its nearest point, ends included', () => {
    const path = [1, 0, 0, 0, 0, 1];
    expect(distanceToPath(path, Math.SQRT1_2, 0, Math.SQRT1_2)).toBeCloseTo(0, 6);
    expect(distanceToPath(path, 0, 1, 0)).toBeCloseTo(Math.PI / 2, 6);
    expect(distanceToPath(path, 0, 0, -1)).toBeCloseTo(Math.PI / 2, 6);
  });
});

describe('ocean', () => {
  test('a low basin with no way to the sea is land', () => {
    const height = radial((km) => (km < 500 ? -200 : km < 3500 ? 500 : -3000));
    const ocean = findOcean(grid, height);
    expect(ocean[nearestCell(grid, 0, 0, 1)]).toBe(0);
    expect(ocean[nearestCell(grid, 0, 0, -1)]).toBe(1);
  });

  test('a ring of land does not turn a large sea into a basin', () => {
    const height = radial((km) => (km < 6000 ? -3000 : km < 7500 ? 500 : -3000));
    const ocean = findOcean(grid, height);
    expect(ocean[nearestCell(grid, 0, 0, 1)]).toBe(1);
    expect(ocean[nearestCell(grid, 0, 0, -1)]).toBe(1);
  });
});

test('temperature falls with height at the lapse rate', () => {
  const ocean = new Uint8Array(grid.cellCount);
  const low = computeTemperature(grid, new Float32Array(grid.cellCount), ocean, 0);
  const high = computeTemperature(grid, new Float32Array(grid.cellCount).fill(2000), ocean, 0);
  expect(low[0]! - high[0]!).toBeCloseTo(2 * TEMPERATURE.lapseRateCPerKm, 4);
});

test('reversing spin reverses only the east-west part of the wind', () => {
  for (const latitude of [-50, -15, 10, 45, 75]) {
    const frame = eastwardFrame(latitude);
    const along = (spin: 1 | -1): { ahead: number; left: number } => {
      const [vx, vy, vz] = prevailingWind(...frame.origin, spin);
      const dot = (v: readonly [number, number, number]): number => v[0] * vx + v[1] * vy + v[2] * vz;
      return { ahead: dot(frame.ahead), left: dot(frame.left) };
    };
    expect(along(-1).ahead).toBeCloseTo(-along(1).ahead, 9);
    expect(along(-1).left).toBeCloseTo(along(1).left, 9);
  }
  expect(toLocal(eastwardFrame(0), 0, 0, -1)).toBeNull();
});

test('ground never returns more water than it receives or could evaporate', () => {
  for (const rain of [0, 50, 500, 5000]) {
    for (const t of [-20, 0, 10, 35]) {
      const back = actualEvaporation(rain, potentialEvaporation(t));
      expect(back).toBeGreaterThanOrEqual(0);
      expect(back).toBeLessThanOrEqual(Math.min(rain, potentialEvaporation(t)) + 1e-9);
    }
  }
});

describe('hydrology', () => {
  // An island with a deep crater in the middle.
  const height = radial((km) => (km < 1200 ? 200 : km < 2500 ? 1500 : km < 4500 ? 400 : -3000));
  const crater = nearestCell(grid, 0, 0, 1);
  const run = (temperature: number, rain: number) => computeHydrology(
    grid, height, findOcean(grid, height),
    new Float32Array(grid.cellCount).fill(temperature), new Float32Array(grid.cellCount).fill(rain),
  );

  test('a wet crater fills to the brim and spills over', () => {
    const wet = run(10, 2500);
    expect(wet.lake[crater]).toBe(LAKE.open);
    expect(wet.surfaceM[crater]).toBe(1500);
    expect(wet.downstream[crater]).toBeGreaterThanOrEqual(0);
  });

  test('a dry crater keeps its water below the brim and ends the river', () => {
    const dry = run(28, 60);
    expect(dry.surfaceM[crater]).toBeLessThan(1500);
    let cell = crater;
    for (let hop = 0; hop < 100 && dry.downstream[cell]! >= 0; hop++) cell = dry.downstream[cell]!;
    expect([LAKE.closed, LAKE.pan]).toContain(dry.lake[cell]);
    expect(height[cell]).toBe(200);
  });
});

test('the cell queue returns heights in order, ties in insertion order', () => {
  const random = createRandom(9);
  const heights = Array.from({ length: 500 }, () => Math.floor(random() * 40));
  const queue = new CellQueue(heights.length);
  heights.forEach((h, cell) => queue.push(cell, h));
  const out: number[] = [];
  while (queue.length > 0) out.push(queue.pop());
  const expected = heights.map((_, cell) => cell).sort((a, b) => heights[a]! - heights[b]! || a - b);
  expect(out).toEqual(expected);
});

test('biomes follow temperature and rainfall', () => {
  expect(landBiome(-20, 300)).toBe(BIOME.ice);
  expect(landBiome(-5, 300)).toBe(BIOME.tundra);
  expect(landBiome(2, 600)).toBe(BIOME.borealForest);
  expect(landBiome(12, 1000)).toBe(BIOME.temperateForest);
  expect(landBiome(12, 250)).toBe(BIOME.grassland);
  expect(landBiome(12, 60)).toBe(BIOME.desert);
  expect(landBiome(26, 100)).toBe(BIOME.desert);
  expect(landBiome(26, 1000)).toBe(BIOME.savanna);
  expect(landBiome(26, 2500)).toBe(BIOME.rainforest);
});

test('the simulation imports nothing from outside itself', () => {
  const folder = new URL('../../src/sim/', import.meta.url);
  for (const name of readdirSync(folder)) {
    const source = readFileSync(new URL(name, folder), 'utf8');
    for (const [, target] of source.matchAll(/from '([^']+)'/g)) expect(target).toMatch(/^\.\/[A-Za-z]+\.ts$/);
  }
});
