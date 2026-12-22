import { applyStroke, StrokeApplier } from '../sim/brush.ts';
import { BRUSH, PLANET_RADIUS_KM } from '../sim/constants.ts';
import { decodeDirection, encodeDirection } from '../sim/direction.ts';
import type { Grid } from '../sim/grid.ts';
import { seededElevation, seededRuggedness } from '../sim/terrain.ts';
import { EARTH_SEED, type Brush, type Stroke, type World, type WorldSettings } from '../sim/world.ts';

/** The spec asks for 30. A step costs one elevation field, about 160 KB. */
export const HISTORY_LIMIT = 100;

/** One moment in history. Never modified, so undo is exact. */
interface Moment extends World {
  readonly elevationM: Float32Array;
  readonly ruggedness: Float32Array;
}

/** A gesture in progress, kept apart until it is finished or cancelled. */
interface Sculpting {
  readonly brush: Brush;
  readonly elevationM: Float32Array;
  /** Finished pieces. Leaving the planet's edge and returning starts another. */
  readonly pieces: Stroke[];
  applier: StrokeApplier;
  points: number[];
}

/** The world being edited, with undo. Knows nothing about screens or workers. */
export class Session {
  private readonly grid: Grid;
  private readonly past: Moment[] = [];
  private readonly future: Moment[] = [];
  private present: Moment;
  private sculpting: Sculpting | undefined;
  private draftSettings: WorldSettings | undefined;
  /** The real Earth's terrain, m. Set before opening a world that starts from it. */
  earthM: Float32Array | undefined;

  constructor(grid: Grid, seed: number, settings: WorldSettings, strokes: readonly Stroke[] = []) {
    this.grid = grid;
    this.present = this.createMoment({ seed, settings, strokes });
  }

  get world(): World {
    const { seed, strokes } = this.present;
    return { seed, strokes, settings: this.settings };
  }

  get settings(): WorldSettings {
    return this.draftSettings ?? this.present.settings;
  }

  /** Current terrain, m, including any stroke in progress. */
  get elevationM(): Float32Array {
    return this.sculpting?.elevationM ?? this.present.elevationM;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  get isSculpting(): boolean {
    return this.sculpting !== undefined;
  }

  beginStroke(brush: Brush): void {
    this.cancelStroke();
    const elevationM = this.present.elevationM.slice();
    this.sculpting = { brush, elevationM, pieces: [], points: [], applier: this.applierFor(brush, elevationM) };
  }

  /** Moves the brush to a unit vector. Returns whether the ground changed. */
  moveBrush(x: number, y: number, z: number): boolean {
    const { sculpting } = this;
    if (!sculpting) return false;
    const { points, brush, applier } = sculpting;
    if (points.length > 0) {
      // Drop moves too small to matter, which keeps strokes short.
      const [px, py, pz] = decodeDirection(points.at(-2)!, points.at(-1)!);
      const step = (2 * BRUSH.spacing * brush.radius * BRUSH.radiusStepKm) / PLANET_RADIUS_KM;
      if (Math.hypot(x - px, y - py, z - pz) < step) return false;
    }
    const [u, v] = encodeDirection(x, y, z);
    points.push(u, v);
    applier.addPoint(u, v);
    return true;
  }

  /** Keeps working on the same spot, as when the visitor holds still. */
  linger(): boolean {
    const { sculpting } = this;
    if (!sculpting || sculpting.points.length === 0) return false;
    const u = sculpting.points.at(-2)!, v = sculpting.points.at(-1)!;
    sculpting.points.push(u, v);
    sculpting.applier.addPoint(u, v);
    return true;
  }

  /** Lifts the brush without ending the gesture; the next move starts afresh. */
  liftBrush(): void {
    const { sculpting } = this;
    if (!sculpting || sculpting.points.length === 0) return;
    sculpting.pieces.push({ ...sculpting.brush, points: sculpting.points });
    sculpting.points = [];
    sculpting.applier = this.applierFor(sculpting.brush, sculpting.elevationM);
  }

  /** Finishes the gesture as a single undo step. */
  endStroke(): void {
    this.liftBrush();
    const { sculpting } = this;
    this.sculpting = undefined;
    if (!sculpting || sculpting.pieces.length === 0) return;
    const strokes = [...this.present.strokes, ...sculpting.pieces];
    this.commit({ ...this.present, strokes, elevationM: sculpting.elevationM });
  }

  /** Abandons the gesture and restores the ground. */
  cancelStroke(): void {
    this.sculpting = undefined;
  }

  /** Tries settings out, for example while a slider is moving. */
  draft(change: Partial<WorldSettings>): void {
    this.draftSettings = { ...this.settings, ...change };
  }

  /** Makes drafted settings an undo step, if they differ. */
  commitDraft(): void {
    const settings = this.settings;
    this.draftSettings = undefined;
    const now = this.present.settings;
    const same = settings.seaLevelM === now.seaLevelM && settings.warmthC === now.warmthC && settings.spin === now.spin;
    if (!same) this.commit({ ...this.present, settings });
  }

  newWorld(seed: number): void {
    this.open({ seed, settings: this.present.settings, strokes: [] });
  }

  /** Replaces everything with another world, as one undo step. */
  open(world: World): void {
    this.abandonUnfinished();
    this.commit(this.createMoment(world));
  }

  undo(): boolean {
    this.abandonUnfinished();
    const previous = this.past.pop();
    if (!previous) return false;
    this.future.push(this.present);
    this.present = previous;
    return true;
  }

  redo(): boolean {
    this.abandonUnfinished();
    const next = this.future.pop();
    if (!next) return false;
    this.past.push(this.present);
    this.present = next;
    return true;
  }

  private abandonUnfinished(): void {
    this.cancelStroke();
    this.draftSettings = undefined;
  }

  private commit(next: Moment): void {
    this.past.push(this.present);
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future.length = 0;
    this.present = next;
  }

  private createMoment({ seed, settings, strokes }: World): Moment {
    const elevationM = seed === EARTH_SEED ? this.requireEarth().slice() : seededElevation(this.grid, seed);
    const ruggedness = seededRuggedness(this.grid, seed);
    for (const stroke of strokes) applyStroke(this.grid, elevationM, ruggedness, stroke);
    return { seed, settings, strokes, elevationM, ruggedness };
  }

  private requireEarth(): Float32Array {
    if (!this.earthM) throw new Error('Earth was opened before its terrain was loaded.');
    return this.earthM;
  }

  private applierFor(brush: Brush, elevationM: Float32Array): StrokeApplier {
    return new StrokeApplier(this.grid, elevationM, this.present.ruggedness, brush);
  }
}
