/**
 * Builds src/earth/elevation.bin: Earth's mean height in every grid cell.
 *
 * Run once with `node scripts/earth-data.ts`; the result is kept in the repo.
 * Source: NOAA National Centers for Environmental Information. 2022: ETOPO 2022
 * 15 Arc-Second Global Relief Model, https://doi.org/10.25921/fd45-gt74 (CC0).
 */
import { writeFileSync } from 'node:fs';
import { GRID_LEVEL } from '../src/sim/constants.ts';
import { getGrid, nearestCell } from '../src/sim/grid.ts';

const SERVER = 'https://coastwatch.pfeg.noaa.gov/erddap/griddap/ETOPO_2022_v1_15s.dods';
/** Rows and columns of the source, 240 to a degree. */
const ROWS = 43_200, COLUMNS = 86_400;
/** Takes every 20th point: one per 5 arc-minutes, about 170 to a cell. */
const STRIDE = 20;
const BANDS = 12;

const grid = getGrid(GRID_LEVEL.full);
const sum = new Float64Array(grid.cellCount), weight = new Float64Array(grid.cellCount);

/** Reads one band from south to north and adds it to the cells it falls in. */
async function addBand(band: number): Promise<void> {
  const from = (band * ROWS) / BANDS + STRIDE / 2, to = ((band + 1) * ROWS) / BANDS - 1;
  const query = `z[${from}:${STRIDE}:${to}][${STRIDE / 2}:${STRIDE}:${COLUMNS - 1}]`;
  const reply = await fetch(`${SERVER}?${encodeURIComponent(query)}`);
  if (!reply.ok) throw new Error(`Band ${band}: the server answered ${reply.status}`);
  const bytes = Buffer.from(await reply.arrayBuffer());
  const marker = '\nData:\n';
  const start = bytes.indexOf(marker) + marker.length;
  const rows = ROWS / BANDS / STRIDE, columns = COLUMNS / STRIDE, count = rows * columns;
  // The size comes twice, then the heights and the two axes, all big-endian.
  if (bytes.readUInt32BE(start) !== count) throw new Error(`Band ${band}: expected ${count} heights`);
  const heights = start + 8, latitudes = heights + 4 * count + 8, longitudes = latitudes + 8 * rows + 8;
  let cell = 0;
  for (let r = 0; r < rows; r++) {
    const lat = (bytes.readDoubleBE(latitudes + 8 * r) * Math.PI) / 180;
    const ring = Math.cos(lat), y = Math.sin(lat);
    for (let c = 0; c < columns; c++) {
      const height = bytes.readFloatBE(heights + 4 * (r * columns + c));
      if (!Number.isFinite(height)) continue;
      const lon = (bytes.readDoubleBE(longitudes + 8 * c) * Math.PI) / 180;
      cell = nearestCell(grid, ring * Math.sin(lon), y, ring * Math.cos(lon), cell);
      sum[cell] = sum[cell]! + ring * height;
      weight[cell] = weight[cell]! + ring;
    }
  }
  console.log(`Band ${band + 1} of ${BANDS} done`);
}

for (let band = 0; band < BANDS; band += 3) {
  await Promise.all([band, band + 1, band + 2].map(addBand));
}
const missing = weight.filter((w) => w === 0).length;
if (missing > 0) throw new Error(`${missing} cells received no heights`);
const out = Buffer.alloc(2 * grid.cellCount);
for (let i = 0; i < grid.cellCount; i++) out.writeInt16LE(Math.round(sum[i]! / weight[i]!), 2 * i);
writeFileSync(new URL('../src/earth/elevation.bin', import.meta.url), out);
console.log(`Wrote ${out.length} bytes`);
