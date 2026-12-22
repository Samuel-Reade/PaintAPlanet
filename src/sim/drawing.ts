import { BIOME } from './biomes.ts';
import { RIVER } from './constants.ts';

/** A river as the visitor drew it. Never modified, so its course is worked out only once. */
export interface RiverLine {
  /** Places along it from source to mouth: unit vectors, x, y and z of each. */
  readonly points: Float64Array;
  /** How much water it carries, 1 to BRUSH.maxStrength. */
  readonly strength: number;
}

/** What the visitor drew by hand. It outranks whatever the simulation would put there. */
export interface Drawing {
  /** Per cell, one of the BIOME values, or UNPAINTED where the simulation decides. */
  readonly paint: Uint8Array;
  /** Oldest first. */
  readonly rivers: RiverLine[];
  /** Per cell, how many rivers there were when fresh land or water last covered it. Those are gone from it. */
  readonly buried: Uint16Array;
}

export const UNPAINTED = 255;

export function emptyDrawing(cellCount: number): Drawing {
  return { paint: new Uint8Array(cellCount).fill(UNPAINTED), rivers: [], buried: new Uint16Array(cellCount) };
}

export function copyDrawing({ paint, rivers, buried }: Drawing): Drawing {
  return { paint: paint.slice(), rivers: rivers.slice(), buried: buried.slice() };
}

/** Paint that asks for sea. It only shows below sea level. */
export function isSeaPaint(paint: number): boolean {
  return paint === BIOME.ocean || paint === BIOME.seaIce;
}

/** Paint that asks for dry land. It only shows above sea level. */
export function isLandPaint(paint: number): boolean {
  return paint !== UNPAINTED && paint >= BIOME.ice;
}

/** Water in a drawn river, m³/s. */
export function drawnFlow(strength: number): number {
  return RIVER.drawnM3S * strength ** 2;
}
