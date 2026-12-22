import { PLANET_RADIUS_KM } from './constants.ts';

/** Slots per cell. Twelve cells are pentagons and leave the last slot at -1. */
export const RING = 6;

/**
 * A geodesic grid: cells sit on the vertices of a subdivided icosahedron, so
 * every cell has five or six neighbours and none are pinched at the poles.
 * The y axis is the spin axis. Cells of level n are the first cells of n + 1.
 */
export interface Grid {
  readonly level: number;
  readonly cellCount: number;
  /** Unit vectors, xyz per cell. */
  readonly centers: Float64Array;
  /** Latitude per cell, radians. */
  readonly latitude: Float64Array;
  /** Area per cell, km². */
  readonly areaKm2: Float64Array;
  readonly totalAreaKm2: number;
  /** Mean distance between neighbouring cell centres, km. */
  readonly spacingKm: number;
  /** RING slots per cell, counter-clockwise seen from outside; -1 if unused. */
  readonly neighbors: Int32Array;
  /** Corner k of a cell lies between neighbours k and k + 1. */
  readonly cellCorners: Int32Array;
  /** Unit vectors of the points where three cells meet, xyz per corner. */
  readonly corners: Float64Array;
  /** Three cells around each corner. */
  readonly cornerCells: Int32Array;
  readonly edges: GridEdges;
}

/** Each shared border appears once, directed from cell a to cell b. */
export interface GridEdges {
  readonly count: number;
  readonly a: Int32Array;
  readonly b: Int32Array;
  /** Unit tangent at the border pointing from a to b, xyz per edge. */
  readonly normal: Float64Array;
  /** Length of the shared border, km. */
  readonly lengthKm: Float64Array;
  /** Distance between the two cell centres, km. */
  readonly distanceKm: Float64Array;
}

const cache = new Map<number, Grid>();

/** Builds the grid once per level and reuses it; grids are immutable. */
export function getGrid(level: number): Grid {
  let grid = cache.get(level);
  if (!grid) {
    grid = buildGrid(level);
    cache.set(level, grid);
  }
  return grid;
}

function buildGrid(level: number): Grid {
  const { centers, faces } = subdivideIcosahedron(level);
  const cellCount = centers.length / 3;
  const corners = circumcenters(centers, faces);
  const { neighbors, cellCorners } = orderRings(cellCount, faces);

  const latitude = new Float64Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    latitude[i] = Math.asin(Math.max(-1, Math.min(1, centers[3 * i + 1]!)));
  }

  const areaKm2 = new Float64Array(cellCount);
  let totalAreaKm2 = 0;
  for (let i = 0; i < cellCount; i++) {
    const sides = ringSize(neighbors, i);
    let steradians = 0;
    for (let k = 0; k < sides; k++) {
      steradians += triangleArea(
        centers, i,
        corners, cellCorners[RING * i + k]!,
        corners, cellCorners[RING * i + ((k + 1) % sides)]!,
      );
    }
    areaKm2[i] = steradians * PLANET_RADIUS_KM * PLANET_RADIUS_KM;
    totalAreaKm2 += areaKm2[i]!;
  }

  const edges = buildEdges(centers, corners, neighbors, cellCorners);
  let spacingKm = 0;
  for (let e = 0; e < edges.count; e++) spacingKm += edges.distanceKm[e]!;
  spacingKm /= edges.count;

  return {
    level, cellCount, centers, latitude, areaKm2, totalAreaKm2, spacingKm,
    neighbors, cellCorners, corners, cornerCells: faces, edges,
  };
}

/** Number of neighbours of a cell: 6, or 5 for the twelve pentagons. */
export function ringSize(neighbors: Int32Array, cell: number): number {
  return neighbors[RING * cell + RING - 1] === -1 ? RING - 1 : RING;
}

function subdivideIcosahedron(level: number): { centers: Float64Array; faces: Int32Array } {
  const t = (1 + Math.sqrt(5)) / 2;
  const points: number[] = [];
  const add = (x: number, y: number, z: number): number => {
    const n = Math.sqrt(x * x + y * y + z * z);
    points.push(x / n, y / n, z / n);
    return points.length / 3 - 1;
  };
  for (const [x, y, z] of [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ] as const) add(x, y, z);

  let faces: number[] = [
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
    1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
    4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
  ];

  for (let pass = 0; pass < level; pass++) {
    const midpoints = new Map<number, number>();
    const stride = points.length / 3;
    const midpoint = (a: number, b: number): number => {
      const key = Math.min(a, b) * stride + Math.max(a, b);
      let m = midpoints.get(key);
      if (m === undefined) {
        m = add(
          points[3 * a]! + points[3 * b]!,
          points[3 * a + 1]! + points[3 * b + 1]!,
          points[3 * a + 2]! + points[3 * b + 2]!,
        );
        midpoints.set(key, m);
      }
      return m;
    };
    const next: number[] = [];
    for (let f = 0; f < faces.length; f += 3) {
      const a = faces[f]!, b = faces[f + 1]!, c = faces[f + 2]!;
      const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
      next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
    }
    faces = next;
  }
  return { centers: Float64Array.from(points), faces: Int32Array.from(faces) };
}

