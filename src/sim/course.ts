import { BIOME } from './biomes.ts';
import { PLANET_RADIUS_KM, RIVER } from './constants.ts';
import type { Drawing, RiverLine } from './drawing.ts';
import { nearestCell, RING, type Grid } from './grid.ts';

/** A drawn line as a smooth row of places close together. */
interface Course {
  readonly places: Float64Array;
  /** The cell each place lies in. */
  readonly cells: Int32Array;
}

const courses = new WeakMap<RiverLine, { readonly grid: Grid; readonly course: Course }>();

function courseOf(grid: Grid, line: RiverLine): Course {
  const known = courses.get(line);
  if (known?.grid === grid) return known.course;
  const course = findCourse(grid, line.points);
  courses.set(line, { grid, course });
  return course;
}

/** Fills the gaps between points, then evens out the corners. Both ends stay where they are. */
function findCourse(grid: Grid, points: Float64Array): Course {
  const row = [points[0]!, points[1]!, points[2]!];
  for (let p = 3; p < points.length; p += 3) {
    const steps = Math.ceil(chordKm(points, p - 3, p) / RIVER.stepKm);
    for (let n = 1; n <= steps; n++) {
      for (let c = 0; c < 3; c++) row.push(points[p - 3 + c]! + ((points[p + c]! - points[p - 3 + c]!) * n) / steps);
    }
  }
  let places = Float64Array.from(row);
  for (let pass = 0; pass < RIVER.smoothing; pass++) {
    const rough = places;
    places = rough.map((value, k) => (k < 3 || k >= rough.length - 3 ? value : (rough[k - 3]! + 2 * value + rough[k + 3]!) / 4));
  }
  const cells = new Int32Array(places.length / 3);
  let cell = 0;
  for (let n = 0; n < cells.length; n++) {
    const x = places[3 * n]!, y = places[3 * n + 1]!, z = places[3 * n + 2]!, length = Math.sqrt(x * x + y * y + z * z) || 1;
    places.set([x / length, y / length, z / length], 3 * n);
    cells[n] = cell = nearestCell(grid, x, y, z, cell);
  }
  return { places, cells };
}

function chordKm(points: Float64Array, a: number, b: number): number {
  const x = points[a]! - points[b]!, y = points[a + 1]! - points[b + 1]!, z = points[a + 2]! - points[b + 2]!;
  return Math.sqrt(x * x + y * y + z * z) * PLANET_RADIUS_KM;
}

/** A stretch of a drawn river that runs over land. */
export interface Reach {
  readonly strength: number;
  /** Unit vectors from the upper to the lower end, x, y and z of each. */
  readonly places: readonly number[];
  readonly cells: readonly number[];
  /** Whether it comes out of a lake or the sea instead of a spring. */
  readonly fromWater: boolean;
  /** The water it runs into, or -1 if it stops on land. */
  readonly into: number;
}

/** The parts of the drawn rivers that show: not under water, and not covered by newer land or water. */
export function findReaches(grid: Grid, { rivers, buried }: Drawing, isWater: (cell: number) => boolean): Reach[] {
  const found: Reach[] = [];
  rivers.forEach((line, age) => {
    const { places, cells } = courseOf(grid, line);
    const shows = (n: number): boolean => buried[cells[n]!]! <= age && !isWater(cells[n]!);
    for (let n = 0; n < cells.length; n++) {
      if (!shows(n)) continue;
      const first = n;
      while (n < cells.length && shows(n)) n++;
      const row = [...places.subarray(3 * first, 3 * n)], own = [...cells.subarray(first, n)];
      const fromWater = first > 0 && isWater(cells[first - 1]!), into = n < cells.length && isWater(cells[n]!) ? cells[n]! : -1;
      if (fromWater) {
        row.unshift(...shoreBetween(grid, places, first, first - 1, isWater));
        own.unshift(own[0]!);
      }
      if (into >= 0) {
        row.push(...shoreBetween(grid, places, n - 1, n, isWater));
        own.push(own.at(-1)!);
      }
      if (own.length > 1) found.push({ strength: line.strength, places: row, cells: own, fromWater, into });
    }
  });
  return found;
}

/** Where a course crosses the shore between a place on land and the next one in the water. */
function shoreBetween(grid: Grid, places: Float64Array, land: number, water: number, isWater: (cell: number) => boolean): number[] {
  const at = (share: number): number[] => [0, 1, 2].map((c) => places[3 * land + c]! * (1 - share) + places[3 * water + c]! * share);
  let near = 0, far = 1;
  for (let round = 0; round < 5; round++) {
    const middle = (near + far) / 2, [x, y, z] = at(middle);
    if (isWater(nearestCell(grid, x!, y!, z!))) far = middle;
    else near = middle;
  }
  return at(near);
}

