import type { Drawing } from '../sim/drawing.ts';
import type { Observed } from '../sim/observed.ts';
import type { Climate } from '../sim/simulate.ts';
import type { WorldSettings } from '../sim/world.ts';

/** Asks for the climate of one version of the world. */
export interface ClimateRequest {
  /** Rises with every request. */
  readonly id: number;
  readonly gridLevel: number;
  readonly elevationM: Float32Array;
  /** Left out where nothing has been drawn. */
  readonly drawing?: Drawing;
  readonly settings: WorldSettings;
  /** For the real Earth, what it is like without edits. */
  readonly observed?: Observed;
  /** True while the visitor is mid-change: only a preview is worth making. */
  readonly live: boolean;
}

export type Quality = 'preview' | 'full';

export type ClimateReply =
  | { readonly id: number; readonly quality: Quality; readonly climate: Climate }
  | { readonly id: number; readonly error: string };
