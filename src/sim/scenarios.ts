import { PLANET_RADIUS_KM } from './constants.ts';
import { RING, type Grid } from './grid.ts';
import { createNoise, fractal } from './noise.ts';
import type { Climate } from './simulate.ts';
import { prevailingWind } from './wind.ts';
import type { Spin } from './world.ts';

/** A flat map laid on the sphere: km along and across a chosen direction. */
export interface LocalFrame {
  readonly origin: readonly [number, number, number];
  /** Unit tangent the frame faces. Positive "ahead" lies this way. */
  readonly ahead: readonly [number, number, number];
  /** Unit tangent to the left of ahead, seen from above. */
  readonly left: readonly [number, number, number];
}

function frameAt(x: number, y: number, z: number, ahead: readonly [number, number, number]): LocalFrame {
  const [ax, ay, az] = ahead;
  return { origin: [x, y, z], ahead, left: [y * az - z * ay, z * ax - x * az, x * ay - y * ax] };
}

/** Distances from the frame's origin, km. Null on the far side of the planet. */
export function toLocal(frame: LocalFrame, x: number, y: number, z: number): { ahead: number; left: number } | null {
  const dot = (v: readonly [number, number, number]): number => v[0] * x + v[1] * y + v[2] * z;
  if (dot(frame.origin) <= 0) return null;
  return {
    ahead: Math.asin(Math.max(-1, Math.min(1, dot(frame.ahead)))) * PLANET_RADIUS_KM,
    left: Math.asin(Math.max(-1, Math.min(1, dot(frame.left)))) * PLANET_RADIUS_KM,
  };
}

/** Faces east at a latitude on the prime meridian. */
export function eastwardFrame(latitudeDeg: number): LocalFrame {
  const lat = (latitudeDeg * Math.PI) / 180;
  return frameAt(0, Math.sin(lat), Math.cos(lat), [1, 0, 0]);
}

export const TEST_CONTINENT = {
  halfWidthKm: 2600,
  halfHeightKm: 2000,
  /** Coast wanders in and out by up to about this share of its radius. */
  coastRoughness: 0.35,
  interiorM: 300,
  reliefM: 250,
  seaDepthM: 4000,
} as const;

/**
 * The standard test continent: one low, uneven landmass in an empty ocean.
 * The seed changes its coastline and hills but never its size or position.
 */
export function testContinent(grid: Grid, seed: number, latitudeDeg: number): Float32Array {
  const frame = eastwardFrame(latitudeDeg);
  const coast = createNoise(seed);
  const hills = createNoise(seed ^ 0x51ed270b);
  const shape = TEST_CONTINENT;
  const out = new Float32Array(grid.cellCount).fill(-shape.seaDepthM);
  for (let i = 0; i < grid.cellCount; i++) {
    const x = grid.centers[3 * i]!, y = grid.centers[3 * i + 1]!, z = grid.centers[3 * i + 2]!;
    const local = toLocal(frame, x, y, z);
    if (!local) continue;
    const radius = Math.hypot(local.ahead / shape.halfWidthKm, local.left / shape.halfHeightKm)
      + shape.coastRoughness * fractal(coast, x * 5, y * 5, z * 5, 4);
    const inland = Math.max(-1, Math.min(1, (1 - radius) * 5));
    out[i] = inland <= 0
      ? inland * shape.seaDepthM
      : 20 + inland * (shape.interiorM + shape.reliefM * fractal(hills, x * 8, y * 8, z * 8, 4));
  }
  return out;
}

export const RIDGE = { radiusKm: 450, heightM: 3500 } as const;

/**
 * Raises a straight, even ridge through the frame's origin, square to its
 * direction. Independent of the brush, so brush tuning cannot move the tests.
 */
export function raiseRidge(grid: Grid, elevation: Float32Array, frame: LocalFrame, halfLengthKm: number): void {
  const path: number[] = [];
  for (let n = -4; n <= 4; n++) {
    const angle = (n / 4) * (halfLengthKm / PLANET_RADIUS_KM);
    for (let c = 0; c < 3; c++) {
      path.push(Math.cos(angle) * frame.origin[c]! + Math.sin(angle) * frame.left[c]!);
    }
  }
  const reach = RIDGE.radiusKm / PLANET_RADIUS_KM;
  for (let i = 0; i < grid.cellCount; i++) {
    const distance = distanceToPath(path, grid.centers[3 * i]!, grid.centers[3 * i + 1]!, grid.centers[3 * i + 2]!);
    if (distance >= reach) continue;
    const t = distance / reach;
    elevation[i] = elevation[i]! + RIDGE.heightM * (1 - t * t) ** 2;
  }
}

