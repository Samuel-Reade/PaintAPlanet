/** Direction of spin: 1 turns like Earth (toward the east), -1 the other way. */
export type Spin = 1 | -1;

export interface WorldSettings {
  /** Sea level relative to the terrain's own zero, m. */
  readonly seaLevelM: number;
  /** Shift in global temperature, °C. */
  readonly warmthC: number;
  readonly spin: Spin;
}

export const DEFAULT_SETTINGS: WorldSettings = { seaLevelM: 0, warmthC: 0, spin: 1 };

/** How far each setting may go, and the steps its slider moves in. */
export const SETTING_LIMITS = {
  seaLevelM: { min: -1000, max: 1000, step: 50 },
  warmthC: { min: -10, max: 10, step: 0.5 },
} as const;

/** This seed stands for the real Earth instead of generated land. */
export const EARTH_SEED = 0;

export type Tool = 'raise' | 'lower' | 'smooth';

export interface Brush {
  readonly tool: Tool;
  /** Whole steps of BRUSH.radiusStepKm. */
  readonly radius: number;
  /** Whole number, 1 to BRUSH.maxStrength. */
  readonly strength: number;
}

/** One press of the brush, from touch to release. All numbers are integers. */
export interface Stroke extends Brush {
  /** Encoded directions, u and v per point. A repeated point means lingering. */
  readonly points: readonly number[];
}

export interface World {
  /** Which land to start from: a generated planet, or EARTH_SEED. */
  readonly seed: number;
  readonly settings: WorldSettings;
  readonly strokes: readonly Stroke[];
}
