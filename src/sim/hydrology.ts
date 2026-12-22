import { BIOME } from './biomes.ts';
import { BIOME_LIMITS, DAYS_PER_YEAR, HYDROLOGY } from './constants.ts';
import { CellQueue } from './cellQueue.ts';
import { findReaches, type Reach } from './course.ts';
import { drawnFlow, emptyDrawing, isLandPaint, type Drawing } from './drawing.ts';
import { RING, type Grid } from './grid.ts';
import { actualEvaporation, potentialEvaporation } from './waterBalance.ts';

export const LAKE = {
  none: 0,
  /** Full to the brim; spills over and feeds a river downstream. */
  open: 1,
  /** Evaporates all it receives, so rivers end here. */
  closed: 2,
  /** Lowest point of a dry basin; too little water arrives to pool. */
  pan: 3,
} as const;

export interface Hydrology {
  /** Terrain with hollows filled to the level water would reach, m. */
  readonly surfaceM: Float64Array;
  /** The neighbour each cell drains to, or -1 where water stops. */
  readonly downstream: Int32Array;
  /** Mean flow leaving each cell (or arriving, where water stops), m³/s. */
  readonly dischargeM3S: Float32Array;
  /** One of the LAKE values per cell. */
  readonly lake: Uint8Array;
  /** 1 where a river is large enough to draw, or drawn by hand. Ice caps hide those that are not. */
  readonly river: Uint8Array;
}

/** What is known about the water of a real planet. */
export interface KnownWaters {
  /**
   * The neighbour each river runs to, as a slot of the grid's ring; RING or more
   * where there is none. Followed for as long as it leads downhill.
   */
  readonly course?: Uint8Array;
  /** What warm summers add to the temperature that dries the ground, °C. The yearly mean hides them. */
  readonly summerC?: Float32Array;
}

/** mm/yr over 1 km² is 1,000 m³ per year; this converts that to m³/s. */
const M3S_PER_MM_KM2 = 1000 / (DAYS_PER_YEAR * 86400);

interface Drainage {
  readonly surfaceM: Float64Array;
  readonly downstream: Int32Array;
  /** Land cells from the lowest outlet upward; upstream always comes later. */
  readonly order: Int32Array;
  readonly orderCount: number;
}

/**
 * Step 6: fills hollows, routes runoff downhill and finds rivers and lakes.
 *
 * Hollows first fill to their brim. Any that would lose more water to the air
 * than they receive cannot stay full, so they shrink to the size their inflow
 * supports and become the end of the line. Closing one basin can starve the
 * next, so this repeats until nothing changes.
 *
 * What the visitor drew comes first. Drawn rivers bring water of their own,
 * painted lakes take in whatever reaches them, and painted land and river beds
 * never flood: a hollow there lets its water through without showing a lake.
 */
