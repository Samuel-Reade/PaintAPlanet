import type { Biome } from './biomes.ts';

/** Direction of spin: 1 turns like Earth (toward the east), -1 the other way. */
export type Spin = 1 | -1;

export interface WorldSettings {
  /** Sea level relative to the terrain's own zero, m. */
  readonly seaLevelM: number;
  /** Shift in global temperature, °C. */
  readonly warmthC: number;
  readonly spin: Spin;
  /**
   * Whether wind and rain decide what grows where nobody painted, and where
   * rivers run. They connect the whole planet, so an edit can change places far
   * away. If false, latitude and height decide what grows, rivers and lakes are
   * only where they were drawn, and an edit changes only the land it touches.
   */
  readonly living: boolean;
}

export const DEFAULT_SETTINGS: WorldSettings = { seaLevelM: 0, warmthC: 0, spin: 1, living: true };

/** How far each setting may go, and the steps its slider moves in. */
export const SETTING_LIMITS = {
  seaLevelM: { min: -1000, max: 1000, step: 50 },
  warmthC: { min: -10, max: 10, step: 0.5 },
} as const;

/** This seed stands for the real Earth instead of generated land. */
export const EARTH_SEED = 0;
/** This seed stands for a planet without any land. Generated planets use smaller numbers. */
export const OCEAN_SEED = 2 ** 30;

/** The first three only move ground. The others also decide what covers it. */
export type Tool = 'raise' | 'lower' | 'smooth' | 'land' | 'water' | 'river' | 'biome';

/** Tools that cover every cell under the brush, measured from the sea level of the moment. */
export const draws = (tool: Tool): boolean => tool === 'land' || tool === 'water' || tool === 'biome';

export interface Brush {
  readonly tool: Tool;
  /** What the biome tool paints. Other tools have none. */
  readonly biome?: Biome;
  /** Whole steps of BRUSH.radiusStepKm. */
  readonly radius: number;
  /** Whole number, 1 to BRUSH.maxStrength. */
  readonly strength: number;
}

/** One press of the brush, from touch to release. All numbers are integers. */
export interface Stroke extends Brush {
  /** Sea level while drawing, m. Only for tools that need to know where the shore was. */
  readonly seaLevelM?: number;
  /** Encoded directions, u and v per point. A repeated point means lingering. */
  readonly points: readonly number[];
}

export interface World {
  /** Which land to start from: a generated planet, EARTH_SEED or OCEAN_SEED. */
  readonly seed: number;
  readonly settings: WorldSettings;
  readonly strokes: readonly Stroke[];
}
