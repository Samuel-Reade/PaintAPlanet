import { BIOME } from './biomes.ts';
import { BRUSH, PLANET_RADIUS_KM } from './constants.ts';
import { RiverCourse } from './course.ts';
import { decodeDirection } from './direction.ts';
import { emptyDrawing, UNPAINTED, type Drawing } from './drawing.ts';
import { nearestCell, RING, type Grid } from './grid.ts';
import { draws, type Stroke } from './world.ts';

/** A stroke before it has been drawn. */
export type StrokeStyle = Omit<Stroke, 'points'>;

/**
 * Applies a stroke point by point. Live sculpting and replaying a finished
 * stroke both go through here, so they always give the same terrain.
 */
export class StrokeApplier {
  private readonly grid: Grid;
  private readonly elevation: Float32Array;
  private readonly ruggedness: Float32Array;
  private readonly brush: StrokeStyle;
  private readonly drawing: Drawing;
  private readonly seaLevelM: number;
  /** What the drawing tools leave on a cell. */
  private readonly cover: number;
  private readonly course: RiverCourse | undefined;
  /** Brush radius as an angle, radians. */
  private readonly reach: number;
  private readonly spacing: number;
  private last: [number, number, number] | undefined;
  /** Angle still to travel before the next dab. */
  private untilDab = 0;
  private nearest = 0;
  /** Scratch: cells under the current dab and how strongly it affects them. */
  private readonly cells: number[] = [];
  private readonly weights: number[] = [];
  private readonly seen = new Set<number>();
  private worked = false;

  constructor(
    grid: Grid, elevation: Float32Array, ruggedness: Float32Array, brush: StrokeStyle, drawing = emptyDrawing(grid.cellCount),
  ) {
    this.grid = grid;
    this.elevation = elevation;
    this.ruggedness = ruggedness;
    this.brush = brush;
    this.drawing = drawing;
    this.seaLevelM = brush.seaLevelM ?? 0;
    this.cover = brush.tool === 'water' ? BIOME.ocean : brush.biome ?? UNPAINTED;
    if (brush.tool === 'river') this.course = new RiverCourse(grid, elevation, drawing, this.seaLevelM, brush.strength);
    this.reach = (brush.radius * BRUSH.radiusStepKm) / PLANET_RADIUS_KM;
    this.spacing = this.reach * BRUSH.spacing;
  }

  /** Whether the stroke did anything. Lakes and rivers need land, and there may be none. */
  get hasWorked(): boolean {
    return this.course?.flows ?? this.worked;
  }

  /** Draws a whole stroke at once. */
  replay(points: readonly number[]): void {
    if (this.course) {
      const places: [number, number, number][] = [];
      for (let p = 0; p < points.length; p += 2) places.push(decodeDirection(points[p]!, points[p + 1]!));
      this.course.extend(places);
      return;
    }
    for (let p = 0; p < points.length; p += 2) this.addPoint(points[p]!, points[p + 1]!);
  }

  /** Continues the stroke to an encoded place, or lingers if it has not moved. */
  addPoint(u: number, v: number): void {
    const to = decodeDirection(u, v);
    if (this.course) {
      this.course.extend([to]);
      return;
    }
    const from = this.last;
    this.last = to;
    if (!from || (from[0] === to[0] && from[1] === to[1] && from[2] === to[2])) {
      this.dab(...to, from !== undefined);
      if (!from) this.untilDab = this.spacing;
      return;
    }
    const [ax, ay, az] = from, [bx, by, bz] = to;
    const cross = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    const angle = Math.atan2(cross, ax * bx + ay * by + az * bz);
    for (; this.untilDab <= angle; this.untilDab += this.spacing) {
      // Walk along the great circle between the two points.
      const a = Math.sin(angle - this.untilDab) / cross, b = Math.sin(this.untilDab) / cross;
      this.dab(ax * a + bx * b, ay * a + by * b, az * a + bz * b);
    }
    this.untilDab -= angle;
  }

  private dab(x: number, y: number, z: number, lingers = false): void {
    this.collectCells(x, y, z);
    if (draws(this.brush.tool)) {
      this.draw(lingers);
      return;
    }
    this.worked = true;
    if (this.brush.tool === 'smooth') this.smooth();
    else this.move(this.brush.tool === 'raise' ? raiseRate : lowerRate, this.brush.tool === 'raise');
  }

  private collectCells(x: number, y: number, z: number): void {
    const { centers, neighbors } = this.grid;
    const { cells, weights, seen } = this;
    cells.length = 0;
    weights.length = 0;
    seen.clear();
    this.nearest = nearestCell(this.grid, x, y, z, this.nearest);
    const chord = 2 - 2 * Math.cos(this.reach); // squared distance at the rim
    const visit = (cell: number): void => {
      seen.add(cell);
      const dx = centers[3 * cell]! - x, dy = centers[3 * cell + 1]! - y, dz = centers[3 * cell + 2]! - z;
      const t = (dx * dx + dy * dy + dz * dz) / chord;
      if (t >= 1) return;
      cells.push(cell);
      weights.push((1 - t) ** 2);
    };
    visit(this.nearest);
    if (cells.length === 0) {
      // The smallest brush can fall between the cells of the coarser grid.
      cells.push(this.nearest);
      weights.push(1);
    }
    for (let head = 0; head < cells.length; head++) {
      for (let k = RING * cells[head]!; k < RING * cells[head]! + RING; k++) {
        const j = neighbors[k]!;
        if (j >= 0 && !seen.has(j)) visit(j);
      }
    }
  }

