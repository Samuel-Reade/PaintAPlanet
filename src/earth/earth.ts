import { GRID_LEVEL } from '../sim/constants.ts';
import { getGrid, type Grid } from '../sim/grid.ts';
import { averageDown } from '../sim/simulate.ts';

/**
 * Reads elevation.bin: Earth's mean height per cell of the full grid, m, as
 * 16-bit little-endian numbers. Coarser grids get an average of it.
 */
export function readEarth(data: ArrayBuffer, grid: Grid): Float32Array {
  const full = getGrid(GRID_LEVEL.full);
  if (data.byteLength !== 2 * full.cellCount) throw new Error('The Earth data is incomplete.');
  const view = new DataView(data);
  const heights = Float32Array.from({ length: full.cellCount }, (_, i) => view.getInt16(2 * i, true));
  if (grid.level === full.level) return heights;
  if (grid.level === full.level - 1) return averageDown(full, grid, heights);
  throw new Error(`There is no Earth data for grid level ${grid.level}.`);
}
