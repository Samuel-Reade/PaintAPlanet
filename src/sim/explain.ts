import { BIOME, landBiome, type Biome } from './biomes.ts';
import { BIOME_LIMITS, MOISTURE, PLANET_RADIUS_KM, STEADY, TEMPERATURE } from './constants.ts';
import { nearestCell, type Grid } from './grid.ts';
import { LAKE } from './hydrology.ts';
import type { Climate } from './simulate.ts';
import { potentialEvaporation } from './waterBalance.ts';

/** Thresholds for putting a cause into words. They change no climate, only which sentence is chosen. */
const EXPLAIN = {
  /** Rainfall as a share of what the air could evaporate; below is dry (obs: UNEP drylands). */
  dryBelow: 0.65,
  /** How far to follow the wind back, km. */
  traceKm: 4000,
  /**
   * Mountains take the blame for a dry place only if they are this high, m, this
   * close, km, and catch this many times its rain. With these limits about nine
   * in ten such places get wetter when the mountains are taken away.
   */
  mountainM: 1300,
  shadowKm: 2000,
  shadowRatio: 3,
  /** How far beyond a crest its windy side reaches, km. */
  flankKm: 700,
  /** Air climbing or sinking faster than this matters, mm/s. */
  climbingMmS: 1.5,
  sinkingMmS: -1,
  /** Closer to the pole than this, latitude explains the cold, radians (50 degrees). */
  polarLatitude: (50 * Math.PI) / 180,
  /** Air that can take back less than this a year keeps the ground damp, mm. */
  lowDemandMm: 600,
  /** Closer to the sea than this counts as coast, further than that as inland, km. */
  coastKm: 600,
  inlandKm: 1500,
} as const;

export type Cause =
  | 'sea' | 'seaIce' | 'openLake' | 'closedLake' | 'highCold' | 'polarCold' | 'coldPlanet'
  | 'rainShadow' | 'inland' | 'sinkingAir' | 'thirstyAir'
  | 'climbingAir' | 'meetingWinds' | 'seaWind' | 'coolGround' | 'moistAir'
  // Only while the climate is steady.
  | 'dryBelt' | 'wetBelt' | 'rainyLatitude'
  | 'drawn';

/** Land biomes in the middle of a sentence. */
const IN_WORDS: Readonly<Partial<Record<Biome, string>>> = {
  [BIOME.ice]: 'ice', [BIOME.tundra]: 'tundra', [BIOME.borealForest]: 'boreal forest', [BIOME.temperateForest]: 'temperate forest',
  [BIOME.grassland]: 'grassland', [BIOME.desert]: 'desert', [BIOME.savanna]: 'savanna', [BIOME.rainforest]: 'rainforest',
};

export interface Place {
  readonly biome: number;
  /** Above sea level, m; negative on the sea floor. */
  readonly heightM: number;
  readonly temperatureC: number;
  readonly rainfallMm: number;
  /** Mean flow, m³/s, where a river is large enough to draw. */
  readonly riverM3S: number | undefined;
  readonly cause: Cause;
  /** One plain sentence on why the place is as it is. */
  readonly why: string;
}

/** Everything the place card says about a cell, read from the simulation. */
export function describePlace(grid: Grid, climate: Climate, cell: number): Place {
  const { hydrology, moisture, temperatureC, heightM, biome } = climate;
  return {
    biome: biome[cell]!,
    heightM: heightM[cell]!,
    temperatureC: temperatureC[cell]!,
    rainfallMm: moisture.rainfallMm[cell]!,
    riverM3S: hydrology.river[cell] ? hydrology.dischargeM3S[cell]! : undefined,
    ...explain(grid, climate, cell),
  };
}

type Reason = Pick<Place, 'cause' | 'why'>;