/** Angle in radians from a point to the nearest place on a great-circle path. */
export function distanceToPath(path: readonly number[], x: number, y: number, z: number): number {
  let best = -1;
  for (let p = 0; p < path.length; p += 3) {
    best = Math.max(best, path[p]! * x + path[p + 1]! * y + path[p + 2]! * z);
  }
  let nearest = Math.acos(Math.min(1, best));
  for (let p = 0; p + 5 < path.length; p += 3) {
    const ax = path[p]!, ay = path[p + 1]!, az = path[p + 2]!;
    const bx = path[p + 3]!, by = path[p + 4]!, bz = path[p + 5]!;
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (length < 1e-12) continue;
    nx /= length;
    ny /= length;
    nz /= length;
    // Beside the segment only if the point falls between both end planes.
    const pastA = x * (ny * az - nz * ay) + y * (nz * ax - nx * az) + z * (nx * ay - ny * ax);
    const beforeB = x * (by * nz - bz * ny) + y * (bz * nx - bx * nz) + z * (bx * ny - by * nx);
    if (pastA < 0 || beforeB < 0) continue;
    nearest = Math.min(nearest, Math.asin(Math.min(1, Math.abs(x * nx + y * ny + z * nz))));
  }
  return nearest;
}

export interface SideRainfall {
  /** Mean rainfall over land behind the ridge line (ahead < 0), mm per year. */
  readonly behind: number;
  /** Mean rainfall over land in front of the ridge line (ahead > 0). */
  readonly ahead: number;
}

/**
 * Mean land rainfall on each side of a ridge line. Every land cell in range
 * counts, including both slopes of the ridge itself.
 */
export function rainfallBySide(
  grid: Grid, climate: Climate, frame: LocalFrame, rangeKm: number, halfLengthKm: number,
): SideRainfall {
  const rain = [0, 0], area = [0, 0];
  for (let i = 0; i < grid.cellCount; i++) {
    if (climate.ocean[i]) continue;
    const local = toLocal(frame, grid.centers[3 * i]!, grid.centers[3 * i + 1]!, grid.centers[3 * i + 2]!);
    if (!local || Math.abs(local.ahead) > rangeKm || Math.abs(local.left) > halfLengthKm) continue;
    const side = local.ahead > 0 ? 1 : 0;
    rain[side]! += climate.moisture.rainfallMm[i]! * grid.areaKm2[i]!;
    area[side]! += grid.areaKm2[i]!;
  }
  return { behind: rain[0]! / area[0]!, ahead: rain[1]! / area[1]! };
}

/**
 * Where to demonstrate a ridge on a generated planet: the land farthest from
 * any sea, where a steady wind blows. Chosen from the map alone, never from
 * how the climate would respond. The frame faces downwind.
 */
export function findRidgeSite(grid: Grid, ocean: Uint8Array, spin: Spin): LocalFrame {
  const { cellCount, neighbors, centers } = grid;
  const hops = new Int32Array(cellCount).fill(-1);
  const queue = new Int32Array(cellCount);
  let tail = 0;
  for (let i = 0; i < cellCount; i++) {
    if (!ocean[i]) continue;
    hops[i] = 0;
    queue[tail++] = i;
  }
  let site = 0;
  for (let head = 0; head < tail; head++) {
    const i = queue[head]!;
    for (let k = RING * i; k < RING * i + RING; k++) {
      const j = neighbors[k]!;
      if (j < 0 || hops[j] !== -1) continue;
      hops[j] = hops[i]! + 1;
      queue[tail++] = j;
      const [vx, vy, vz] = prevailingWind(centers[3 * j]!, centers[3 * j + 1]!, centers[3 * j + 2]!, spin);
      if (Math.hypot(vx, vy, vz) >= 4.5) site = j;
    }
  }
  return downwindFrame(centers[3 * site]!, centers[3 * site + 1]!, centers[3 * site + 2]!, spin);
}

/** A frame that faces the way the prevailing wind blows at a unit vector. */
export function downwindFrame(x: number, y: number, z: number, spin: Spin): LocalFrame {
  const [vx, vy, vz] = prevailingWind(x, y, z, spin);
  const speed = Math.hypot(vx, vy, vz) || 1;
  return frameAt(x, y, z, [vx / speed, vy / speed, vz / speed]);
}
