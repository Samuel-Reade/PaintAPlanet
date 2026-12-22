import { BIOME_LIMITS, TEMPERATURE } from './constants.ts';
import { LAKE } from './hydrology.ts';
import { potentialEvaporation } from './waterBalance.ts';

export const BIOME = {
  ocean: 0,
  seaIce: 1,
  lake: 2,
  ice: 3,
  tundra: 4,
  borealForest: 5,
  temperateForest: 6,
  grassland: 7,
  desert: 8,
  savanna: 9,
  rainforest: 10,
} as const;

export type Biome = (typeof BIOME)[keyof typeof BIOME];

/** Step 7: the biome a land cell's temperature and rainfall would support. */
export function landBiome(temperatureC: number, rainfallMm: number): Biome {
  const limits = BIOME_LIMITS;
  if (temperatureC < limits.iceBelowC) return BIOME.ice;
  if (temperatureC < limits.tundraBelowC) return BIOME.tundra;
  // Cold ground needs little rain to stay wet, so judge rain against demand.
  const wetness = rainfallMm / Math.max(1, potentialEvaporation(temperatureC));
  if (wetness < limits.desertBelow) return BIOME.desert;
  if (wetness < limits.grasslandBelow) return temperatureC >= limits.tropicalAboveC ? BIOME.savanna : BIOME.grassland;
  if (temperatureC >= limits.tropicalAboveC) return wetness < limits.savannaBelow ? BIOME.savanna : BIOME.rainforest;
  return temperatureC < limits.borealBelowC ? BIOME.borealForest : BIOME.temperateForest;
}

export function classifyBiomes(
  ocean: Uint8Array, lake: Uint8Array, temperatureC: Float32Array, rainfallMm: Float32Array,
): Uint8Array {
  const out = new Uint8Array(ocean.length);
  for (let i = 0; i < out.length; i++) {
    const t = temperatureC[i]!;
    if (ocean[i]) out[i] = t < TEMPERATURE.seaIceC ? BIOME.seaIce : BIOME.ocean;
    else if (t >= BIOME_LIMITS.iceBelowC && (lake[i] === LAKE.open || lake[i] === LAKE.closed)) out[i] = BIOME.lake;
    else out[i] = landBiome(t, rainfallMm[i]!);
  }
  return out;
}
