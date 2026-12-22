import { BIOME } from './biomes.ts';
import { RIVER } from './constants.ts';

/** What the visitor drew by hand, per cell. It outranks whatever the simulation would put there. */
export interface Drawing {
  /** One of the BIOME values, or UNPAINTED where the simulation decides. */
  readonly paint: Uint8Array;
  /** Strength of the spring the river tool left here, or 0. */
  readonly spring: Uint8Array;
}

export const UNPAINTED = 255;

export function emptyDrawing(cellCount: number): Drawing {
  return { paint: new Uint8Array(cellCount).fill(UNPAINTED), spring: new Uint8Array(cellCount) };
}

export function copyDrawing({ paint, spring }: Drawing): Drawing {
  return { paint: paint.slice(), spring: spring.slice() };
}

/** Paint that asks for sea. It only shows below sea level. */
export function isSeaPaint(paint: number): boolean {
  return paint === BIOME.ocean || paint === BIOME.seaIce;
}

/** Paint that asks for dry land. It only shows above sea level. */
export function isLandPaint(paint: number): boolean {
  return paint !== UNPAINTED && paint >= BIOME.ice;
}

/** Water a spring gives, m³/s. */
export function springFlow(strength: number): number {
  return strength === 0 ? 0 : RIVER.springM3S + RIVER.springPerStrength * strength;
}