function explain(grid: Grid, climate: Climate, cell: number): Reason {
  const biome = climate.biome[cell]!;
  if (climate.drawn[cell]) return explainDrawn(climate, cell);
  if (biome === BIOME.ocean || biome === BIOME.seaIce || biome === BIOME.lake) return explainWater(climate, cell);
  if (biome === BIOME.ice || biome === BIOME.tundra) return explainCold(grid, climate, cell);
  const rain = climate.moisture.rainfallMm[cell]!;
  const demand = potentialEvaporation(climate.temperatureC[cell]!);
  if (!climate.living) return explainSteady(grid, cell, rain, demand);
  return rain < EXPLAIN.dryBelow * demand
    ? explainDry(grid, climate, cell, rain, demand)
    : explainWet(grid, climate, cell, rain, demand);
}

function explainDrawn(climate: Climate, cell: number): Reason {
  const biome = climate.biome[cell]!, cause = 'drawn';
  if (biome === BIOME.ocean) return { cause, why: `Sea because you drew it here, ${metres(-climate.heightM[cell]!)} deep.` };
  if (biome === BIOME.seaIce) return { cause, why: 'Frozen because you drew ice on the sea here.' };
  if (biome === BIOME.lake) return { cause, why: 'A lake because you drew it here.' };
  const own = landBiome(climate.temperatureC[cell]!, climate.moisture.rainfallMm[cell]!);
  const name = IN_WORDS[biome as Biome]!;
  return {
    cause,
    why: `${name[0]!.toUpperCase()}${name.slice(1)} because you drew it here${
      own === biome ? ', and it would grow here by itself too' : `; left to itself, this would be ${IN_WORDS[own]!}`}.`,
  };
}

/** Rain by latitude, whatever the wind and the mountains do. */
function explainSteady(grid: Grid, cell: number, rain: number, demand: number): Reason {
  const latitude = (Math.abs(grid.latitude[cell]!) * 180) / Math.PI;
  const [from, to] = STEADY.dryBeltDeg;
  if (rain < EXPLAIN.dryBelow * demand) {
    return latitude >= from && latitude <= to
      ? { cause: 'dryBelt', why: `Dry because it lies in the belt between the tropics and the cooler zones, where only ${millimetres(rain, 1)} of rain falls in a year.` }
      : thirstyAir(rain, demand);
  }
  if (latitude < STEADY.wetBeltDeg) {
    return { cause: 'wetBelt', why: `Wet because it lies near the equator, where rain is heaviest: ${millimetres(rain, 1)} in a year.` };
  }
  return demand < EXPLAIN.lowDemandMm
    ? coolGround(rain, demand)
    : { cause: 'rainyLatitude', why: `Green because ${millimetres(rain, 1)} of rain falls in a year this far from the equator.` };
}

function thirstyAir(rain: number, demand: number): Reason {
  return {
    cause: 'thirstyAir',
    why: `Dry because the air could take back ${millimetres(demand)} of water a year, and only ${millimetres(rain, 1)} falls.`,
  };
}

function coolGround(rain: number, demand: number): Reason {
  return { cause: 'coolGround', why: `Damp because the air is cool: ${millimetres(rain, 1)} of rain falls in a year, and the air can take back only ${millimetres(demand)}.` };
}

function explainWater(climate: Climate, cell: number): Reason {
  const t = climate.temperatureC[cell]!;
  if (climate.biome[cell] === BIOME.seaIce) {
    return { cause: 'seaIce', why: `Frozen because the yearly average here is ${degrees(t)}, and seawater freezes at ${degrees(TEMPERATURE.seaIceC)}.` };
  }
  if (climate.ocean[cell]) {
    return { cause: 'sea', why: `Sea because the ground here lies ${metres(-climate.heightM[cell]!)} below sea level.` };
  }
  return climate.hydrology.lake[cell] === LAKE.open
    ? { cause: 'openLake', why: 'A lake because water fills this hollow to the brim and spills over the lowest edge.' }
    : { cause: 'closedLake', why: 'A lake with no way out, because the air takes back as much water as flows in.' };
}

