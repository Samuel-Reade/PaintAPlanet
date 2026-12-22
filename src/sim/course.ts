import { BIOME } from './biomes.ts';
import { PLANET_RADIUS_KM, RIVER } from './constants.ts';
import type { Drawing } from './drawing.ts';
import { nearestCell, RING, type Grid } from './grid.ts';

/**
 * A river drawn by hand. It cuts a bed along the drag that always runs
 * downhill, and puts a spring at the upper end. Step 6 then sends the water
 * down that bed like any other, so a drawn river can neither loop nor climb.
 *
 * A drag that starts on land flows the way it was drawn. One that starts at
 * sea is followed inland, and its far end becomes the source.
 */
export class RiverCourse {
  private readonly grid: Grid;
  private readonly elevation: Float32Array;
  private readonly drawing: Drawing;
  private readonly seaLevelM: number;
  private readonly strength: number;
  private readonly path: number[] = [];
  /** The ground and spring of each cell on the path before this river. */
  private readonly before = new Map<number, { readonly elevation: number; readonly spring: number }>();
  private last: readonly [number, number, number] | undefined;
  /** Whether any of the drag was over land. Without land there is no river. */
  flows = false;

  constructor(grid: Grid, elevation: Float32Array, drawing: Drawing, seaLevelM: number, strength: number) {
    this.grid = grid;
    this.elevation = elevation;
    this.drawing = drawing;
    this.seaLevelM = seaLevelM;
    this.strength = strength;
  }

  /** Continues the river to a place, passing through every cell on the way. */
  extend(to: readonly [number, number, number]): void {
    const from = this.last ?? to;
    this.last = to;
    const chord = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    const steps = Math.max(1, Math.ceil(courseSteps(this.grid.spacingKm, 2 * Math.asin(Math.min(1, chord / 2)))));
    const known = this.path.length;
    let cell = this.path.at(-1) ?? 0;
    for (let n = 1; n <= steps && this.path.length < RIVER.maxCells; n++) {
      const t = n / steps;
      const x = from[0] + (to[0] - from[0]) * t, y = from[1] + (to[1] - from[1]) * t, z = from[2] + (to[2] - from[2]) * t;
      cell = nearestCell(this.grid, x, y, z, cell);
      if (this.before.has(cell)) continue;
      this.before.set(cell, { elevation: this.elevation[cell]!, spring: this.drawing.spring[cell]! });
      this.path.push(cell);
    }
    if (this.path.length > known) this.cut();
  }

  /** Starts over from the untouched ground, because the source may have moved. */
  private cut(): void {
    const { elevation, seaLevelM, strength, before } = this, { paint, spring } = this.drawing;
    for (const [cell, was] of before) {
      elevation[cell] = was.elevation;
      spring[cell] = was.spring;
    }
    const isSea = (cell: number): boolean => elevation[cell]! < seaLevelM;
    const order = isSea(this.path[0]!) ? this.path.toReversed() : this.path;
    this.flows = false;
    let previous = -1;
    for (const cell of order) {
      if (isSea(cell)) {
        if (previous >= 0) return;
        continue;
      }
      if (paint[cell] === BIOME.lake) {
        // The lake takes the water in. A river that leaves it needs a source of its own.
        previous = -1;
        continue;
      }
      if (previous < 0) {
        spring[cell] = strength;
        this.flows = true;
      } else {
        const lowest = this.lowestAround(previous, cell);
        // Water on the shore runs straight into the sea, wherever the drag goes next.
        if (lowest < seaLevelM) return;
        elevation[cell] = Math.min(elevation[cell]!, Math.max(lowest - RIVER.fallM, seaLevelM + RIVER.lowestBedM));
      }
      previous = cell;
    }
  }

  /** The lowest ground water could reach from a cell, other than the way the river should go. */
  private lowestAround(cell: number, next: number): number {
    const { elevation } = this, { neighbors } = this.grid;
    let lowest = elevation[cell]!;
    for (let k = RING * cell; k < RING * cell + RING; k++) {
      const j = neighbors[k]!;
      if (j >= 0 && j !== next) lowest = Math.min(lowest, elevation[j]!);
    }
    return lowest;
  }
}

/** Steps that visit every cell along an angle, radians. */
export function courseSteps(spacingKm: number, angle: number): number {
  return (2.5 * angle * PLANET_RADIUS_KM) / spacingKm;
}
