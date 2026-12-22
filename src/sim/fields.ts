import { RING, type Grid } from './grid.ts';

/**
 * Blurs a field with a Gaussian of the given width by repeated averaging.
 * The width is in km, so results agree between grid resolutions.
 */
export function smoothField(grid: Grid, field: ArrayLike<number>, widthKm: number): Float64Array {
  const { cellCount, neighbors, spacingKm } = grid;
  // On a hexagonal lattice one pass of weight w widens the blur by 3*w*d².
  const target = (widthKm / spacingKm) ** 2 / 3;
  const passes = Math.max(1, Math.ceil(target * 7));
  const weight = target / passes;
  let current = Float64Array.from(field);
  let next = new Float64Array(cellCount);
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < cellCount; i++) {
      const own = current[i]!;
      let change = 0;
      for (let k = RING * i; k < RING * i + RING; k++) {
        const j = neighbors[k]!;
        if (j >= 0) change += current[j]! - own;
      }
      next[i] = own + weight * change;
    }
    [current, next] = [next, current];
  }
  return current;
}

/** Slope of a field, per km, as a tangent vector (xyz) per cell. */
export function gradient(grid: Grid, field: ArrayLike<number>): Float64Array {
  const { cellCount, centers, areaKm2, edges } = grid;
  const out = new Float64Array(3 * cellCount);
  for (let e = 0; e < edges.count; e++) {
    const a = edges.a[e]!, b = edges.b[e]!;
    const half = 0.5 * edges.lengthKm[e]! * (field[b]! - field[a]!);
    const nx = edges.normal[3 * e]!, ny = edges.normal[3 * e + 1]!, nz = edges.normal[3 * e + 2]!;
    const wa = half / areaKm2[a]!, wb = half / areaKm2[b]!;
    out[3 * a] = out[3 * a]! + wa * nx;
    out[3 * a + 1] = out[3 * a + 1]! + wa * ny;
    out[3 * a + 2] = out[3 * a + 2]! + wa * nz;
    out[3 * b] = out[3 * b]! + wb * nx;
    out[3 * b + 1] = out[3 * b + 1]! + wb * ny;
    out[3 * b + 2] = out[3 * b + 2]! + wb * nz;
  }
  for (let i = 0; i < 3 * cellCount; i += 3) {
    const radial = out[i]! * centers[i]! + out[i + 1]! * centers[i + 1]! + out[i + 2]! * centers[i + 2]!;
    out[i] = out[i]! - radial * centers[i]!;
    out[i + 1] = out[i + 1]! - radial * centers[i + 1]!;
    out[i + 2] = out[i + 2]! - radial * centers[i + 2]!;
  }
  return out;
}
