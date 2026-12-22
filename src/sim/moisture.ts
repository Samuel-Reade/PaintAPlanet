import { DAYS_PER_YEAR, MOISTURE, TEMPERATURE } from './constants.ts';
import { RING, type Grid } from './grid.ts';
import type { Steps } from './steps.ts';
import { actualEvaporation, potentialEvaporation } from './waterBalance.ts';
import type { Wind } from './wind.ts';

export interface Moisture {
  /** Rainfall once the climate has settled, mm per year. */
  readonly rainfallMm: Float32Array;
  /** Water held in the air column at the end of the run, mm. */
  readonly vapourMm: Float64Array;
  /** Vertical air speed from slopes and converging winds, mm/s, up positive. */
  readonly upliftMmS: Float32Array;
  readonly budget: WaterBudget;
}

/** Whole-planet totals over the run, in mm·km² (equal to 1,000 m³). */
export interface WaterBudget {
  readonly evaporated: number;
  readonly rained: number;
  /** Settled rates per day, for checking that the run was long enough. */
  readonly evaporationPerDay: number;
  readonly rainPerDay: number;
}

const KM_PER_DAY = 86.4; // per m/s
/** Time steps between pauses: a few milliseconds of work on the full grid. */
const STEPS_PER_SLICE = 12;

/**
 * Step 5: carries water through the air until rainfall settles.
 *
 * Every cell holds a column of vapour. Each step moves vapour across cell
 * borders with the wind, adds evaporation, and removes rain. Whatever leaves
 * one cell enters its neighbour, so water is conserved to rounding error. Rain depends on
 * how full the column is and whether the air is rising. Mountains hold less
 * water because they are cold, and force air up their windward side; nothing
 * here knows what a rain shadow is.
 */
export function* moistureSteps(
  grid: Grid, heightM: Float32Array, ocean: Uint8Array, temperatureC: Float32Array, wind: Wind,
): Steps<Moisture> {
  const { cellCount, areaKm2 } = grid;
  const upliftMmS = computeUplift(grid, wind);
  const { stay, arrive, source, stepDays, steps } = transportOperator(grid, heightM, wind.velocity);

  // Everything that stays fixed during the run is worked out once per cell.
  const capacity = new Float64Array(cellCount);
  const rainRate = new Float64Array(cellCount); // per day, for saturated air
  const seaSupply = new Float64Array(cellCount); // mm per day into dry air
  const potential = new Float64Array(cellCount); // mm per day, land only
  for (let i = 0; i < cellCount; i++) {
    const t = temperatureC[i]!;
    capacity[i] = MOISTURE.capacityAt0C * Math.exp(MOISTURE.capacityPerC * t);
    const w = upliftMmS[i]!;
    const lifted = (MOISTURE.upliftEfficiency * Math.max(0, w) * KM_PER_DAY) / MOISTURE.vapourScaleHeightM;
    const sinking = Math.max(MOISTURE.sinkingFloor, Math.exp(Math.min(0, w) / MOISTURE.sinkingMmS));
    rainRate[i] = sinking / MOISTURE.rainoutDays + lifted;
    if (!ocean[i]) {
      potential[i] = potentialEvaporation(t) / DAYS_PER_YEAR;
    } else if (t > TEMPERATURE.seaIceC) {
      const v = wind.velocity;
      const speed = Math.sqrt(v[3 * i]! ** 2 + v[3 * i + 1]! ** 2 + v[3 * i + 2]! ** 2);
      const still = MOISTURE.stillAirEvaporation;
      seaSupply[i] = MOISTURE.evaporationPerDay * capacity[i]!
        * (still + ((1 - still) * speed) / MOISTURE.evaporationWindRef);
    }
  }

  const air: Air = {
    ocean, areaKm2, stay, arrive, source, stepDays, capacity, rainRate, seaSupply, potential,
    vapour: new Float64Array(cellCount),
    next: new Float64Array(cellCount),
    rainStep: new Float64Array(cellCount),
    evaporated: 0, rained: 0, evaporatedStep: 0, rainedStep: 0,
  };
  for (let done = 0; done < steps; done += STEPS_PER_SLICE) {
    advance(air, Math.min(STEPS_PER_SLICE, steps - done));
    yield;
  }

  const rainfallMm = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) rainfallMm[i] = (air.rainStep[i]! / stepDays) * DAYS_PER_YEAR;
  return {
    rainfallMm,
    vapourMm: air.vapour,
    upliftMmS,
    budget: {
      evaporated: air.evaporated,
      rained: air.rained,
      evaporationPerDay: air.evaporatedStep / stepDays,
      rainPerDay: air.rainedStep / stepDays,
    },
  };
}

