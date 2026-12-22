import { WIND } from './constants.ts';
import { coverPlanet, type Cover } from './cover.ts';
import { emptyDrawing, type Drawing } from './drawing.ts';
import { smoothField } from './fields.ts';
import { RING, type Grid } from './grid.ts';
import { computeHydrology, drawnHydrology, type Hydrology } from './hydrology.ts';
import { moistureSteps, type Moisture } from './moisture.ts';
import { findOcean } from './ocean.ts';
import { steadyMoisture } from './steady.ts';
import { finish, type Steps } from './steps.ts';
import { computeTemperature } from './temperature.ts';
import { buildLand } from './terrain.ts';
import { computeWind, type Wind } from './wind.ts';
import type { World, WorldSettings } from './world.ts';

export interface Climate extends Cover {
  /** Height above sea level, m; negative under water. */
  readonly heightM: Float32Array;
  /** 1 for open sea, 0 for land. */
  readonly ocean: Uint8Array;
  readonly temperatureC: Float32Array;
  readonly wind: Wind;
  readonly moisture: Moisture;
  readonly hydrology: Hydrology;
  /** Whether wind and rain responded to the terrain. See WorldSettings. */
  readonly living: boolean;
}

/** Runs every step for a seeded world. Pure: same input, same output. */
export function simulateWorld(grid: Grid, world: World): Climate {
  const { elevationM, drawing } = buildLand(grid, world);
  return simulateClimate(grid, elevationM, world.settings, drawing);
}

/** Steps 2 to 7 for any terrain, given in metres. */
export function simulateClimate(
  grid: Grid, elevationM: Float32Array, settings: WorldSettings, drawing?: Drawing,
): Climate {
  return finish(climateSteps(grid, elevationM, settings, drawing));
}

/** The full pass: every step on the same grid. */
export function* climateSteps(
  grid: Grid, elevationM: Float32Array, settings: WorldSettings, drawing = emptyDrawing(grid.cellCount),
): Steps<Climate> {
  const ground = readGround(grid, elevationM, settings, drawing.paint);
  const moisture = settings.living
    ? yield* moistureSteps(grid, ground.heightM, ground.ocean, ground.temperatureC, ground.wind)
    : steadyMoisture(grid, ground.temperatureC);
  return settle(grid, ground, moisture, settings, drawing);
}

/** Rainfall for one world from both passes, which shows where the quick one is off, mm per year. */
export interface RainRecord {
  readonly rough: Float32Array;
  readonly full: Float32Array;
}

export interface Preview {
  readonly climate: Climate;
  /** The rain as the quick pass has it, before any correction. */
  readonly roughRainMm: Float32Array;
}

/**
 * The quick pass used while sculpting. Air moves on a coarser grid, which is
 * where nearly all the time goes. Coastlines, temperature, rivers and biomes
 * still use the full grid, so the picture stays sharp and close to final.
 *
 * The coarse air rains a little differently everywhere, enough to change 7% of
 * all biomes. So once a full pass has run, its difference from the quick pass is
 * kept, and only the changes since then come from the coarse air.
 */
export function* previewSteps(
  grid: Grid, coarse: Grid, elevationM: Float32Array, settings: WorldSettings,
  drawing = emptyDrawing(grid.cellCount), last?: RainRecord,
): Steps<Preview> {
  // Coarse cells are the first cells of the finer grid.
  const roughPaint = drawing.paint.subarray(0, coarse.cellCount);
  const rough = readGround(coarse, averageDown(grid, coarse, elevationM), settings, roughPaint);
  const air = yield* moistureSteps(coarse, rough.heightM, rough.ocean, rough.temperatureC, rough.wind);
  const roughRainMm = Float32Array.from(spreadUp(grid, coarse, air.rainfallMm));
  const moisture: Moisture = {
    rainfallMm: last ? correctRain(roughRainMm, last) : roughRainMm.slice(),
    vapourMm: spreadUp(grid, coarse, air.vapourMm),
    upliftMmS: Float32Array.from(spreadUp(grid, coarse, air.upliftMmS)),
    budget: air.budget,
  };
  const climate = settle(grid, readGround(grid, elevationM, settings, drawing.paint), moisture, settings, drawing);
  return { climate, roughRainMm };
}

/**
 * Adds back what the quick pass got wrong last time. Where the rain has changed
 * a lot since, the old error says little, so it counts for less. Never negative.
 */
function correctRain(rough: Float32Array, last: RainRecord): Float32Array {
  return rough.map((now, i) => {
    const before = last.rough[i]!, most = Math.max(now, before);
    return most === 0 ? 0 : now + ((last.full[i]! - before) * Math.min(now, before)) / most;
  });
}

type Ground = Pick<Climate, 'heightM' | 'ocean' | 'temperatureC' | 'wind'>;

/** Steps 2 to 4, which depend only on terrain and settings. */
function readGround(grid: Grid, elevationM: Float32Array, settings: WorldSettings, paint: Uint8Array): Ground {
  const { heightM, ocean } = findShore(grid, elevationM, settings, paint);
  const temperatureC = computeTemperature(grid, heightM, ocean, settings.warmthC, settings.living);
  const smoothHeightM = smoothField(grid, heightM.map((h) => Math.max(0, h)), WIND.terrainSmoothingKm);
  return { heightM, ocean, temperatureC, wind: computeWind(grid, smoothHeightM, settings.spin) };
}

/** Step 2: heights above the sea, and which cells are sea. */
export function findShore(
  grid: Grid, elevationM: Float32Array, { seaLevelM, living }: WorldSettings, paint: Uint8Array,
): Pick<Climate, 'heightM' | 'ocean'> {
  const heightM = elevationM.map((e) => e - seaLevelM);
  // Whether a hollow joins the sea can depend on land far away, so it only counts in a living climate.
  return { heightM, ocean: living ? findOcean(grid, heightM, paint) : Uint8Array.from(heightM, (h) => Number(h < 0)) };
}

/** Steps 6 and 7, once rainfall is known. */
function settle(grid: Grid, ground: Ground, moisture: Moisture, { living }: WorldSettings, drawing: Drawing): Climate {
  const { heightM, ocean, temperatureC } = ground;
  const hydrology = living
    ? computeHydrology(grid, heightM, ocean, temperatureC, moisture.rainfallMm, drawing)
    : drawnHydrology(grid, heightM, ocean, drawing);
  const cover = coverPlanet(ocean, hydrology.lake, temperatureC, moisture.rainfallMm, drawing.paint, living);
  return { ...ground, ...cover, moisture, hydrology, living };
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
