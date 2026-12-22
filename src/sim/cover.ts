import { BIOME, landBiome } from './biomes.ts';
import { BIOME_LIMITS, TEMPERATURE } from './constants.ts';
import { isLandPaint, isSeaPaint } from './drawing.ts';
import { LAKE } from './hydrology.ts';
import type { Growth } from './observed.ts';
import { potentialEvaporation } from './waterBalance.ts';

export interface Cover {
  /** One of the BIOME values per cell. */
  readonly biome: Uint8Array;
  /** 1 where the biome is the visitor's own choice. */
  readonly drawn: Uint8Array;
  /** What would grow on land by itself, whatever is drawn there. */
  readonly own: Uint8Array;
  /** Rain it takes to keep the ground wet, mm per year. */
  readonly demandMm: Float32Array;
}

/** Step 7: what covers every cell. Paint comes first, then what the climate would support. */
export function coverPlanet(
  ocean: Uint8Array, lake: Uint8Array, temperatureC: Float32Array, rainfallMm: Float32Array, paint: Uint8Array,
  /** Whether the sea freezes by itself where it is cold. */
  freezes: boolean,
  growth?: Growth,
): Cover {
  const biome = new Uint8Array(ocean.length), drawn = new Uint8Array(ocean.length);
  const own = new Uint8Array(ocean.length), demandMm = new Float32Array(ocean.length);
  for (let i = 0; i < biome.length; i++) {
    const t = temperatureC[i]!, wish = paint[i]!;
    const felt = t + (growth ? growth.warmerC[i]! : 0), wetter = growth ? growth.wetter[i]! : 1;
    own[i] = landBiome(felt, rainfallMm[i]! * wetter);
    demandMm[i] = potentialEvaporation(felt) / wetter;
    const holdsWater = lake[i] === LAKE.open || lake[i] === LAKE.closed;
    if (ocean[i] ? isSeaPaint(wish) : isLandPaint(wish) || wish === BIOME.lake) {
      biome[i] = wish;
      drawn[i] = 1;
    } else if (ocean[i]) biome[i] = freezes && t < TEMPERATURE.seaIceC ? BIOME.seaIce : BIOME.ocean;
    else if (t >= BIOME_LIMITS.iceBelowC && holdsWater) biome[i] = BIOME.lake;
    else biome[i] = own[i]!;
  }
  return { biome, drawn, own, demandMm };
}