/** The point equidistant from a face's three cells, on the outward side. */
function circumcenters(centers: Float64Array, faces: Int32Array): Float64Array {
  const out = new Float64Array(faces.length);
  for (let f = 0; f < faces.length; f += 3) {
    const a = 3 * faces[f]!, b = 3 * faces[f + 1]!, c = 3 * faces[f + 2]!;
    const ux = centers[b]! - centers[a]!, uy = centers[b + 1]! - centers[a + 1]!, uz = centers[b + 2]! - centers[a + 2]!;
    const vx = centers[c]! - centers[a]!, vy = centers[c + 1]! - centers[a + 1]!, vz = centers[c + 2]! - centers[a + 2]!;
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const n = Math.sqrt(x * x + y * y + z * z);
    out[f] = x / n;
    out[f + 1] = y / n;
    out[f + 2] = z / n;
  }
  return out;
}

/** Sorts each cell's neighbours and corners into counter-clockwise order. */
function orderRings(cellCount: number, faces: Int32Array): { neighbors: Int32Array; cellCorners: Int32Array } {
  const from = new Int32Array(RING * cellCount).fill(-1);
  const to = new Int32Array(RING * cellCount).fill(-1);
  const face = new Int32Array(RING * cellCount).fill(-1);
  const used = new Uint8Array(cellCount);
  for (let f = 0; f < faces.length; f += 3) {
    for (let k = 0; k < 3; k++) {
      const cell = faces[f + k]!;
      const slot = RING * cell + used[cell]!++;
      from[slot] = faces[f + ((k + 1) % 3)]!;
      to[slot] = faces[f + ((k + 2) % 3)]!;
      face[slot] = f / 3;
    }
  }
  const neighbors = new Int32Array(RING * cellCount).fill(-1);
  const cellCorners = new Int32Array(RING * cellCount).fill(-1);
  for (let i = 0; i < cellCount; i++) {
    let slot = 0;
    for (let k = 0; k < used[i]!; k++) {
      neighbors[RING * i + k] = from[RING * i + slot]!;
      cellCorners[RING * i + k] = face[RING * i + slot]!;
      const target = to[RING * i + slot]!;
      for (let s = 0; s < used[i]!; s++) {
        if (from[RING * i + s] === target) slot = s;
      }
    }
  }
  return { neighbors, cellCorners };
}

function buildEdges(
  centers: Float64Array, corners: Float64Array, neighbors: Int32Array, cellCorners: Int32Array,
): GridEdges {
  const cellCount = centers.length / 3;
  const count = 3 * cellCount - 6;
  const a = new Int32Array(count);
  const b = new Int32Array(count);
  const normal = new Float64Array(3 * count);
  const lengthKm = new Float64Array(count);
  const distanceKm = new Float64Array(count);
  let e = 0;
  for (let i = 0; i < cellCount; i++) {
    const sides = ringSize(neighbors, i);
    for (let k = 0; k < sides; k++) {
      const j = neighbors[RING * i + k]!;
      if (j < i) continue;
      a[e] = i;
      b[e] = j;
      // c_j - c_i is exactly tangent to the sphere at the border's midpoint.
      const dx = centers[3 * j]! - centers[3 * i]!;
      const dy = centers[3 * j + 1]! - centers[3 * i + 1]!;
      const dz = centers[3 * j + 2]! - centers[3 * i + 2]!;
      const chord = Math.sqrt(dx * dx + dy * dy + dz * dz);
      normal[3 * e] = dx / chord;
      normal[3 * e + 1] = dy / chord;
      normal[3 * e + 2] = dz / chord;
      distanceKm[e] = 2 * Math.asin(chord / 2) * PLANET_RADIUS_KM;
      const p = 3 * cellCorners[RING * i + ((k + sides - 1) % sides)]!;
      const q = 3 * cellCorners[RING * i + k]!;
      const side = Math.sqrt(
        (corners[p]! - corners[q]!) ** 2 +
        (corners[p + 1]! - corners[q + 1]!) ** 2 +
        (corners[p + 2]! - corners[q + 2]!) ** 2,
      );
      lengthKm[e] = 2 * Math.asin(side / 2) * PLANET_RADIUS_KM;
      e++;
    }
  }
  return { count, a, b, normal, lengthKm, distanceKm };
}

/** Solid angle of a spherical triangle, steradians. */
function triangleArea(
  pa: Float64Array, a: number, pb: Float64Array, b: number, pc: Float64Array, c: number,
): number {
  const ax = pa[3 * a]!, ay = pa[3 * a + 1]!, az = pa[3 * a + 2]!;
  const bx = pb[3 * b]!, by = pb[3 * b + 1]!, bz = pb[3 * b + 2]!;
  const cx = pc[3 * c]!, cy = pc[3 * c + 1]!, cz = pc[3 * c + 2]!;
  const triple = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  const denominator = 1
    + ax * bx + ay * by + az * bz
    + bx * cx + by * cy + bz * cz
    + cx * ax + cy * ay + cz * az;
  return 2 * Math.atan2(Math.abs(triple), denominator);
}

/** The cell whose centre is closest to a direction, by walking downhill. */
export function nearestCell(grid: Grid, x: number, y: number, z: number, start = 0): number {
  const { centers, neighbors } = grid;
  let cell = start;
  let best = centers[3 * cell]! * x + centers[3 * cell + 1]! * y + centers[3 * cell + 2]! * z;
  for (;;) {
    let next = cell;
    for (let k = 0; k < RING; k++) {
      const j = neighbors[RING * cell + k]!;
      if (j < 0) continue;
      const dot = centers[3 * j]! * x + centers[3 * j + 1]! * y + centers[3 * j + 2]! * z;
      if (dot > best) {
        best = dot;
        next = j;
      }
    }
    if (next === cell) return cell;
    cell = next;
  }
}
