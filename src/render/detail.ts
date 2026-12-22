/** How finely the planet is drawn. The climate behind it stays the same. */
export interface Detail {
  /** Share of the screen's own pixels to draw, along each side. */
  readonly sharpness: number;
  /** Grid cells that may carry a tree or a peak. Fewer means a thinner forest. */
  readonly propCells: number;
  readonly clouds: number;
}

/** From finest to coarsest. Prop cells match the grid's own coarser levels, so trees stay evenly spread. */
export const DETAILS: readonly Detail[] = [
  { sharpness: 1, propCells: 10_242, clouds: 30 },
  { sharpness: 0.7, propCells: 10_242, clouds: 20 },
  { sharpness: 0.5, propCells: 2562, clouds: 12 },
];

/** Frames further apart than this feel slow, ms. About 40 a second. */
const SLOW_MS = 25;
/** Frames closer than this leave room to try more detail, ms. */
const SMOOTH_MS = 18;
/** Time over which frames are judged together, ms. */
const WINDOW_MS = 1500;
/** Less detail has to shorten frames at least this much to be worth it. */
const WORTHWHILE = 0.85;
/** Windows to wait before trying again. Doubles whenever a try fails. */
const FIRST_WAIT = 10;

/**
 * Watches the time between frames and picks a detail level to match.
 *
 * Every change is a trial. If less detail does not help, something else is slow,
 * such as a phone saving power at 30 frames a second, so the detail comes back.
 */
export class DetailGovernor {
  private readonly levels: number;
  private readonly choose: (level: number) => void;
  private gaps: number[] = [];
  private lastFrame: number | undefined;
  private windowStart = 0;
  private trial: { readonly from: number; readonly gap: number } | undefined;
  private wait = FIRST_WAIT;
  /** Windows left before less detail is tried again. */
  private resting = 0;
  /** Smooth windows in a row, which earn a try at more detail. */
  private calm = 0;
  level = 0;

  constructor(levels: number, choose: (level: number) => void) {
    this.levels = levels;
    this.choose = choose;
  }

  /** Begins at a level other than the finest. */
  start(level: number): void {
    this.change(level);
  }

  /** Call with the time of every frame drawn, ms. */
  frame(now: number): void {
    if (this.lastFrame === undefined) this.windowStart = now;
    else this.gaps.push(now - this.lastFrame);
    this.lastFrame = now;
    if (now - this.windowStart < WINDOW_MS) return;
    const sorted = this.gaps.sort((a, b) => a - b);
    this.forget();
    this.judge(sorted[sorted.length >> 1]!);
  }

  /** Drops the frames seen so far, for example after the page was hidden. */
  forget(): void {
    this.gaps = [];
    this.lastFrame = undefined;
  }

  private judge(gap: number): void {
    const { trial } = this;
    this.trial = undefined;
    if (trial) {
      const wasLowered = this.level > trial.from;
      if (wasLowered ? gap > WORTHWHILE * trial.gap : gap > SLOW_MS) {
        this.resting = wasLowered ? this.wait : 0;
        this.wait *= 2;
        this.change(trial.from);
        return;
      }
    }
    this.calm = gap < SMOOTH_MS ? this.calm + 1 : 0;
    if (gap > SLOW_MS && this.level < this.levels - 1) {
      if (this.resting > 0) this.resting--;
      else this.try(this.level + 1, gap);
    } else if (this.level > 0 && this.calm >= this.wait) {
      this.try(this.level - 1, gap);
    }
  }

  private try(level: number, gap: number): void {
    this.trial = { from: this.level, gap };
    this.change(level);
  }

  private change(level: number): void {
    this.level = level;
    this.calm = 0;
    this.choose(level);
  }
}