function explainCold(grid: Grid, climate: Climate, cell: number): Reason {
  const height = Math.max(0, climate.heightM[cell]!);
  const cooling = (TEMPERATURE.lapseRateCPerKm * height) / 1000;
  const limit = climate.biome[cell] === BIOME.ice ? BIOME_LIMITS.iceBelowC : BIOME_LIMITS.tundraBelowC;
  const t = climate.temperatureC[cell]!;
  if (height >= EXPLAIN.mountainM && t + cooling >= limit) {
    return { cause: 'highCold', why: `Cold because it is high: at ${metres(height)} the air is ${Math.round(cooling)} °C colder than at sea level.` };
  }
  return Math.abs(grid.latitude[cell]!) >= EXPLAIN.polarLatitude
    ? { cause: 'polarCold', why: 'Cold because it is near the pole, where sunlight arrives at a low angle.' }
    : { cause: 'coldPlanet', why: `Cold because the whole planet is: even this far from the pole the yearly average is ${degrees(t)}.` };
}

function explainDry(grid: Grid, climate: Climate, cell: number, rain: number, demand: number): Reason {
  const trail = followWindBack(grid, climate, cell);
  const { rainfallMm, upliftMmS, vapourMm } = climate.moisture;

  const crest = findMountains(climate, cell, trail);
  if (crest && crest.km <= EXPLAIN.shadowKm) {
    const flank = trail.steps.filter(({ km }) => km >= crest.km && km <= crest.km + EXPLAIN.flankKm);
    const caught = Math.max(...flank.map((step) => rainfallMm[step.cell]!));
    if (caught >= EXPLAIN.shadowRatio * rain) {
      return {
        cause: 'rainShadow',
        why: `Dry because the mountains to the ${directionTo(grid, cell, crest.cell)} catch the rain first: `
          + `up to ${millimetres(caught)} a year falls there, and ${millimetres(rain, 1)} here.`,
      };
    }
  }
  const capacity = MOISTURE.capacityAt0C * Math.exp(MOISTURE.capacityPerC * climate.temperatureC[cell]!);
  const isAirDry = vapourMm[cell]! < 0.5 * capacity;
  if (isAirDry && trail.seaKm > EXPLAIN.inlandKm) {
    const distance = trail.reachedSea ? `about ${kilometres(trail.seaKm)}` : `more than ${kilometres(trail.seaKm)}`;
    return { cause: 'inland', why: `Dry because the wind crosses ${distance} of land to get here and has already dropped most of its water.` };
  }
  if (upliftMmS[cell]! < EXPLAIN.sinkingMmS) {
    return { cause: 'sinkingAir', why: 'Dry because the air sinks here, and sinking air holds on to its water.' };
  }
  return thirstyAir(rain, demand);
}

function explainWet(grid: Grid, climate: Climate, cell: number, rain: number, demand: number): Reason {
  const { velocity, slope } = climate.wind;
  let climbing = 0;
  for (let c = 3 * cell; c < 3 * cell + 3; c++) climbing += velocity[c]! * slope[c]!;
  const meeting = climate.moisture.upliftMmS[cell]! - climbing;
  const trail = followWindBack(grid, climate, cell);
  const from = trail.steps[1] ? directionTo(grid, cell, trail.steps[1].cell) : undefined;

  if (from && climbing > EXPLAIN.climbingMmS && climbing >= meeting) {
    return { cause: 'climbingAir', why: `Wet because wind from the ${from} is pushed up these slopes, cools, and drops its rain.` };
  }
  if (meeting > EXPLAIN.climbingMmS) {
    return { cause: 'meetingWinds', why: 'Wet because winds meet here, and with nowhere else to go the air rises, cools, and rains.' };
  }
  if (from && trail.reachedSea && trail.seaKm < EXPLAIN.coastKm) {
    return { cause: 'seaWind', why: `Wet because the wind comes off the sea, which is about ${kilometres(trail.seaKm)} away to the ${from}.` };
  }
  if (demand < EXPLAIN.lowDemandMm) return coolGround(rain, demand);
  return { cause: 'moistAir', why: `Green because moist air still reaches this far inland and drops ${millimetres(rain, 1)} of rain a year.` };
}

interface Step {
  readonly cell: number;
  /** Distance from the starting place, km. */
  readonly km: number;
}

