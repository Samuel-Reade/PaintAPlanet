import { OCEAN } from './constants.ts';
import { isSeaPaint } from './drawing.ts';
import { RING, type Grid } from './grid.ts';

/**
 * Step 2: which cells are open sea (1) and which are land (0).
 * Low ground cut off from the sea stays land here; hydrology may flood it.
 * Water drawn by hand is always sea, however small.
 */
export function findOcean(grid: Grid, heightM: Float32Array, paint?: Uint8Array): Uint8Array {
  const { cellCount, neighbors, areaKm2, totalAreaKm2 } = grid;
  const body = new Int32Array(cellCount).fill(-1);
  const queue = new Int32Array(cellCount);
  const bodyArea: number[] = [];

  for (let start = 0; start < cellCount; start++) {
    if (heightM[start]! >= 0 || body[start] !== -1) continue;
    const id = bodyArea.length;
    let area = 0;
    let tail = 0;
    queue[tail++] = start;
    body[start] = id;
    for (let head = 0; head < tail; head++) {
      const i = queue[head]!;
      area += areaKm2[i]!;
      for (let k = RING * i; k < RING * i + RING; k++) {
        const j = neighbors[k]!;
        if (j >= 0 && body[j] === -1 && heightM[j]! < 0) {
          body[j] = id;
          queue[tail++] = j;
        }
      }
    }
    bodyArea.push(area);
  }

  const largest = Math.max(0, ...bodyArea);
  const ocean = new Uint8Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    const id = body[i]!;
    if (id < 0) continue;
    const area = bodyArea[id]!;
    if (area === largest || area >= OCEAN.minSeaFraction * totalAreaKm2 || (paint && isSeaPaint(paint[i]!))) ocean[i] = 1;
  }
  return ocean;
}
