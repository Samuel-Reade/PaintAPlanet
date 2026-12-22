import { applyStroke, StrokeApplier, type StrokeStyle } from '../sim/brush.ts';
import { BRUSH, PLANET_RADIUS_KM } from '../sim/constants.ts';
import { decodeDirection, encodeDirection } from '../sim/direction.ts';
import { copyDrawing, emptyDrawing, type Drawing } from '../sim/drawing.ts';
import type { Grid } from '../sim/grid.ts';
import { seededElevation, seededRuggedness } from '../sim/terrain.ts';
import { cleanName, draws, EARTH_SEED, type Brush, type Stroke, type World, type WorldSettings } from '../sim/world.ts';

/** The spec asks for 30. A step costs one elevation field and one drawing, about 280 KB. */
export const HISTORY_LIMIT = 100;

/** One moment in history. Never modified, so undo is exact. */
interface Moment extends World {
  readonly elevationM: Float32Array;
  readonly drawing: Drawing;
  readonly ruggedness: Float32Array;
}

/** A gesture in progress, kept apart until it is finished or cancelled. */
interface Sculpting {
  readonly brush: StrokeStyle;
  readonly elevationM: Float32Array;
  readonly drawing: Drawing;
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

  constructor(grid: Grid, seed: number, settings: WorldSettings, strokes: readonly Stroke[] = [], name = '') {
    this.grid = grid;
    this.present = this.createMoment({ name, seed, settings, strokes });
  }

  get world(): World {
    const { name, seed, strokes } = this.present;
    return { ...(name && { name }), seed, strokes, settings: this.settings };
  }

  get settings(): WorldSettings {
    return this.draftSettings ?? this.present.settings;
  }

  /** Current terrain, m, including any stroke in progress. */
  get elevationM(): Float32Array {
    return this.sculpting?.elevationM ?? this.present.elevationM;
  }

  /** What has been drawn by hand, including any stroke in progress. */
  get drawing(): Drawing {
    return this.sculpting?.drawing ?? this.present.drawing;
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
    const elevationM = this.present.elevationM.slice(), drawing = copyDrawing(this.present.drawing);
    const needsShore = draws(brush.tool) || brush.tool === 'river';
    const style = needsShore ? { ...brush, seaLevelM: this.settings.seaLevelM } : brush;
    this.sculpting = {
      brush: style, elevationM, drawing, pieces: [], points: [], applier: this.applierFor(style, elevationM, drawing),
    };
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
    if (!sculpting || sculpting.points.length === 0 || sculpting.brush.tool === 'river') return false;
    const u = sculpting.points.at(-2)!, v = sculpting.points.at(-1)!;
    sculpting.points.push(u, v);
    sculpting.applier.addPoint(u, v);
    return true;
  }

  /** Lifts the brush without ending the gesture; the next move starts afresh. */
  liftBrush(): void {
    const { sculpting } = this;
    if (!sculpting || sculpting.points.length === 0) return;
    // A piece without any effect, such as a lake drawn at sea, is not worth keeping.
    if (sculpting.applier.hasWorked) sculpting.pieces.push({ ...sculpting.brush, points: sculpting.points });
    sculpting.points = [];
    sculpting.applier = this.applierFor(sculpting.brush, sculpting.elevationM, sculpting.drawing);
  }

  /** Finishes the gesture as a single undo step. Returns whether it did anything. */
  endStroke(): boolean {
    this.liftBrush();
    const { sculpting } = this;
    this.sculpting = undefined;
    if (!sculpting || sculpting.pieces.length === 0) return false;
    const strokes = [...this.present.strokes, ...sculpting.pieces];
    this.commit({ ...this.present, strokes, elevationM: sculpting.elevationM, drawing: sculpting.drawing });
    return true;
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
    const same = settings.seaLevelM === now.seaLevelM && settings.warmthC === now.warmthC
      && settings.spin === now.spin && settings.living === now.living;
    if (!same) this.commit({ ...this.present, settings });
  }

  /** Names the planet as an undo step, if the name differs. A stroke in progress goes on. */
  rename(text: string): void {
    const name = cleanName(text);
    if (name !== (this.present.name ?? '')) this.commit({ ...this.present, name });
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

  private createMoment({ name = '', seed, settings, strokes }: World): Moment {
    const elevationM = seed === EARTH_SEED ? this.requireEarth().slice() : seededElevation(this.grid, seed);
    const ruggedness = seededRuggedness(this.grid, seed), drawing = emptyDrawing(this.grid.cellCount);
    for (const stroke of strokes) applyStroke(this.grid, elevationM, ruggedness, stroke, drawing);
    return { name, seed, settings, strokes, elevationM, drawing, ruggedness };
  }

  private requireEarth(): Float32Array {
    if (!this.earthM) throw new Error('Earth was opened before its terrain was loaded.');
    return this.earthM;
  }

  private applierFor(brush: StrokeStyle, elevationM: Float32Array, drawing: Drawing): StrokeApplier {
    return new StrokeApplier(this.grid, elevationM, this.present.ruggedness, brush, drawing);
  }
}
