import { classifyBiomes } from './biomes.ts';
import { WIND } from './constants.ts';
import { smoothField } from './fields.ts';
import { RING, type Grid } from './grid.ts';
import { computeHydrology, type Hydrology } from './hydrology.ts';
import { moistureSteps, type Moisture } from './moisture.ts';
import { findOcean } from './ocean.ts';
import { finish, type Steps } from './steps.ts';
import { computeTemperature } from './temperature.ts';
import { buildElevation } from './terrain.ts';
import { computeWind, type Wind } from './wind.ts';
import type { World, WorldSettings } from './world.ts';

export interface Climate {
  /** Height above sea level, m; negative under water. */
  readonly heightM: Float32Array;
  /** 1 for open sea, 0 for land. */
  readonly ocean: Uint8Array;
  readonly temperatureC: Float32Array;
  readonly wind: Wind;
  readonly moisture: Moisture;
  readonly hydrology: Hydrology;
  /** One of the BIOME values per cell. */
  readonly biome: Uint8Array;
}

/** Runs every step for a seeded world. Pure: same input, same output. */
export function simulateWorld(grid: Grid, world: World): Climate {
  return simulateClimate(grid, buildElevation(grid, world), world.settings);
}

/** Steps 2 to 7 for any terrain, given in metres. */
export function simulateClimate(grid: Grid, elevationM: Float32Array, settings: WorldSettings): Climate {
  return finish(climateSteps(grid, elevationM, settings));
}

/** The full pass: every step on the same grid. */
export function* climateSteps(grid: Grid, elevationM: Float32Array, settings: WorldSettings): Steps<Climate> {
  const ground = readGround(grid, elevationM, settings);
  const moisture = yield* moistureSteps(grid, ground.heightM, ground.ocean, ground.temperatureC, ground.wind);
  return settle(grid, ground, moisture);
}

/**
 * The quick pass used while sculpting. Air moves on a coarser grid, which is
 * where nearly all the time goes. Coastlines, temperature, rivers and biomes
 * still use the full grid, so the picture stays sharp and close to final.
 */
export function* previewSteps(
  grid: Grid, coarse: Grid, elevationM: Float32Array, settings: WorldSettings,
): Steps<Climate> {
  const rough = readGround(coarse, averageDown(grid, coarse, elevationM), settings);
  const air = yield* moistureSteps(coarse, rough.heightM, rough.ocean, rough.temperatureC, rough.wind);
  const moisture: Moisture = {
    rainfallMm: Float32Array.from(spreadUp(grid, coarse, air.rainfallMm)),
    vapourMm: spreadUp(grid, coarse, air.vapourMm),
    upliftMmS: Float32Array.from(spreadUp(grid, coarse, air.upliftMmS)),
    budget: air.budget,
  };
  return settle(grid, readGround(grid, elevationM, settings), moisture);
}

type Ground = Pick<Climate, 'heightM' | 'ocean' | 'temperatureC' | 'wind'>;

/** Steps 2 to 4, which depend only on terrain and settings. */
function readGround(grid: Grid, elevationM: Float32Array, settings: WorldSettings): Ground {
  const heightM = elevationM.map((e) => e - settings.seaLevelM);
  const ocean = findOcean(grid, heightM);
  const temperatureC = computeTemperature(grid, heightM, ocean, settings.warmthC);
  const smoothHeightM = smoothField(grid, heightM.map((h) => Math.max(0, h)), WIND.terrainSmoothingKm);
  return { heightM, ocean, temperatureC, wind: computeWind(grid, smoothHeightM, settings.spin) };
}

/** Steps 6 and 7, once rainfall is known. */
function settle(grid: Grid, ground: Ground, moisture: Moisture): Climate {
  const { heightM, ocean, temperatureC } = ground;
  const hydrology = computeHydrology(grid, heightM, ocean, temperatureC, moisture.rainfallMm);
  const biome = classifyBiomes(ocean, hydrology.lake, temperatureC, moisture.rainfallMm);
  return { ...ground, moisture, hydrology, biome };
}

/** Coarse cells are the first cells of the finer grid; blend in their ring. */
export function averageDown(grid: Grid, coarse: Grid, field: Float32Array): Float32Array {
  const out = new Float32Array(coarse.cellCount);
  for (let i = 0; i < coarse.cellCount; i++) {
    let sum = field[i]!, weight = 1;
    for (let k = RING * i; k < RING * i + RING; k++) {
      const j = grid.neighbors[k]!;
      if (j < 0) continue;
      sum += 0.5 * field[j]!;
      weight += 0.5;
    }
    out[i] = sum / weight;
  }
  return out;
}

/** Every added cell sits halfway between two coarse ones, so average those. */
function spreadUp(grid: Grid, coarse: Grid, field: ArrayLike<number>): Float64Array {
  const out = new Float64Array(grid.cellCount);
  for (let i = 0; i < grid.cellCount; i++) {
    if (i < coarse.cellCount) {
      out[i] = field[i]!;
      continue;
    }
    let sum = 0;
    for (let k = RING * i; k < RING * i + RING; k++) {
      const j = grid.neighbors[k]!;
      if (j >= 0 && j < coarse.cellCount) sum += field[j]!;
    }
    out[i] = sum / 2;
  }
  return out;
}