/**
 * Draws one river. The line itself is what shows. The ground below it is cut
 * into a bed that runs downhill, so that in a living climate the rain that
 * reaches it follows the same way.
 *
 * A drag flows the way it was drawn. One that starts at sea and ends on land is
 * a river followed inland, so its far end is the source.
 */
export class RiverCourse {
  private readonly grid: Grid;
  private readonly elevation: Float32Array;
  private readonly drawing: Drawing;
  private readonly seaLevelM: number;
  private readonly strength: number;
  /** Rivers drawn before this one. */
  private readonly older: number;
  private readonly points: number[] = [];
  /** The ground before the valley was cut, m. */
  private readonly before = new Map<number, number>();

  constructor(grid: Grid, elevation: Float32Array, drawing: Drawing, seaLevelM: number, strength: number) {
    this.grid = grid;
    this.elevation = elevation;
    this.drawing = drawing;
    this.seaLevelM = seaLevelM;
    this.strength = strength;
    this.older = drawing.rivers.length;
  }

  /** Whether any of the line is over land. Without land there is no river. */
  get flows(): boolean {
    return this.drawing.rivers.length > this.older;
  }

  /** Continues the line. Its bed is cut anew, because its source may have moved. */
  extend(places: readonly (readonly [number, number, number])[]): void {
    const { grid, elevation, drawing, points, before, older, strength } = this;
    for (const place of places) points.push(...place);
    for (const [cell, height] of before) elevation[cell] = height;
    before.clear();
    drawing.rivers.length = older;

    const isSea = (cell: number): boolean => elevation[cell]! < this.seaLevelM;
    const ends = [0, points.length - 3].map((p) => isSea(nearestCell(grid, points[p]!, points[p + 1]!, points[p + 2]!)));
    const line: RiverLine = { points: Float64Array.from(ends[0] && !ends[1] ? upstream(points) : points), strength };
    const { cells } = courseOf(grid, line);
    if (cells.length < 2 || cells.every((cell) => isSea(cell) || drawing.paint[cell] === BIOME.lake)) return;
    this.cutBed(cells, isSea);
    this.openValley();
    drawing.rivers.push(line);
  }

  private cutBed(cells: Int32Array, isSea: (cell: number) => boolean): void {
    const { elevation, before, seaLevelM } = this;
    let above = -1;
    for (const cell of cells) {
      if (cell === above) continue;
      if (isSea(cell) || this.drawing.paint[cell] === BIOME.lake) {
        above = -1;
        continue;
      }
      if (!before.has(cell)) before.set(cell, elevation[cell]!);
      if (above >= 0) {
        const lowest = Math.min(seaLevelM + RIVER.lowestBedM, elevation[above]!);
        elevation[cell] = Math.min(elevation[cell]!, Math.max(lowest, this.lowestAround(above, cell) - RIVER.fallM));
      }
      above = cell;
    }
  }

  /** Lowers mountains beside the bed until its sides are gentle enough to see the river. */
  private openValley(): void {
    const { elevation, before } = this, { neighbors, spacingKm } = this.grid;
    // Grows while it is read, until no side is too steep.
    const cells = [...before.keys()];
    for (const cell of cells) {
      const highest = elevation[cell]! + RIVER.valleyRise * spacingKm;
      for (let k = RING * cell; k < RING * cell + RING; k++) {
        const j = neighbors[k]!;
        if (j < 0 || elevation[j]! <= highest) continue;
        if (!before.has(j)) before.set(j, elevation[j]!);
        elevation[j] = highest;
        cells.push(j);
      }
    }
  }

  /** The lowest land water could reach from a cell, other than the way the river should go. */
  private lowestAround(cell: number, next: number): number {
    const { elevation, seaLevelM } = this, { neighbors } = this.grid;
    let lowest = elevation[cell]!;
    for (let k = RING * cell; k < RING * cell + RING; k++) {
      const j = neighbors[k]!;
      if (j >= 0 && j !== next && elevation[j]! >= seaLevelM) lowest = Math.min(lowest, elevation[j]!);
    }
    return lowest;
  }
}

function upstream(points: readonly number[]): number[] {
  const turned: number[] = [];
  for (let p = points.length - 3; p >= 0; p -= 3) turned.push(points[p]!, points[p + 1]!, points[p + 2]!);
  return turned;
}
