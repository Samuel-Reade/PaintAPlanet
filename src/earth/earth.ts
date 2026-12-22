import { GRID_LEVEL } from '../sim/constants.ts';
import { getGrid, type Grid } from '../sim/grid.ts';
import type { Observed } from '../sim/observed.ts';

/** The grids in earth.bin, in that order. Coastlines and lakes have to be chosen for each on its own. */
export const EARTH_LEVELS = [GRID_LEVEL.full, GRID_LEVEL.coarse] as const;
/** Heights, tenths of a degree, mm of rain, biomes, river courses and tenths of a degree take 2 + 2 + 2 + 1 + 1 + 1 bytes a cell. */
const BYTES_PER_CELL = 9;

/**
 * Reads earth.bin, made by scripts/earth-data.ts. For every grid it holds all
 * heights, then all temperatures, rainfalls, biomes, river courses and summers. Numbers are little-endian.
 */
export function readEarth(data: ArrayBuffer, grid: Grid): Observed {
  const counts = EARTH_LEVELS.map((level) => getGrid(level).cellCount);
  const place = EARTH_LEVELS.findIndex((level) => level === grid.level);
  if (place < 0) throw new Error(`There is no Earth data for grid level ${grid.level}.`);
  if (data.byteLength !== BYTES_PER_CELL * counts.reduce((sum, count) => sum + count)) throw new Error('The Earth data is incomplete.');
  const start = BYTES_PER_CELL * counts.slice(0, place).reduce((sum, count) => sum + count, 0);
  const view = new DataView(data, start), count = grid.cellCount;
  const read = (one: (cell: number) => number): Float32Array => Float32Array.from({ length: count }, (_, i) => one(i));
  return {
    elevationM: read((i) => view.getInt16(2 * i, true)),
    temperatureC: read((i) => view.getInt16(2 * (count + i), true) / 10),
    rainfallMm: read((i) => view.getUint16(2 * (2 * count + i), true)),
    biome: new Uint8Array(data.slice(start + 6 * count, start + 7 * count)),
    course: new Uint8Array(data.slice(start + 7 * count, start + 8 * count)),
    summerC: read((i) => view.getUint8(8 * count + i) / 10),
  };
}

/** The opposite of readEarth, for all grids in the order of EARTH_LEVELS. */
export function writeEarth(planets: readonly Observed[]): Uint8Array {
  const parts = planets.flatMap(({ elevationM, temperatureC, rainfallMm, biome, course, summerC }) => {
    const count = biome.length, bytes = new Uint8Array(BYTES_PER_CELL * count), view = new DataView(bytes.buffer);
    for (let i = 0; i < count; i++) {
      view.setInt16(2 * i, Math.round(elevationM[i]!), true);
      view.setInt16(2 * (count + i), Math.round(temperatureC[i]! * 10), true);
      view.setUint16(2 * (2 * count + i), Math.round(rainfallMm[i]!), true);
    }
    bytes.set(biome, 6 * count);
    bytes.set(course, 7 * count);
    for (let i = 0; i < count; i++) bytes[8 * count + i] = Math.min(255, Math.round(summerC[i]! * 10));
    return [...bytes];
  });
  return Uint8Array.from(parts);
}