/** Everything the time loop reads, plus the state it carries between slices. */
interface Air {
  readonly ocean: Uint8Array;
  readonly areaKm2: Float64Array;
  readonly stay: Float64Array;
  readonly arrive: Float64Array;
  readonly source: Int32Array;
  readonly stepDays: number;
  readonly capacity: Float64Array;
  readonly rainRate: Float64Array;
  readonly seaSupply: Float64Array;
  readonly potential: Float64Array;
  readonly rainStep: Float64Array;
  vapour: Float64Array;
  next: Float64Array;
  evaporated: number;
  rained: number;
  evaporatedStep: number;
  rainedStep: number;
}

/** Runs some time steps. This loop is nearly all of the simulation's cost. */
function advance(air: Air, steps: number): void {
  const { ocean, areaKm2, stay, arrive, source, stepDays, capacity, rainRate, seaSupply, potential, rainStep } = air;
  const cellCount = ocean.length;
  const excessShare = Math.min(1, stepDays / MOISTURE.excessRainoutDays);
  for (let step = 0; step < steps; step++) {
    const { vapour, next } = air;
    let evaporatedStep = 0, rainedStep = 0;
    for (let i = 0; i < cellCount; i++) {
      // Unrolled over the six neighbours, which halves the run time.
      const k = RING * i;
      let water = stay[i]! * vapour[i]!
        + arrive[k]! * vapour[source[k]!]! + arrive[k + 1]! * vapour[source[k + 1]!]!
        + arrive[k + 2]! * vapour[source[k + 2]!]! + arrive[k + 3]! * vapour[source[k + 3]!]!
        + arrive[k + 4]! * vapour[source[k + 4]!]! + arrive[k + 5]! * vapour[source[k + 5]!]!;

      const fullness = Math.min(1, water / capacity[i]!);
      const share = rainRate[i]! * stepDays * fullness * fullness;
      let rain = (water * share) / (1 + share);
      const excess = water - rain - capacity[i]!;
      if (excess > 0) rain += excess * excessShare;

      const evaporation = ocean[i]
        ? seaSupply[i]! * stepDays * (1 - fullness)
        : actualEvaporation(rain, potential[i]! * stepDays);

      water += evaporation - rain;
      next[i] = water;
      rainStep[i] = rain;
      evaporatedStep += evaporation * areaKm2[i]!;
      rainedStep += rain * areaKm2[i]!;
    }
    air.vapour = next;
    air.next = vapour;
    air.evaporatedStep = evaporatedStep;
    air.rainedStep = rainedStep;
    air.evaporated += evaporatedStep;
    air.rained += rainedStep;
  }
}

/** Air rises where wind climbs a slope and where winds converge. */
function computeUplift(grid: Grid, wind: Wind): Float32Array {
  const { cellCount, areaKm2, edges } = grid;
  const { velocity, slope } = wind;
  const outflow = new Float64Array(cellCount); // m/s·km
  for (let e = 0; e < edges.count; e++) {
    const across = borderWind(grid, velocity, e) * edges.lengthKm[e]!;
    outflow[edges.a[e]!] = outflow[edges.a[e]!]! + across;
    outflow[edges.b[e]!] = outflow[edges.b[e]!]! - across;
  }
  const out = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    const c = 3 * i;
    // m/s times m/km is mm/s.
    const climbing = velocity[c]! * slope[c]! + velocity[c + 1]! * slope[c + 1]! + velocity[c + 2]! * slope[c + 2]!;
    const converging = (-outflow[i]! / areaKm2[i]!) * MOISTURE.moistLayerM;
    out[i] = climbing + converging;
  }
  return out;
}