  private move(rate: (height: number) => number, rugged: boolean): void {
    const amount = this.brush.strength * BRUSH.metresPerStrength;
    for (let n = 0; n < this.cells.length; n++) {
      const i = this.cells[n]!;
      const height = this.elevation[i]!;
      const share = this.weights[n]! * (rugged ? this.ruggedness[i]! : 1);
      this.elevation[i] = height + amount * share * rate(height);
    }
  }

  /**
   * Covers every cell under the brush, right up to its outline. Land comes out
   * of the sea at once and then grows the longer the brush works on it. Water
   * does the same downwards.
   */
  private draw(lingers: boolean): void {
    const { elevation, ruggedness, cells, weights, cover, seaLevelM } = this, { paint, rivers, buried } = this.drawing;
    const amount = this.brush.strength * BRUSH.drawMetresPerStrength * (lingers ? BRUSH.lingerBoost : 1);
    const isLand = cover >= BIOME.ice;
    for (let n = 0; n < cells.length; n++) {
      const i = cells[n]!, change = amount * weights[n]!;
      let height = elevation[i]! - seaLevelM;
      if (isLand) {
        height = height < 0 ? BRUSH.landfallM * ruggedness[i]! : height + change * ruggedness[i]! * raiseRate(height);
      } else if (cover === BIOME.lake) {
        // A lake needs land to lie in.
        if (height < 0) continue;
        height = Math.max(BRUSH.lowestLakeM, height - change);
      } else {
        const isShallow = height > -BRUSH.shallowM;
        if (isShallow) height = -BRUSH.shallowM;
        else if (cover === BIOME.ocean) height -= BRUSH.deepening * change * Math.max(0, 1 - (height / BRUSH.floorM) ** 2);
      }
      elevation[i] = height + seaLevelM;
      paint[i] = cover;
      this.worked = true;
      // Biomes go over a river without stopping it. Fresh land or water wipes it out.
      if (cover === UNPAINTED || !isLand) buried[i] = rivers.length;
    }
    if (isLand) this.addShelf();
  }

  /** Surrounds new land with shallows, so it does not stand in the deep like a pillar. */
  private addShelf(): void {
    const { elevation, cells, seaLevelM } = this, { neighbors, spacingKm } = this.grid;
    const reached = new Set(cells);
    let edge: readonly number[] = cells;
    for (let km = 0; km < BRUSH.shelfKm; km += spacingKm) {
      const depth = BRUSH.shallowM + (BRUSH.shelfDepthM - BRUSH.shallowM) * (km / BRUSH.shelfKm);
      const next: number[] = [];
      for (const i of edge) {
        for (let k = RING * i; k < RING * i + RING; k++) {
          const j = neighbors[k]!;
          if (j < 0 || reached.has(j)) continue;
          reached.add(j);
          next.push(j);
          if (elevation[j]! < seaLevelM - depth) elevation[j] = seaLevelM - depth;
        }
      }
      edge = next;
    }
  }

  /** Blurs by a distance set in km, so it looks alike on every grid. */
  private smooth(): void {
    const { neighbors, spacingKm } = this.grid;
    const widthKm = this.brush.radius * BRUSH.radiusStepKm * BRUSH.smoothing;
    const strength = this.brush.strength / (BRUSH.maxStrength / 2);
    const target = (strength * (widthKm / spacingKm) ** 2) / 3;
    const passes = Math.ceil(target * 7);
    const change = new Float64Array(this.cells.length);
    for (let pass = 0; pass < passes; pass++) {
      for (let n = 0; n < this.cells.length; n++) {
        const i = this.cells[n]!;
        const own = this.elevation[i]!;
        let sum = 0;
        for (let k = RING * i; k < RING * i + RING; k++) {
          const j = neighbors[k]!;
          if (j >= 0) sum += this.elevation[j]! - own;
        }
        change[n] = (sum * target * this.weights[n]!) / passes;
      }
      for (let n = 0; n < this.cells.length; n++) {
        this.elevation[this.cells[n]!] = this.elevation[this.cells[n]!]! + change[n]!;
      }
    }
  }
}

/** Raising slows near the ceiling and speeds up on the deep sea floor. */
function raiseRate(height: number): number {
  if (height >= 0) return Math.max(0, 1 - (height / BRUSH.ceilingM) ** 2);
  return 1 + (BRUSH.seaFloorBoost - 1) * Math.min(1, -height / BRUSH.fullCutM);
}

/** Lowering is quick on mountains, gentle on plains, and stops at the floor. */
function lowerRate(height: number): number {
  if (height >= 0) return -(BRUSH.lowlandCut + (1 - BRUSH.lowlandCut) * Math.min(1, height / BRUSH.fullCutM));
  return -BRUSH.lowlandCut * Math.max(0, 1 - (height / BRUSH.floorM) ** 2);
}

/** Replays a finished stroke in place. */
export function applyStroke(
  grid: Grid, elevation: Float32Array, ruggedness: Float32Array, stroke: Stroke, drawing?: Drawing,
): void {
  new StrokeApplier(grid, elevation, ruggedness, stroke, drawing).replay(stroke.points);
}
