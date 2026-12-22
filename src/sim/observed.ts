import { BIOME } from './biomes.ts';
import { BIOME_LIMITS } from './constants.ts';
import type { KnownWaters } from './hydrology.ts';
import { potentialEvaporation } from './waterBalance.ts';

/** What has been measured on a real planet, one value per cell. */
export interface Observed {
  /** Height above the sea, m; negative on the sea floor. */
  readonly elevationM: Float32Array;
  /** Mean over the year, °C. */
  readonly temperatureC: Float32Array;
  /** mm per year. */
  readonly rainfallMm: Float32Array;
  /** What grows on land: one of the BIOME values, or NOT_OBSERVED. */
  readonly biome: Uint8Array;
  /** Where rivers run, and what summers add. See KnownWaters. */
  readonly course: Uint8Array;
  readonly summerC: Float32Array;
}

export const NOT_OBSERVED = 255;

/** Rainfall for one world from two sources, which shows where the first one is off, mm per year. */
export interface RainRecord {
  readonly rough: Float32Array;
  readonly full: Float32Array;
}

/**
 * How far the simulation is from a real planet that nobody has edited.
 *
 * Yearly means and steady winds cannot make a monsoon, so instead of showing
 * the simulated climate of a real planet, we show the measured one plus what
 * the simulation says has changed since. Climate scientists call this the
 * delta method. Without edits, the result is exactly what was measured.
 */
export interface Calibration {
  /** Measured minus simulated temperature, °C. */
  readonly temperatureShiftC: Float32Array;
  /** Simulated and measured rain. */
  readonly rain: RainRecord;
  /** The same for the quick pass. */
  readonly quickRain: RainRecord;
  readonly growth: Growth;
  readonly waters: KnownWaters;
}

/**
 * What plants feel, compared with the yearly means. Siberia grows forest at
 * -10 °C because its summers are warm, which a yearly mean cannot tell.
 */
export interface Growth {
  /** Added to the temperature, °C. */
  readonly warmerC: Float32Array;
  /** Multiplies the rainfall. */
  readonly wetter: Float32Array;
}

/**
 * Corrects simulated rain by what was wrong with it before. Extra rain is
 * added. Lost rain is taken off as a share, so the result is never negative.
 */
export function correctRain(now: Float32Array, { rough, full }: RainRecord): Float32Array {
  return now.map((mm, i) => (mm >= rough[i]! ? full[i]! + mm - rough[i]! : (full[i]! * mm) / rough[i]!));
}

/** The smallest changes to warmth and rain with which the observed biomes grow by the simulation's own rules. */
export function matchGrowth({ temperatureC, rainfallMm, biome }: Observed): Growth {
  const warmerC = new Float32Array(biome.length), wetter = new Float32Array(biome.length).fill(1);
  for (let i = 0; i < biome.length; i++) {
    const range = RANGE[biome[i]!];
    if (!range) continue;
    const t = pullInto(temperatureC[i]!, range.temperatureC, 4, 5);
    warmerC[i] = t - temperatureC[i]!;
    if (!range.wetness) continue;
    // Wetness works by ratios, so its distances are measured in logarithms.
    const wetness = Math.log(Math.max(1, rainfallMm[i]!) / Math.max(1, potentialEvaporation(t)));
    wetter[i] = Math.exp(pullInto(wetness, range.wetness, 0.5, 0.7) - wetness);
  }
  return { warmerC, wetter };
}

type Range = readonly [from: number, to: number];

/** Where landBiome grows each biome. Wetness is the logarithm of rain over demand. */
const RANGE: Readonly<Partial<Record<number, { readonly temperatureC: Range; readonly wetness?: Range }>>> = (() => {
  const { iceBelowC, tundraBelowC, borealBelowC, tropicalAboveC } = BIOME_LIMITS;
  const desert = Math.log(BIOME_LIMITS.desertBelow), grass = Math.log(BIOME_LIMITS.grasslandBelow);
  const savanna = Math.log(BIOME_LIMITS.savannaBelow);
  return {
    [BIOME.ice]: { temperatureC: [-Infinity, iceBelowC] },
    [BIOME.tundra]: { temperatureC: [iceBelowC, tundraBelowC] },
    [BIOME.borealForest]: { temperatureC: [tundraBelowC, borealBelowC], wetness: [grass, Infinity] },
    [BIOME.temperateForest]: { temperatureC: [borealBelowC, tropicalAboveC], wetness: [grass, Infinity] },
    [BIOME.grassland]: { temperatureC: [tundraBelowC, tropicalAboveC], wetness: [desert, grass] },
    [BIOME.desert]: { temperatureC: [tundraBelowC, Infinity], wetness: [-Infinity, desert] },
    [BIOME.savanna]: { temperatureC: [tropicalAboveC, Infinity], wetness: [desert, savanna] },
    [BIOME.rainforest]: { temperatureC: [tropicalAboveC, Infinity], wetness: [savanna, Infinity] },
  };
})();

/**
 * Moves a value into a range, by at most `depth` past the edge. The further it
 * was outside, the closer to the edge it ends up, so that a whole region does
 * not change its biome at the same moment.
 */
function pullInto(value: number, [from, to]: Range, depth: number, scale: number): number {
  const most = Math.min(depth, (to - from) / 2);
  if (value < from) return from + most / (1 + (from - value) / scale);
  if (value >= to) return to - most / (1 + (value - to) / scale);
  return value;
}
