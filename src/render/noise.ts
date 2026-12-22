import * as THREE from 'three';

/** Texels along each side of the tile. */
const SIZE = 64;
/** Bumps along each side of the tile. */
export const BUMPS = 8;

/**
 * A block of noise that repeats without a seam, for fine texture the simulation
 * knows nothing about. One lookup replaces dozens of steps of arithmetic.
 * Red: soft blotches. Green: sharp ridges. Blue: round bumps, like treetops.
 * Alpha: one number per bump.
 */
export function noiseTile(): THREE.Data3DTexture {
  const data = new Uint16Array(4 * SIZE ** 3), half = THREE.DataUtils.toHalfFloat;
  const soft = [4, 8, 16].map((period, n) => perlin(period, 11 + n)), sharp = [4, 8, 16].map((period, n) => perlin(period, 31 + n));
  const bump = bumps();
  const [height, id] = [0, 0], found = [height, id] as [number, number];
  let at = 0;
  for (let z = 0; z < SIZE; z++) {
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++, at += 4) {
        const px = x / SIZE, py = y / SIZE, pz = z / SIZE;
        let blotch = 0, ridge = 0, size = 0.55, carried = 1;
        for (let n = 0; n < soft.length; n++, size *= 0.5) {
          blotch += size * soft[n]!(px, py, pz);
          // A crease where the noise crosses zero. Small ridges only grow on large ones.
          const crease = (1 - Math.min(1, 1.6 * Math.abs(sharp[n]!(px, py, pz)))) ** 2;
          ridge += size * crease * carried;
          carried = Math.min(1, 1.4 * crease);
        }
        bump(px, py, pz, found);
        data[at] = half(0.5 + 0.8 * blotch);
        data[at + 1] = half(ridge);
        data[at + 2] = half(found[0]);
        data[at + 3] = half(found[1]);
      }
    }
  }
  const tile = new THREE.Data3DTexture(data, SIZE, SIZE, SIZE);
  tile.type = THREE.HalfFloatType;
  tile.wrapS = tile.wrapT = tile.wrapR = THREE.RepeatWrapping;
  tile.magFilter = THREE.LinearFilter;
  tile.minFilter = THREE.LinearMipmapLinearFilter;
  tile.generateMipmaps = true;
  tile.needsUpdate = true;
  return tile;
}

function random(seed: number): () => number {
  let state = Math.imul(seed, 0x9e3779b1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Gradient noise that repeats after 1, with `period` waves in between. From about -0.7 to 0.7. */
function perlin(period: number, seed: number): (x: number, y: number, z: number) => number {
  const next = random(seed), slopes = new Float32Array(3 * period ** 3);
  for (let n = 0; n < slopes.length; n += 3) {
    const up = 2 * next() - 1, turn = 2 * Math.PI * next(), flat = Math.sqrt(1 - up * up);
    slopes[n] = flat * Math.cos(turn);
    slopes[n + 1] = flat * Math.sin(turn);
    slopes[n + 2] = up;
  }
  const ease = (t: number): number => t * t * t * (t * (6 * t - 15) + 10);
  return (x, y, z) => {
    const fx = x * period, fy = y * period, fz = z * period;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz), tx = fx - ix, ty = fy - iy, tz = fz - iz;
    const u = ease(tx), v = ease(ty), w = ease(tz);
    let sum = 0;
    for (let c = 0; c < 8; c++) {
      const dx = c & 1, dy = (c >> 1) & 1, dz = c >> 2;
      const n = 3 * (((ix + dx) % period) + period * (((iy + dy) % period) + period * ((iz + dz) % period)));
      const slope = slopes[n]! * (tx - dx) + slopes[n + 1]! * (ty - dy) + slopes[n + 2]! * (tz - dz);
      sum += slope * (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w);
    }
    return sum;
  };
}

/** Domes around scattered points: height from 0 to 1, and a number that is the same all over one dome. */
function bumps(): (x: number, y: number, z: number, out: [number, number]) => void {
  const next = random(71), points = Float32Array.from({ length: 4 * BUMPS ** 3 }, next);
  return (x, y, z, out) => {
    const fx = x * BUMPS, fy = y * BUMPS, fz = z * BUMPS, ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    let nearest = Infinity, id = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const cx = ix + dx, cy = iy + dy, cz = iz + dz;
          const n = 4 * (((cx + BUMPS) % BUMPS) + BUMPS * (((cy + BUMPS) % BUMPS) + BUMPS * ((cz + BUMPS) % BUMPS)));
          const ox = cx + points[n]! - fx, oy = cy + points[n + 1]! - fy, oz = cz + points[n + 2]! - fz;
          const far = ox * ox + oy * oy + oz * oz;
          if (far < nearest) [nearest, id] = [far, points[n + 3]!];
        }
      }
    }
    out[0] = Math.max(0, 1 - nearest / 0.75);
    out[1] = id;
  };
}