export function computeHydrology(
  grid: Grid, heightM: Float32Array, ocean: Uint8Array, temperatureC: Float32Array, rainfallMm: Float32Array,
  drawing = emptyDrawing(grid.cellCount), nature: KnownWaters = {},
): Hydrology {
  const { cellCount, areaKm2 } = grid, { paint } = drawing;
  const reaches = drawnReaches(grid, ocean, drawing), drawn = flowOf(grid, reaches);
  const spring = new Float32Array(cellCount);
  for (const { cells, strength } of reaches) spring[cells[0]!] = Math.max(spring[cells[0]!]!, drawnFlow(strength));
  const staysDry = (i: number): boolean => isLandPaint(paint[i]!) || drawn[i]! > 0;
  const runoff = new Float64Array(cellCount); // m³/s from ground
  const lakeGain = new Float64Array(cellCount); // m³/s from open water, often < 0
  for (let i = 0; i < cellCount; i++) {
    if (ocean[i]) continue;
    const potential = potentialEvaporation(Math.max(0, temperatureC[i]!) + (nature.summerC ? nature.summerC[i]! : 0));
    const rain = rainfallMm[i]!;
    const scale = areaKm2[i]! * M3S_PER_MM_KM2;
    runoff[i] = (rain - actualEvaporation(rain, potential)) * scale + spring[i]!;
    lakeGain[i] = staysDry(i) ? runoff[i]! : (rain - potential) * scale + spring[i]!;
  }

  /** Water level of each cell where rivers may end; NaN elsewhere. */
  const sinkLevel = levelPaintedLakes(grid, heightM, ocean, paint);
  let drainage = fillAndRoute(grid, heightM, ocean, sinkLevel, nature.course);
  let basins = findBasins(heightM, drainage, sinkLevel);
  let flow = accumulate(drainage, basins, runoff, lakeGain, sinkLevel);
  for (let pass = 0; pass < HYDROLOGY.maxClosedBasinPasses && flow.starved.length > 0; pass++) {
    for (const basin of flow.starved) shrinkLake(grid, heightM, basins, basin, flow, runoff, lakeGain, sinkLevel);
    drainage = fillAndRoute(grid, heightM, ocean, sinkLevel, nature.course);
    basins = findBasins(heightM, drainage, sinkLevel);
    flow = accumulate(drainage, basins, runoff, lakeGain, sinkLevel);
  }

  const lake = new Uint8Array(cellCount);
  const river = new Uint8Array(cellCount);
  const dischargeM3S = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    if (ocean[i]) continue;
    dischargeM3S[i] = Math.max(0, flow.discharge[i]!, drawn[i]!);
    if (paint[i] === BIOME.lake) lake[i] = LAKE.closed;
    else if (staysDry(i)) lake[i] = LAKE.none;
    else if (!Number.isNaN(sinkLevel[i]!)) {
      const pools = lakeGain[i]! + flow.discharge[i]! - runoff[i]! > 0 || dischargeM3S[i]! >= HYDROLOGY.riverThresholdM3S;
      lake[i] = pools ? LAKE.closed : LAKE.pan;
    } else if (basins.id[i]! >= 0) {
      lake[i] = LAKE.open;
    }
  }
  // A closed lake is one body: if any part of it holds water, all of it does.
  spreadClosedLakes(grid, sinkLevel, lake);
  for (let i = 0; i < cellCount; i++) {
    if (ocean[i] || lake[i] !== LAKE.none) continue;
    const isIce = isLandPaint(paint[i]!) ? paint[i] === BIOME.ice : temperatureC[i]! < BIOME_LIMITS.iceBelowC;
    if (drawn[i] || (!isIce && dischargeM3S[i]! >= HYDROLOGY.riverThresholdM3S)) river[i] = 1;
  }
  return { surfaceM: drainage.surfaceM, downstream: drainage.downstream, dischargeM3S, lake, river };
}

/**
 * Step 6 for a climate that does not respond: rain feeds what grows, and the
 * only water on land is what the visitor drew. A drawn river runs along its
 * line, and stops where the line stops.
 */
export function drawnHydrology(grid: Grid, heightM: Float32Array, ocean: Uint8Array, drawing: Drawing): Hydrology {
  const { cellCount } = grid, { paint } = drawing;
  const level = levelPaintedLakes(grid, heightM, ocean, paint);
  const reaches = drawnReaches(grid, ocean, drawing), dischargeM3S = flowOf(grid, reaches);
  const river = Uint8Array.from(dischargeM3S, (flow) => Number(flow > 0));
  const downstream = new Int32Array(cellCount).fill(-1), routed = new Uint8Array(cellCount);
  for (const { places, cells, into, strength } of reaches) {
    // From the lower end up, so that a line that crosses itself or another still drains one way.
    let next = into >= 0 ? into : waterBeside(grid, ocean, paint, cells.at(-1)!, places.slice(-3));
    if (next >= 0 && !ocean[next]) fillLake(grid, paint, dischargeM3S, next, drawnFlow(strength));
    for (let n = cells.length - 1; n >= 0; n--) {
      const cell = cells[n]!;
      if (cell === next) continue;
      if (!routed[cell]) downstream[cell] = next;
      routed[cell] = 1;
      next = cell;
    }
  }
  return {
    surfaceM: level.map((water, i) => (ocean[i] ? 0 : Number.isNaN(water) ? heightM[i]! : water)),
    downstream, dischargeM3S, river,
    lake: Uint8Array.from(level, (water) => (Number.isNaN(water) ? LAKE.none : LAKE.closed)),
  };
}

/** Passes the water of a river on to all of the drawn lake it runs into. */
function fillLake(grid: Grid, paint: Uint8Array, dischargeM3S: Float32Array, start: number, flow: number): void {
  const cells = [start];
  for (const i of cells) {
    if (paint[i] !== BIOME.lake || dischargeM3S[i]! >= flow) continue;
    dischargeM3S[i] = flow;
    for (let k = RING * i; k < RING * i + RING; k++) if (grid.neighbors[k]! >= 0) cells.push(grid.neighbors[k]!);
  }
}

function drawnReaches(grid: Grid, ocean: Uint8Array, drawing: Drawing): Reach[] {
  return findReaches(grid, drawing, (cell) => ocean[cell] === 1 || drawing.paint[cell] === BIOME.lake);
}

/** Water that drawn rivers carry through each cell, m³/s. */
function flowOf(grid: Grid, reaches: readonly Reach[]): Float32Array {
  const flow = new Float32Array(grid.cellCount);
  for (const { cells, strength } of reaches) for (const cell of cells) flow[cell] = Math.max(flow[cell]!, drawnFlow(strength));
  return flow;
}

