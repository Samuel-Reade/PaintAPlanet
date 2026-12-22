/** Small, fast, seedable random generator (mulberry32). Returns [0, 1). */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Noise3 = (x: number, y: number, z: number) => number;

/** Perlin gradient noise in three dimensions, roughly in [-1, 1]. */
export function createNoise(seed: number): Noise3 {
  const random = createRandom(seed);
  const table = new Uint8Array(512);
  for (let i = 0; i < 256; i++) table[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const swap = table[i]!;
    table[i] = table[j]!;
    table[j] = swap;
  }
  table.copyWithin(256, 0, 256);

  const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (t: number, a: number, b: number): number => a + t * (b - a);
  const slope = (hash: number, x: number, y: number, z: number): number => {
    const h = hash & 15;
    const u = h < 8 ? x : y;
    const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
    return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
  };

  return (x, y, z) => {
    const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
    const ix = fx & 255, iy = fy & 255, iz = fz & 255;
    const dx = x - fx, dy = y - fy, dz = z - fz;
    const u = fade(dx), v = fade(dy), w = fade(dz);
    const a = table[ix]! + iy, aa = table[a]! + iz, ab = table[a + 1]! + iz;
    const b = table[ix + 1]! + iy, ba = table[b]! + iz, bb = table[b + 1]! + iz;
    return lerp(w,
      lerp(v,
        lerp(u, slope(table[aa]!, dx, dy, dz), slope(table[ba]!, dx - 1, dy, dz)),
        lerp(u, slope(table[ab]!, dx, dy - 1, dz), slope(table[bb]!, dx - 1, dy - 1, dz))),
      lerp(v,
        lerp(u, slope(table[aa + 1]!, dx, dy, dz - 1), slope(table[ba + 1]!, dx - 1, dy, dz - 1)),
        lerp(u, slope(table[ab + 1]!, dx, dy - 1, dz - 1), slope(table[bb + 1]!, dx - 1, dy - 1, dz - 1))));
  };
}

/** Sums octaves of noise, each twice as fine and half as strong. */
export function fractal(noise: Noise3, x: number, y: number, z: number, octaves: number): number {
  let sum = 0, amplitude = 1, total = 0, frequency = 1;
  for (let o = 0; o < octaves; o++) {
    // The offset keeps octaves from lining up on the noise lattice.
    const shift = 17.3 * o;
    sum += amplitude * noise(x * frequency + shift, y * frequency + shift, z * frequency + shift);
    total += amplitude;
    amplitude *= 0.5;
    frequency *= 2;
  }
  return sum / total;
}
