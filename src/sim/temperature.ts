import { TEMPERATURE } from './constants.ts';
import { smoothField } from './fields.ts';
import type { Grid } from './grid.ts';

/**
 * Step 3: annual-mean temperature, °C. Latitude sets a sea and a land profile,
 * land blends toward the sea profile near coasts, and height cools the air.
 */
export function computeTemperature(
  grid: Grid, heightM: Float32Array, ocean: Uint8Array, warmthC: number,
): Float32Array {
  const landShare = smoothField(grid, ocean.map((o) => 1 - o), TEMPERATURE.coastalInfluenceKm);
  const out = new Float32Array(grid.cellCount);
  for (let i = 0; i < grid.cellCount; i++) {
    const s2 = grid.centers[3 * i + 1]! ** 2; // sin²(latitude)
    const { sea, land, lapseRateCPerKm } = TEMPERATURE;
    const overSea = sea.a + sea.b * s2 + sea.c * s2 * s2;
    if (ocean[i]) {
      out[i] = overSea + warmthC;
      continue;
    }
    const overLand = land.a + land.b * s2 + land.c * s2 * s2;
    const blended = overSea + (overLand - overSea) * landShare[i]!;
    out[i] = blended + warmthC - (lapseRateCPerKm * Math.max(0, heightM[i]!)) / 1000;
  }
  return out;
}
