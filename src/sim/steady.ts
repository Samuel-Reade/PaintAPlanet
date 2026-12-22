import { MOISTURE, STEADY } from './constants.ts';
import type { Grid } from './grid.ts';
import type { Moisture } from './moisture.ts';
import { createNoise, fractal } from './noise.ts';

/** Any fixed number: the patches lie in the same places on every planet. */
const PATCH_SEED = 4099;
const rainMaps = new WeakMap<Grid, Float32Array>();

/**
 * Step 5 for a climate that does not respond: rain by latitude, with fixed
 * patches. Nothing here looks at the terrain, so no edit can change the rain.
 */
export function steadyMoisture(grid: Grid, temperatureC: Float32Array): Moisture {
  let rain = rainMaps.get(grid);
  if (!rain) {
    rain = steadyRain(grid);
    rainMaps.set(grid, rain);
  }
  return {
    // A copy, because the worker gives its results away.
    rainfallMm: rain.slice(),
    vapourMm: Float64Array.from(temperatureC, (t) => 0.5 * MOISTURE.capacityAt0C * Math.exp(MOISTURE.capacityPerC * t)),
    upliftMmS: new Float32Array(grid.cellCount),
    budget: { evaporated: 0, rained: 0, evaporationPerDay: 0, rainPerDay: 0 },
  };
}

function steadyRain(grid: Grid): Float32Array {
  const noise = createNoise(PATCH_SEED);
  const f = STEADY.patchFrequency;
  return Float32Array.from({ length: grid.cellCount }, (_, i) => {
    const x = grid.centers[3 * i]!, y = grid.centers[3 * i + 1]!, z = grid.centers[3 * i + 2]!;
    const patch = Math.max(-1, Math.min(1, 2.2 * fractal(noise, x * f, y * f, z * f, 3)));
    return rainAt((Math.abs(grid.latitude[i]!) * 180) / Math.PI) * (1 + STEADY.patchiness * patch);
  });
}

function rainAt(latDeg: number): number {
  const { rain } = STEADY;
  let upper = 1;
  while (upper < rain.length - 1 && latDeg > rain[upper]!.latDeg) upper++;
  const a = rain[upper - 1]!, b = rain[upper]!;
  const t = Math.max(0, Math.min(1, (latDeg - a.latDeg) / (b.latDeg - a.latDeg)));
  return a.mm + (b.mm - a.mm) * t * t * (3 - 2 * t);
}