interface Transport {
  /** Share of a cell's vapour that stays put during one step. */
  readonly stay: Float64Array;
  /** Share of each neighbour's vapour that arrives, RING slots per cell. */
  readonly arrive: Float64Array;
  /** The neighbour each slot refers to. Pentagons point spare slots at themselves. */
  readonly source: Int32Array;
  readonly stepDays: number;
  readonly steps: number;
}

/** Turns wind and storm mixing into fixed shares of vapour moved per step. */
function transportOperator(grid: Grid, heightM: Float32Array, velocity: Float64Array): Transport {
  const { cellCount, areaKm2, edges, neighbors } = grid;
  const leaving = new Float64Array(cellCount); // share per day
  const arrive = new Float64Array(RING * cellCount);
  const source = neighbors.map((j, slot) => (j < 0 ? Math.floor(slot / RING) : j));

  // High ground reaches above most of the vapour, so mixing across a range is
  // limited by the thin layer of air that both columns share.
  const thinning = new Float64Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    thinning[i] = Math.exp(-Math.max(0, heightM[i]!) / MOISTURE.vapourScaleHeightM);
  }

  for (let e = 0; e < edges.count; e++) {
    const a = edges.a[e]!, b = edges.b[e]!;
    const wind = borderWind(grid, velocity, e) * KM_PER_DAY; // km per day
    // Upwind transport blurs by |v|*d/2 on its own. Subtracting that keeps the
    // total mixing the same on coarse and fine grids.
    const blur = (Math.abs(wind) * edges.distanceKm[e]!) / 2;
    const mixing = Math.max(0, MOISTURE.mixingKm2PerDay - blur) / edges.distanceKm[e]!;
    const shared = Math.min(thinning[a]!, thinning[b]!);
    // Area of air crossing each way, km² per day.
    const forward = edges.lengthKm[e]! * (Math.max(0, wind) + (mixing * shared) / thinning[a]!);
    const backward = edges.lengthKm[e]! * (Math.max(0, -wind) + (mixing * shared) / thinning[b]!);
    leaving[a] = leaving[a]! + forward / areaKm2[a]!;
    leaving[b] = leaving[b]! + backward / areaKm2[b]!;
    arrive[slotOf(neighbors, b, a)] = forward / areaKm2[b]!;
    arrive[slotOf(neighbors, a, b)] = backward / areaKm2[a]!;
  }

  let fastest = 0;
  for (let i = 0; i < cellCount; i++) fastest = Math.max(fastest, leaving[i]!);
  const steps = Math.ceil((MOISTURE.spinUpDays * fastest) / MOISTURE.courant);
  const stepDays = MOISTURE.spinUpDays / steps;
  return {
    stay: leaving.map((share) => 1 - share * stepDays),
    arrive: arrive.map((share) => share * stepDays),
    source,
    stepDays,
    steps,
  };
}

function slotOf(neighbors: Int32Array, cell: number, neighbor: number): number {
  let slot = RING * cell;
  while (neighbors[slot] !== neighbor) slot++;
  return slot;
}

/** Wind across a border, m/s, positive from cell a to cell b. */
function borderWind(grid: Grid, velocity: Float64Array, edge: number): number {
  const { a, b, normal } = grid.edges;
  const ca = 3 * a[edge]!, cb = 3 * b[edge]!, n = 3 * edge;
  return 0.5 * (
    (velocity[ca]! + velocity[cb]!) * normal[n]! +
    (velocity[ca + 1]! + velocity[cb + 1]!) * normal[n + 1]! +
    (velocity[ca + 2]! + velocity[cb + 2]!) * normal[n + 2]!
  );
}