/** The sea or drawn lake nearest to a river that ends in the cell beside it, which it runs into, or -1. */
function waterBeside(grid: Grid, ocean: Uint8Array, paint: Uint8Array, cell: number, end: readonly number[]): number {
  let nearest = -1, closest = -Infinity;
  for (let k = RING * cell; k < RING * cell + RING; k++) {
    const j = grid.neighbors[k]!;
    if (j < 0 || !(ocean[j] || paint[j] === BIOME.lake)) continue;
    const closeness = grid.centers[3 * j]! * end[0]! + grid.centers[3 * j + 1]! * end[1]! + grid.centers[3 * j + 2]! * end[2]!;
    if (closeness > closest) [nearest, closest] = [j, closeness];
  }
  return nearest;
}

/**
 * Gives every painted lake one flat surface, at the height of its lowest cell.
 * NaN where there is none.
 */
function levelPaintedLakes(grid: Grid, heightM: Float32Array, ocean: Uint8Array, paint: Uint8Array): Float64Array {
  const level = new Float64Array(grid.cellCount).fill(NaN);
  for (let start = 0; start < grid.cellCount; start++) {
    if (paint[start] !== BIOME.lake || ocean[start] || !Number.isNaN(level[start]!)) continue;
    const cells = [start];
    let lowest = heightM[start]!;
    level[start] = lowest;
    for (const i of cells) {
      lowest = Math.min(lowest, heightM[i]!);
      for (let k = RING * i; k < RING * i + RING; k++) {
        const j = grid.neighbors[k]!;
        if (j < 0 || paint[j] !== BIOME.lake || ocean[j] || !Number.isNaN(level[j]!)) continue;
        level[j] = lowest;
        cells.push(j);
      }
    }
    for (const i of cells) level[i] = lowest;
  }
  return level;
}

/**
 * Priority flood: starting from every place water can end, always continue from
 * the lowest reachable cell. Each cell is reached along its lowest escape route,
 * so its surface is never below the cell it was reached from.
 */
function fillAndRoute(
  grid: Grid, heightM: Float32Array, ocean: Uint8Array, sinkLevel: Float64Array, course?: Uint8Array,
): Drainage {
  const { cellCount, neighbors } = grid;
  const surfaceM = new Float64Array(cellCount);
  const downstream = new Int32Array(cellCount).fill(-1);
  const order = new Int32Array(cellCount);
  const reached = new Uint8Array(cellCount);
  const queue = new CellQueue(cellCount);
  let orderCount = 0;

  for (let i = 0; i < cellCount; i++) {
    const isSink = !Number.isNaN(sinkLevel[i]!);
    if (!ocean[i] && !isSink) continue;
    surfaceM[i] = isSink ? sinkLevel[i]! : 0;
    reached[i] = 1;
    if (isSink || touchesLand(grid, ocean, i)) queue.push(i, surfaceM[i]!);
  }
  while (queue.length > 0) {
    const i = queue.pop();
    if (!ocean[i]) order[orderCount++] = i;
    for (let k = RING * i; k < RING * i + RING; k++) {
      const j = neighbors[k]!;
      if (j < 0 || reached[j]) continue;
      reached[j] = 1;
      downstream[j] = i;
      surfaceM[j] = Math.max(heightM[j]!, surfaceM[i]!);
      queue.push(j, surfaceM[j]!);
    }
  }

  // Prefer the steepest way down. On flats, keep the flood's own route, which
  // always leads toward the outlet.
  for (let n = 0; n < orderCount; n++) {
    const i = order[n]!;
    if (downstream[i] === -1) continue;
    const known = course && course[i]! < RING ? neighbors[RING * i + course[i]!]! : -1;
    if (known >= 0 && surfaceM[known]! < surfaceM[i]!) {
      downstream[i] = known;
      continue;
    }
    let lowest = surfaceM[i]!;
    for (let k = RING * i; k < RING * i + RING; k++) {
      const j = neighbors[k]!;
      if (j >= 0 && surfaceM[j]! < lowest) {
        lowest = surfaceM[j]!;
        downstream[i] = j;
      }
    }
  }
  return { surfaceM, downstream, order, orderCount };
}

function touchesLand(grid: Grid, ocean: Uint8Array, cell: number): boolean {
  for (let k = RING * cell; k < RING * cell + RING; k++) {
    const j = grid.neighbors[k]!;
    if (j >= 0 && !ocean[j]) return true;
  }
  return false;
}

