import { BRUSH, PLANET_RADIUS_KM } from './constants.ts';
import { decodeDirection } from './direction.ts';
import { nearestCell, RING, type Grid } from './grid.ts';
import type { Brush, Stroke } from './world.ts';

/**
 * Applies a stroke point by point. Live sculpting and replaying a finished
 * stroke both go through here, so they always give the same terrain.
 */
export class StrokeApplier {
  private readonly grid: Grid;
  private readonly elevation: Float32Array;
  private readonly ruggedness: Float32Array;
  private readonly brush: Brush;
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

  constructor(grid: Grid, elevation: Float32Array, ruggedness: Float32Array, brush: Brush) {
    this.grid = grid;
    this.elevation = elevation;
    this.ruggedness = ruggedness;
    this.brush = brush;
    this.reach = (brush.radius * BRUSH.radiusStepKm) / PLANET_RADIUS_KM;
    this.spacing = this.reach * BRUSH.spacing;
  }

  /** Continues the stroke to an encoded place, or lingers if it has not moved. */
  addPoint(u: number, v: number): void {
    const to = decodeDirection(u, v);
    const from = this.last;
    this.last = to;
    if (!from || (from[0] === to[0] && from[1] === to[1] && from[2] === to[2])) {
      this.dab(...to);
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

  private dab(x: number, y: number, z: number): void {
    this.collectCells(x, y, z);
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

/** Replays a finished stroke onto an elevation field in place. */
export function applyStroke(grid: Grid, elevation: Float32Array, ruggedness: Float32Array, stroke: Stroke): void {
  const applier = new StrokeApplier(grid, elevation, ruggedness, stroke);
  for (let p = 0; p < stroke.points.length; p += 2) applier.addPoint(stroke.points[p]!, stroke.points[p + 1]!);
}
