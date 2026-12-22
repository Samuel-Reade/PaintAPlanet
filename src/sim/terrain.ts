import { applyStroke } from './brush.ts';
import { BRUSH, TERRAIN } from './constants.ts';
import { emptyDrawing, type Drawing } from './drawing.ts';
import type { Grid } from './grid.ts';
import { createNoise, fractal } from './noise.ts';
import { OCEAN_SEED, type World } from './world.ts';

/** Step 1: seeded terrain plus the visitor's strokes. Metres, before sea level. */
export function buildLand(
  grid: Grid, world: Pick<World, 'seed' | 'strokes'>,
): { readonly elevationM: Float32Array; readonly drawing: Drawing } {
  const elevationM = seededElevation(grid, world.seed), drawing = emptyDrawing(grid.cellCount);
  if (world.strokes.length > 0) {
    const ruggedness = seededRuggedness(grid, world.seed);
    for (const stroke of world.strokes) applyStroke(grid, elevationM, ruggedness, stroke, drawing);
  }
  return { elevationM, drawing };
}

/** Only the heights from buildLand. */
export function buildElevation(grid: Grid, world: Pick<World, 'seed' | 'strokes'>): Float32Array {
  return buildLand(grid, world).elevationM;
}

/** How readily each cell rises under the brush; gives ridges peaks and passes. */
export function seededRuggedness(grid: Grid, seed: number): Float32Array {
  const noise = createNoise(seed ^ 0x6c8e9cf5);
  const out = new Float32Array(grid.cellCount);
  const f = BRUSH.ruggedFrequency;
  for (let i = 0; i < grid.cellCount; i++) {
    const x = grid.centers[3 * i]!, y = grid.centers[3 * i + 1]!, z = grid.centers[3 * i + 2]!;
    out[i] = 1 + BRUSH.ruggedness * Math.max(-1, Math.min(1, 1.8 * fractal(noise, x * f, y * f, z * f, 2)));
  }
  return out;
}

/** A sea floor with gentle swells and no land, m. */
function emptySea(grid: Grid): Float32Array {
  const noise = createNoise(OCEAN_SEED);
  const f = TERRAIN.continentFrequency * 2;
  return Float32Array.from({ length: grid.cellCount }, (_, i) => {
    const x = grid.centers[3 * i]!, y = grid.centers[3 * i + 1]!, z = grid.centers[3 * i + 2]!;
    const swell = Math.max(-1, Math.min(1, 2 * fractal(noise, x * f, y * f, z * f, 4)));
    return -TERRAIN.emptySeaDepthM + TERRAIN.emptySeaReliefM * swell;
  });
}

/** The untouched terrain of a seed, m. */
export function seededElevation(grid: Grid, seed: number): Float32Array {
  if (seed === OCEAN_SEED) return emptySea(grid);
  const continent = createNoise(seed);
  const warp = createNoise(seed ^ 0x5bd1e995);
  const mountain = createNoise(seed ^ 0x1b873593);
  const relief = createNoise(seed ^ 0x2545f491);

  const continentAt = (x: number, y: number, z: number): number => {
    const f = TERRAIN.warpFrequency, s = TERRAIN.warpStrength;
    const wx = x + s * fractal(warp, x * f + 3.1, y * f, z * f, 3);
    const wy = y + s * fractal(warp, x * f, y * f + 7.7, z * f, 3);
    const wz = z + s * fractal(warp, x * f, y * f, z * f + 5.3, 3);
    const c = TERRAIN.continentFrequency;
    return fractal(continent, wx * c + 11.5, wy * c + 4.2, wz * c + 8.9, 6);
  };
  const shore = quantileOverSphere(continentAt, 1 - TERRAIN.landFraction);

  const out = new Float32Array(grid.cellCount);
  for (let i = 0; i < grid.cellCount; i++) {
    const x = grid.centers[3 * i]!, y = grid.centers[3 * i + 1]!, z = grid.centers[3 * i + 2]!;
    const height = continentAt(x, y, z) - shore;
    const r = TERRAIN.reliefFrequency;
    const rough = fractal(relief, x * r, y * r, z * r, 4);
    if (height <= 0) {
      const depth = 1 - Math.exp(height * 9);
      out[i] = -TERRAIN.oceanDepthM * depth + 0.4 * TERRAIN.reliefHeightM * rough * depth;
      continue;
    }
    // Mountain belts follow the creases of a second noise field and fade out
    // toward the coast, so shorelines stay low.
    const m = TERRAIN.mountainFrequency;
    const crease = 1 - Math.abs(fractal(mountain, x * m, y * m, z * m, 4)) * 3.2;
    const belt = Math.max(0, crease) ** 3;
    const inland = Math.min(1, height * 7);
    out[i] = 30
      + TERRAIN.lowlandHeightM * inland * inland
      + TERRAIN.reliefHeightM * (rough + 0.35) * inland
      + TERRAIN.mountainHeightM * belt * inland * regional(mountain, x, y, z);
  }
  return out;
}

/** Confines mountain belts to some regions, leaving others as open plains. */
function regional(noise: ReturnType<typeof createNoise>, x: number, y: number, z: number): number {
  const n = fractal(noise, x * 1.3 + 31, y * 1.3 + 47, z * 1.3 + 59, 2);
  return Math.max(0, Math.min(1, 0.35 + n * 2.4));
}

/** The value below which a given share of the sphere lies (Fibonacci sampling). */
function quantileOverSphere(field: (x: number, y: number, z: number) => number, share: number): number {
  const count = 4000;
  const turn = Math.PI * (3 - Math.sqrt(5));
  const values = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(1 - y * y);
    values[i] = field(r * Math.cos(turn * i), y, r * Math.sin(turn * i));
  }
  values.sort();
  return values[Math.floor(share * (count - 1))]!;
}
