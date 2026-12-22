/**
 * Places on the planet as two small integers. Strokes store these instead of
 * floating-point vectors, so a saved stroke replays exactly as it was drawn.
 */

/** Steps along each axis. Neighbouring codes are at most about 10 km apart. */
export const DIRECTION_STEPS = 4095;

/** Packs a unit vector by unfolding the sphere onto a square (octahedral map). */
export function encodeDirection(x: number, y: number, z: number): [u: number, v: number] {
  const n = Math.abs(x) + Math.abs(y) + Math.abs(z);
  let u = x / n, v = z / n;
  if (y < 0) [u, v] = [(1 - Math.abs(v)) * signOf(u), (1 - Math.abs(u)) * signOf(v)];
  return [Math.round((u * 0.5 + 0.5) * DIRECTION_STEPS), Math.round((v * 0.5 + 0.5) * DIRECTION_STEPS)];
}

export function decodeDirection(u: number, v: number): [x: number, y: number, z: number] {
  let x = (u / DIRECTION_STEPS) * 2 - 1, z = (v / DIRECTION_STEPS) * 2 - 1;
  const y = 1 - Math.abs(x) - Math.abs(z);
  if (y < 0) [x, z] = [(1 - Math.abs(z)) * signOf(x), (1 - Math.abs(x)) * signOf(z)];
  const n = Math.sqrt(x * x + y * y + z * z);
  return [x / n, y / n, z / n];
}

function signOf(value: number): 1 | -1 {
  return value < 0 ? -1 : 1;
}
