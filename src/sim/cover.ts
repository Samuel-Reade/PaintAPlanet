import { BIOME, landBiome } from './biomes.ts';
import { BIOME_LIMITS, TEMPERATURE } from './constants.ts';
import { isLandPaint, isSeaPaint } from './drawing.ts';
import { LAKE } from './hydrology.ts';

export interface Cover {
  /** One of the BIOME values per cell. */
  readonly biome: Uint8Array;
  /** 1 where the biome is the visitor's own choice. */
  readonly drawn: Uint8Array;
}

/** Step 7: what covers every cell. Paint comes first, then what the climate would support. */
export function coverPlanet(
  ocean: Uint8Array, lake: Uint8Array, temperatureC: Float32Array, rainfallMm: Float32Array, paint: Uint8Array,
  /** Whether the sea freezes by itself where it is cold. */
  freezes: boolean,
): Cover {
  const biome = new Uint8Array(ocean.length), drawn = new Uint8Array(ocean.length);
  for (let i = 0; i < biome.length; i++) {
    const t = temperatureC[i]!, wish = paint[i]!;
    const holdsWater = lake[i] === LAKE.open || lake[i] === LAKE.closed;
    if (ocean[i] ? isSeaPaint(wish) : isLandPaint(wish) || wish === BIOME.lake) {
      biome[i] = wish;
      drawn[i] = 1;
    } else if (ocean[i]) biome[i] = freezes && t < TEMPERATURE.seaIceC ? BIOME.seaIce : BIOME.ocean;
    else if (t >= BIOME_LIMITS.iceBelowC && holdsWater) biome[i] = BIOME.lake;
    else biome[i] = landBiome(t, rainfallMm[i]!);
  }
  return { biome, drawn };
}