interface Basins {
  /** Basin index per cell, or -1. Hollows too shallow to matter are left out. */
  readonly id: Int32Array;
  /** Cells of each basin; the first is the one water leaves by. */
  readonly cells: readonly (readonly number[])[];
}

function findBasins(heightM: Float32Array, drainage: Drainage, sinkLevel: Float64Array): Basins {
  const { surfaceM, downstream, order, orderCount } = drainage;
  const id = new Int32Array(heightM.length).fill(-1);
  const found: number[][] = [];
  for (let n = 0; n < orderCount; n++) {
    const i = order[n]!;
    if (surfaceM[i]! <= heightM[i]! || !Number.isNaN(sinkLevel[i]!)) continue;
    const next = downstream[i]!;
    // Submerged cells drain along the flood route, so a basin is a tree.
    if (id[next]! >= 0 && surfaceM[next] === surfaceM[i]) {
      id[i] = id[next]!;
      found[id[i]!]!.push(i);
    } else {
      id[i] = found.length;
      found.push([i]);
    }
  }
  const kept: number[][] = [];
  for (const cells of found) {
    let depth = 0;
    for (const i of cells) depth = Math.max(depth, surfaceM[i]! - heightM[i]!);
    const keep = depth >= HYDROLOGY.minLakeDepthM;
    for (const i of cells) id[i] = keep ? kept.length : -1;
    if (keep) kept.push(cells);
  }
  return { id, cells: kept };
}

interface Flow {
  /** m³/s leaving each cell, or arriving where water stops. */
  readonly discharge: Float64Array;
  /** Basins that would evaporate more than they receive if full. */
  readonly starved: readonly number[];
}

function accumulate(
  drainage: Drainage, basins: Basins, runoff: Float64Array, lakeGain: Float64Array, sinkLevel: Float64Array,
): Flow {
  const { downstream, order, orderCount } = drainage;
  const discharge = new Float64Array(runoff.length);
  const starved: number[] = [];
  for (let n = orderCount - 1; n >= 0; n--) {
    const i = order[n]!;
    const basin = basins.id[i]!;
    discharge[i] = discharge[i]! + (basin >= 0 ? lakeGain[i]! : runoff[i]!);
    // Within a basin the running total may dip below zero; only what leaves
    // the last cell says whether the basin as a whole overflows.
    if (basin >= 0 && basins.cells[basin]![0] === i && discharge[i]! < 0) {
      starved.push(basin);
      continue;
    }
    if (Number.isNaN(sinkLevel[i]!)) {
      const next = downstream[i]!;
      discharge[next] = discharge[next]! + discharge[i]!;
    }
  }
  return { discharge, starved };
}

/** Finds the largest pool, grown from the deepest cell, that inflow can sustain. */
function shrinkLake(
  grid: Grid, heightM: Float32Array, basins: Basins, basin: number, flow: Flow,
  runoff: Float64Array, lakeGain: Float64Array, sinkLevel: Float64Array,
): void {
  const cells = basins.cells[basin]!;
  let fullLakeGain = 0, asGround = 0, deepest = cells[0]!;
  for (const i of cells) {
    fullLakeGain += lakeGain[i]!;
    asGround += runoff[i]!;
    if (heightM[i]! < heightM[deepest]!) deepest = i;
  }
  const inflow = flow.discharge[cells[0]!]! - fullLakeGain;

  let balance = inflow + asGround;
  const queue = new CellQueue(RING * cells.length + 1);
  const seen = new Set([deepest]);
  const pool: number[] = [];
  let level = heightM[deepest]!;
  queue.push(deepest, level);
  while (queue.length > 0) {
    const i = queue.pop();
    balance += lakeGain[i]! - runoff[i]!;
    if (pool.length > 0 && balance < 0) break;
    pool.push(i);
    level = Math.max(level, heightM[i]!);
    for (let k = RING * i; k < RING * i + RING; k++) {
      const j = grid.neighbors[k]!;
      if (j < 0 || seen.has(j) || basins.id[j] !== basin) continue;
      seen.add(j);
      queue.push(j, heightM[j]!);
    }
  }
  for (const i of pool) sinkLevel[i] = level;
}

function spreadClosedLakes(grid: Grid, sinkLevel: Float64Array, lake: Uint8Array): void {
  const stack: number[] = [];
  for (let i = 0; i < lake.length; i++) if (lake[i] === LAKE.closed) stack.push(i);
  while (stack.length > 0) {
    const i = stack.pop()!;
    for (let k = RING * i; k < RING * i + RING; k++) {
      const j = grid.neighbors[k]!;
      if (j >= 0 && lake[j] === LAKE.pan && sinkLevel[j] === sinkLevel[i]) {
        lake[j] = LAKE.closed;
        stack.push(j);
      }
    }
  }
}