interface Trail {
  /** Cells the air passed over, nearest first, starting with the place itself. */
  readonly steps: readonly Step[];
  readonly reachedSea: boolean;
  /** Distance over land to the sea, or as far as the wind could be followed, km. */
  readonly seaKm: number;
}

/** Retraces the path of the air until it reaches the sea. */
function followWindBack(grid: Grid, climate: Climate, start: number): Trail {
  const { centers } = grid, { velocity } = climate.wind;
  const stride = grid.spacingKm / 2;
  const steps: Step[] = [{ cell: start, km: 0 }];
  let cell = start, x = centers[3 * cell]!, y = centers[3 * cell + 1]!, z = centers[3 * cell + 2]!;
  for (let km = stride; km <= EXPLAIN.traceKm; km += stride) {
    const vx = velocity[3 * cell]!, vy = velocity[3 * cell + 1]!, vz = velocity[3 * cell + 2]!;
    const speed = Math.hypot(vx, vy, vz);
    if (speed < 0.2) return { steps, reachedSea: false, seaKm: km };
    const back = stride / PLANET_RADIUS_KM / speed;
    [x, y, z] = [x - back * vx, y - back * vy, z - back * vz];
    const length = Math.hypot(x, y, z);
    [x, y, z] = [x / length, y / length, z / length];
    const next = nearestCell(grid, x, y, z, cell);
    if (next === cell) continue;
    cell = next;
    if (climate.ocean[cell]) {
      // The windy side of coastal mountains may lie over the water.
      steps.push({ cell, km });
      return { steps, reachedSea: true, seaKm: km };
    }
    steps.push({ cell, km });
  }
  return { steps, reachedSea: false, seaKm: EXPLAIN.traceKm };
}

/** The highest ground the air crossed on its way, if it counts as mountains. */
function findMountains(climate: Climate, cell: number, { steps }: Trail): Step | undefined {
  let crest: Step | undefined;
  for (const step of steps.slice(1)) {
    if (!crest || climate.heightM[step.cell]! > climate.heightM[crest.cell]!) crest = step;
  }
  if (!crest) return undefined;
  const height = climate.heightM[crest.cell]!, above = height - climate.heightM[cell]!;
  return height >= EXPLAIN.mountainM && above >= EXPLAIN.mountainM / 2 ? crest : undefined;
}

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'] as const;

/** Compass direction from one cell to another, along the shortest way. */
export function directionTo(grid: Grid, from: number, to: number): (typeof COMPASS)[number] {
  const { centers } = grid;
  const x = centers[3 * from]!, y = centers[3 * from + 1]!, z = centers[3 * from + 2]!;
  const tx = centers[3 * to]!, ty = centers[3 * to + 1]!, tz = centers[3 * to + 2]!;
  // East is spin axis × position; north is position × east.
  const east = tx * z - tz * x;
  const north = ty * (x * x + z * z) - y * (tx * x + tz * z);
  return compass(east, north);
}

/** Where the wind at a cell comes from. */
export function windFrom(grid: Grid, climate: Climate, cell: number): (typeof COMPASS)[number] {
  const { velocity } = climate.wind, c = 3 * cell;
  const x = grid.centers[c]!, y = grid.centers[c + 1]!, z = grid.centers[c + 2]!;
  const vx = velocity[c]!, vy = velocity[c + 1]!, vz = velocity[c + 2]!;
  return compass(-(vx * z - vz * x), -(vy * (x * x + z * z) - y * (vx * x + vz * z)));
}

function compass(east: number, north: number): (typeof COMPASS)[number] {
  return COMPASS[(Math.round(Math.atan2(east, north) / (Math.PI / 4)) + 8) % 8]!;
}

function rounded(value: number, step: number): string {
  return (Math.round(value / step) * step).toLocaleString('en');
}

// Heights and local rain also stand on the card, so they match it to the digit.
const metres = (value: number): string => `${rounded(value, 1)} m`;
const kilometres = (value: number): string => `${rounded(value, 100)} km`;
const millimetres = (value: number, step = 10): string => `${rounded(value, step)} mm`;
const degrees = (value: number): string => `${value.toFixed(1).replace('-', '−')} °C`;
