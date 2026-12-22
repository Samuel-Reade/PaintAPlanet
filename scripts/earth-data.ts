/**
 * Builds src/earth/earth.bin: what Earth is like in every cell of both grids.
 *
 * Run once with `node scripts/earth-data.ts <folder for downloads>`; the result
 * is kept in the repo. Needs curl and unzip, and about 400 MB. Files that are
 * already in the folder are not downloaded again. The sources, with their
 * licences, are listed in public/licenses.txt.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { EARTH_LEVELS, writeEarth } from '../src/earth/earth.ts';
import { BIOME } from '../src/sim/biomes.ts';
import { CellQueue } from '../src/sim/cellQueue.ts';
import { TEMPERATURE } from '../src/sim/constants.ts';
import { getGrid, nearestCell, RING, type Grid } from '../src/sim/grid.ts';
import { computeHydrology, LAKE } from '../src/sim/hydrology.ts';
import { NOT_OBSERVED, type Observed } from '../src/sim/observed.ts';
import { potentialEvaporation } from '../src/sim/waterBalance.ts';

const folder = process.argv[2];
if (!folder || !existsSync(folder)) throw new Error('Name an existing folder for the downloads.');
const run = promisify(execFile);

const PSL = 'https://psl.noaa.gov/thredds/dodsC/Datasets';
const NATURAL_EARTH = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson';
const DEM = 'https://coastwatch.pfeg.noaa.gov/erddap/griddap/ETOPO_2022_v1_15s.dods';

/** Our own map: 5 arc-minutes a point, about 170 to a cell, from the south pole up and from 180° W. */
const ROWS = 2160, COLUMNS = 4320, POINTS = ROWS * COLUMNS;
const latOf = (row: number): number => -90 + ((row + 0.5) * 180) / ROWS;
const lonOf = (column: number): number => -180 + ((column + 0.5) * 360) / COLUMNS;
const rowOf = (lat: number): number => Math.max(0, Math.min(ROWS - 1, Math.floor(((lat + 90) * ROWS) / 180)));
const columnOf = (lon: number): number => (Math.floor(((lon + 180) * COLUMNS) / 360) + COLUMNS) % COLUMNS;
const pointAt = (lat: number, lon: number): number => rowOf(lat) * COLUMNS + columnOf(lon);

/** The DEM has 240 rows to a degree; this takes every 20th, in bands to keep replies small. */
const STRIDE = 20, BANDS = 12;

async function download(name: string, url: string): Promise<string> {
  const path = join(folder!, name);
  if (!existsSync(path)) {
    await run('curl', ['-sSfL', '-g', '--retry', '3', '-o', `${path}.part`, url]);
    renameSync(`${path}.part`, path);
  }
  return path;
}

/** The numbers of an OPeNDAP reply, in the order they were asked for. */
function readDods(path: string, sizes: readonly (4 | 8)[]): Float64Array[] {
  const bytes = readFileSync(path), marker = '\nData:\n';
  let at = bytes.indexOf(marker) + marker.length;
  return sizes.map((size) => {
    const count = bytes.readUInt32BE(at);
    at += 8; // The count comes twice.
    const values = Float64Array.from({ length: count }, (_, n) => (size === 4 ? bytes.readFloatBE(at + 4 * n) : bytes.readDoubleBE(at + 8 * n)));
    at += size * count;
    return values;
  });
}

async function loadHeights(): Promise<Float32Array> {
  const heights = new Float32Array(POINTS), rows = ROWS / BANDS;
  await Promise.all(Array.from({ length: BANDS }, async (_, band) => {
    const from = band * rows * STRIDE + STRIDE / 2, to = (band + 1) * rows * STRIDE - 1;
    const query = `z[${from}:${STRIDE}:${to}][${STRIDE / 2}:${STRIDE}:${COLUMNS * STRIDE - 1}]`;
    const [values] = readDods(await download(`etopo-${band}.dods`, `${DEM}?${encodeURIComponent(query)}`), [4]);
    if (values!.length !== rows * COLUMNS) throw new Error(`Band ${band} is incomplete.`);
    heights.set(values!, band * rows * COLUMNS);
  }));
  return heights;
}

/** A monthly climatology averaged over the year, looked up by place. NaN where there is nothing. */
type Reading = (lat: number, lon: number) => number;

async function loadYear(name: string, path: string, variable: string, convert = (value: number): number => value): Promise<Reading> {
  const [lats, lons, months] = readDods(await download(`${name}.dods`, `${PSL}/${path}.nc.dods?${variable}.${variable},lat,lon`), [4, 4, 4]);
  const count = lats!.length * lons!.length;
  const year = Float64Array.from({ length: count }, (_, n) => {
    let sum = 0;
    for (let month = 0; month < 12; month++) {
      const value = months![month * count + n]!;
      sum += Math.abs(value) > 1e4 ? NaN : convert(value);
    }
    return sum / 12;
  });
  const nearest = (axis: Float64Array, value: number): number => {
    let best = 0;
    axis.forEach((at, n) => { if (Math.abs(at - value) < Math.abs(axis[best]! - value)) best = n; });
    return best;
  };
  const rowFor = Array.from({ length: ROWS }, (_, r) => nearest(lats!, latOf(r)));
  const columnFor = Array.from({ length: COLUMNS }, (_, c) => nearest(lons!, (lonOf(c) + 360) % 360));
  return (lat, lon) => year[rowFor[rowOf(lat)]! * lons!.length + columnFor[columnOf(lon)]!]!;
}

type Ring = ArrayLike<number>; // longitude and latitude in turn

/** Marks the points inside a polygon with holes, row by row. */
function fillPolygon(rings: readonly Ring[], mark: (point: number) => void): void {
  const crossings = new Map<number, number[]>();
  for (const ring of rings) {
    for (let k = 0; k + 3 < ring.length; k += 2) {
      let x1 = ring[k]!, y1 = ring[k + 1]!, x2 = ring[k + 2]!, y2 = ring[k + 3]!;
      if (y1 > y2) [x1, y1, x2, y2] = [x2, y2, x1, y1];
      const first = Math.ceil(((y1 + 90) * ROWS) / 180 - 0.5), last = Math.ceil(((y2 + 90) * ROWS) / 180 - 0.5);
      for (let row = Math.max(0, first); row < Math.min(ROWS, last); row++) {
        const x = x1 + ((x2 - x1) * (latOf(row) - y1)) / (y2 - y1);
        const row_ = crossings.get(row);
        if (row_) row_.push(x);
        else crossings.set(row, [x]);
      }
    }
  }
  for (const [row, xs] of crossings) {
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const first = Math.max(0, Math.ceil(((xs[k]! + 180) * COLUMNS) / 360 - 0.5));
      const last = Math.min(COLUMNS, Math.ceil(((xs[k + 1]! + 180) * COLUMNS) / 360 - 0.5));
      for (let column = first; column < last; column++) mark(row * COLUMNS + column);
    }
  }
}

/** The biome number of the ecoregion at every point, or 0. ROCK stands for bare rock and ice. */
const ROCK = 15;
async function loadEcoregions(): Promise<Uint8Array> {
  const zip = await download('ecoregions.zip', 'https://storage.googleapis.com/teow2016/Ecoregions2017.zip');
  if (!existsSync(join(folder!, 'Ecoregions2017.shp'))) await run('unzip', ['-oq', zip, '-d', folder!]);
  const table = readFileSync(join(folder!, 'Ecoregions2017.dbf')), shapes = readFileSync(join(folder!, 'Ecoregions2017.shp'));
  const headerSize = table.readUInt16LE(8), rowSize = table.readUInt16LE(10);
  const text = (row: number, from: number, size: number): string =>
    table.toString('latin1', headerSize + row * rowSize + from, headerSize + row * rowSize + from + size).trim();
  const out = new Uint8Array(POINTS);
  for (let at = 100; at < shapes.length;) {
    const row = shapes.readUInt32BE(at) - 1, size = 2 * shapes.readUInt32BE(at + 4), body = at + 8;
    at = body + size;
    if (shapes.readUInt32LE(body) === 0) continue;
    // The table starts with a deletion mark, the object number (32), the name (150) and the biome number (32).
    const name = text(row, 33, 150);
    // From above, the pine woods of the southeastern United States are forest, whatever grows between the trees.
    const biome = name === 'Rock and Ice' ? ROCK : /conifer savannas/i.test(name) ? 5 : Math.round(Number(text(row, 183, 32)));
    const parts = shapes.readUInt32LE(body + 36), points = shapes.readUInt32LE(body + 40), start = body + 44 + 4 * parts;
    const rings = Array.from({ length: parts }, (_, p) => {
      const from = shapes.readUInt32LE(body + 44 + 4 * p), to = p + 1 < parts ? shapes.readUInt32LE(body + 48 + 4 * p) : points;
      return Float64Array.from({ length: 2 * (to - from) }, (_, n) => shapes.readDoubleLE(start + 16 * from + 8 * n));
    });
    fillPolygon(rings, (point) => { out[point] = biome; });
  }
  return out;
}

interface Feature {
  readonly properties: { readonly name: string | null; readonly featurecla: string; readonly scalerank: number };
  readonly geometry: { readonly type: string; readonly coordinates: never };
}
async function loadFeatures(name: string): Promise<Feature[]> {
  return (JSON.parse(readFileSync(await download(`${name}.geojson`, `${NATURAL_EARTH}/${name}.geojson`), 'utf8')) as { features: Feature[] }).features;
}

/** Lakes that are dry in most years, whatever the map says. */
const DRY_LAKES = /Eyre|Gairdner|Torrens|Frome|Mackay|Carnegie/;
/** Lakes without a way out, besides those the map calls alkaline. */
const ENDS = /Chad|Aral|Balkhash|Alakol|Sevan/;

interface Water {
  readonly name: string;
  readonly isEnd: boolean;
}
/** Lakes by number, and which one covers each point (0 for none). The Caspian is missing from the map of lakes. */
async function loadLakes(heights: Float32Array): Promise<{ lakes: Water[]; lakeAt: Uint16Array }> {
  const lakes: Water[] = [{ name: '', isEnd: false }, { name: 'Caspian Sea', isEnd: true }], lakeAt = new Uint16Array(POINTS);
  flood(pointAt(42, 50.5), (point) => heights[point]! < -28, (point) => { lakeAt[point] = 1; });
  for (const { properties, geometry } of await loadFeatures('ne_50m_lakes')) {
    const name = properties.name ?? '';
    if (DRY_LAKES.test(name)) continue;
    const id = lakes.push({ name, isEnd: properties.featurecla === 'Alkaline Lake' || ENDS.test(name) }) - 1;
    const polygons = (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates) as number[][][][];
    for (const polygon of polygons) fillPolygon(polygon.map((ring) => ring.flat()), (point) => { lakeAt[point] = id; });
  }
  return { lakes, lakeAt };
}

/** Visits all connected points that satisfy a condition. */
function flood(start: number, holds: (point: number) => boolean, visit: (point: number) => void): void {
  const seen = new Uint8Array(POINTS), stack = [start];
  seen[start] = 1;
  while (stack.length > 0) {
    const point = stack.pop()!, column = point % COLUMNS, row = (point - column) / COLUMNS;
    visit(point);
    for (const next of [
      row * COLUMNS + ((column + 1) % COLUMNS), row * COLUMNS + ((column + COLUMNS - 1) % COLUMNS),
      ...(row > 0 ? [point - COLUMNS] : []), ...(row < ROWS - 1 ? [point + COLUMNS] : []),
    ]) {
      if (seen[next] || !holds(next)) continue;
      seen[next] = 1;
      stack.push(next);
    }
  }
}

/** Places in waters that narrow straits cut off from the ocean on a map this coarse. */
const SEAS: readonly (readonly [lat: number, lon: number])[] = [
  [0, -30], [35, 18], [43, 34], [40.7, 28.2], [46, 36.5], [20, 38], [27, 51], [57, 19], [62, 19], [60, -85], [66, 38], [40, 12],
];

const started = performance.now();
const say = (what: string): void => console.log(`${((performance.now() - started) / 1000).toFixed(1)} s  ${what}`);

/** The part of a month's warmth that dries the ground, °C (Holdridge's biotemperature). */
const drying = (t: number): number => Math.max(0, Math.min(30, t));

const [heights, ecoregions, landRain, landWarmth, landDrying, anyRain, airWarmth, seaWarmth, seaIce, rivers] = await Promise.all([
  loadHeights(), loadEcoregions(),
  loadYear('udel_p', 'udel.airt.precip/precip.mon.v501.ltm.1981-2010', 'precip'), // cm a month
  loadYear('udel_t', 'udel.airt.precip/air.mon.v501.ltm.1981-2010', 'air'),
  loadYear('udel_t', 'udel.airt.precip/air.mon.v501.ltm.1981-2010', 'air', drying),
  loadYear('gpcp', 'gpcp/precip.mon.ltm.1991-2020', 'precip'), // mm a day
  loadYear('ncep', 'ncep.reanalysis.derived/surface_gauss/air.2m.mon.ltm', 'air'),
  loadYear('sst', 'noaa.oisst.v2/sst.ltm.1991-2020', 'sst'),
  loadYear('icec', 'noaa.oisst.v2/icec.ltm.1991-2020', 'icec'),
  loadFeatures('ne_10m_rivers_lake_centerlines'),
]);
const { lakes, lakeAt } = await loadLakes(heights);
const isSea = new Uint8Array(POINTS);
for (const [lat, lon] of SEAS) {
  if (heights[pointAt(lat, lon)]! >= 0) throw new Error(`There is land at ${lat}, ${lon}.`);
  flood(pointAt(lat, lon), (point) => heights[point]! < 0 && lakeAt[point] === 0, (point) => { isSea[point] = 1; });
}
say('read everything');

/** Averages everything over the cells of one grid. */
function buildPlanet(grid: Grid): Observed {
  const { cellCount } = grid;
  const field = (): Float64Array => new Float64Array(cellCount);
  const all = field(), sea = field(), depth = field(), ground = field(), groundArea = field(), rain = field(), warmth = field(), dries = field();
  const seaTemperature = field(), ice = field();
  const lakeArea = new Map<number, number>(), biomeArea = new Float64Array(16 * cellCount);
  const cellAt = new Int32Array(POINTS);
  const lakeKey = (cell: number, lake: number): number => cell * lakes.length + lake;
  let cell = 0;
  for (let row = 0; row < ROWS; row++) {
    const lat = latOf(row), y = Math.sin((lat * Math.PI) / 180), ring = Math.cos((lat * Math.PI) / 180);
    for (let column = 0; column < COLUMNS; column++) {
      const point = row * COLUMNS + column, lon = lonOf(column), angle = (lon * Math.PI) / 180;
      cell = nearestCell(grid, ring * Math.sin(angle), y, ring * Math.cos(angle), cell);
      cellAt[point] = cell;
      all[cell]! += ring;
      const local = landRain(lat, lon) * 120, localWarmth = landWarmth(lat, lon), air = airWarmth(lat, lon);
      const airC = air > 150 ? air - 273.15 : air;
      rain[cell]! += ring * (isSea[point] || Number.isNaN(local) ? anyRain(lat, lon) * 365.25 : local);
      const frozen = seaIce(lat, lon), water = seaWarmth(lat, lon);
      ice[cell]! += ring * (frozen > 0 ? frozen / 100 : 0);
      seaTemperature[cell]! += ring * (Number.isNaN(water) ? airC : water);
      warmth[cell]! += ring * (Number.isNaN(localWarmth) ? airC : localWarmth);
      dries[cell]! += ring * drying(Number.isNaN(localWarmth) ? airC : landDrying(lat, lon));
      if (isSea[point]) {
        sea[cell]! += ring;
        depth[cell]! += ring * heights[point]!;
      } else if (lakeAt[point]) {
        const key = lakeKey(cell, lakeAt[point]!);
        lakeArea.set(key, (lakeArea.get(key) ?? 0) + ring);
      } else {
        ground[cell]! += ring * heights[point]!;
        groundArea[cell]! += ring;
        biomeArea[16 * cell + ecoregions[point]!]! += ring;
      }
    }
  }

  const elevation = field(), ocean = new Uint8Array(cellCount);
  for (let i = 0; i < cellCount; i++) ocean[i] = Number(sea[i]! > all[i]! / 2);
  joinSeas(grid, ocean, (i) => sea[i]! / all[i]!);
  for (let i = 0; i < cellCount; i++) {
    elevation[i] = ocean[i] ? Math.min(-10, sea[i]! > 0 ? depth[i]! / sea[i]! : 0) : groundArea[i]! > 0 ? ground[i]! / groundArea[i]! : 0;
  }
  dryLowCoasts(grid, elevation, ocean);

  // A cell belongs to the lake that covers half of it. Large lakes too narrow for that get their best cells.
  const lakeOf = new Uint16Array(cellCount), biggest = new Map<number, { cell: number; area: number }>(), total = new Float64Array(lakes.length);
  for (const [key, area] of lakeArea) {
    const lake = key % lakes.length, i = (key - lake) / lakes.length;
    total[lake]! += area / all[i]!;
    if (area > all[i]! * 0.5 && !ocean[i]) lakeOf[i] = lake;
    if (!ocean[i] && area > (biggest.get(lake)?.area ?? 0)) biggest.set(lake, { cell: i, area });
  }
  for (const [lake, best] of biggest) if (total[lake]! > 0.45 && !lakeOf[best.cell]) lakeOf[best.cell] = lake;

  const temperatureC = new Float32Array(cellCount), rainfallMm = new Float32Array(cellCount), biome = new Uint8Array(cellCount).fill(NOT_OBSERVED);
  for (let i = 0; i < cellCount; i++) {
    rainfallMm[i] = Math.max(1, rain[i]! / all[i]!);
    // The sea is drawn frozen where ice covers it for most of the year.
    const water = seaTemperature[i]! / all[i]!, isFrozen = ice[i]! / all[i]! > 0.5;
    temperatureC[i] = !ocean[i] ? warmth[i]! / all[i]!
      : isFrozen ? Math.min(TEMPERATURE.seaIceC - 0.3, warmth[i]! / all[i]!) : Math.max(TEMPERATURE.seaIceC + 0.3, water);
    if (!ocean[i] && !lakeOf[i]) biome[i] = biomeOf(biomeArea.subarray(16 * i, 16 * i + 16), temperatureC[i]!, rainfallMm[i]!);
  }
  const summerC = temperatureC.map((t, i) => (ocean[i] ? 0 : Math.max(0, dries[i]! / all[i]! - Math.max(0, t))));
  const planet = { elevationM: Float32Array.from(elevation), temperatureC, rainfallMm, biome, course: new Uint8Array(cellCount).fill(NOT_OBSERVED), summerC };
  shapeWater(grid, planet, ocean, lakeOf, cellAt);
  return planet;
}

/** Our name for what grows, from the ecoregions' biome numbers. */
function biomeOf(areas: Float64Array, temperatureC: number, rainfallMm: number): number {
  let most = 0;
  for (let n = 1; n < 16; n++) if (areas[n]! > (most ? areas[most]! : 0)) most = n;
  const wetness = rainfallMm / Math.max(1, potentialEvaporation(temperatureC)), isHot = temperatureC >= 20;
  switch (most) {
    case 1: case 14: return BIOME.rainforest;
    case 2: case 3: return isHot || wetness < 0.95 ? BIOME.savanna : BIOME.rainforest;
    case 4: case 5: return BIOME.temperateForest;
    case 6: return BIOME.borealForest;
    case 7: return BIOME.savanna;
    case 8: return BIOME.grassland;
    case 9: return isHot ? BIOME.savanna : BIOME.grassland;
    case 10: return temperatureC < -2.5 ? BIOME.tundra : isHot ? BIOME.savanna : BIOME.grassland;
    case 11: return temperatureC < -16 ? BIOME.ice : BIOME.tundra;
    case 12: return wetness < 0.75 ? BIOME.grassland : BIOME.temperateForest;
    // Shrubland counts as desert in the source. Most of it is only half dry.
    case 13: return wetness < 0.28 ? BIOME.desert : isHot ? BIOME.savanna : BIOME.grassland;
    case ROCK: return BIOME.ice;
    default: return NOT_OBSERVED;
  }
}

const around = (grid: Grid, cell: number): number[] => [...grid.neighbors.subarray(RING * cell, RING * cell + RING)].filter((j) => j >= 0);

/** Opens straits narrower than a cell, by the way that has the most water already, and drops ponds. */
function joinSeas(grid: Grid, ocean: Uint8Array, share: (cell: number) => number): void {
  const body = new Int32Array(grid.cellCount).fill(-1), bodies: number[][] = [];
  for (let start = 0; start < grid.cellCount; start++) {
    if (!ocean[start] || body[start]! >= 0) continue;
    const cells = [start];
    body[start] = bodies.length;
    for (const i of cells) for (const j of around(grid, i)) if (ocean[j] && body[j]! < 0) { body[j] = bodies.length; cells.push(j); }
    bodies.push(cells);
  }
  const main = bodies.reduce((a, b) => (b.length > a.length ? b : a)), inMain = new Set(main);
  for (const cells of bodies.sort((a, b) => b.length - a.length).slice(1)) {
    const cost = new Map(cells.map((i) => [i, 0])), from = new Map<number, number>(), queue = [...cells], done = new Set<number>();
    let end = -1;
    while (queue.length > 0) {
      const n = queue.reduce((best, i, k) => (cost.get(i)! < cost.get(queue[best]!)! ? k : best), 0), i = queue.splice(n, 1)[0]!;
      if (done.has(i)) continue;
      done.add(i);
      if (inMain.has(i)) { end = i; break; }
      for (const j of around(grid, i)) {
        const next = cost.get(i)! + (ocean[j] ? 0 : 1.05 - share(j));
        if (next < (cost.get(j) ?? 2.5)) { cost.set(j, next); from.set(j, i); queue.push(j); }
      }
    }
    const way: number[] = [];
    for (let i = from.get(end); i !== undefined; i = from.get(i)) if (!ocean[i]) way.push(i);
    if (end < 0 || way.length >= cells.length + 1) {
      if (cells.length > 4) console.log(`  a sea of ${cells.length} cells near ${place(grid, cells[0]!)} stays closed`);
      for (const i of cells) ocean[i] = 0;
      continue;
    }
    for (const i of [...cells, ...way]) { ocean[i] = 1; inMain.add(i); }
  }
}

const place = (grid: Grid, i: number): string => {
  const lon = (Math.atan2(grid.centers[3 * i]!, grid.centers[3 * i + 2]!) * 180) / Math.PI;
  return `${((grid.latitude[i]! * 180) / Math.PI).toFixed(1)}, ${lon.toFixed(1)}`;
};

/** Land below sea level only stays that low where no sea can reach it. */
function dryLowCoasts(grid: Grid, elevation: Float64Array, ocean: Uint8Array): void {
  const cells = Array.from(ocean.keys()).filter((i) => ocean[i]), seen = Uint8Array.from(ocean);
  for (const i of cells) {
    for (const j of around(grid, i)) {
      if (seen[j]) continue;
      seen[j] = 1;
      if (elevation[j]! >= 2) continue;
      elevation[j] = 2;
      cells.push(j);
    }
  }
}

/** Whether the sea is within about 100 km. */
function isNearSea(point: number): boolean {
  const column = point % COLUMNS, row = (point - column) / COLUMNS;
  for (let r = Math.max(0, row - 12); r <= Math.min(ROWS - 1, row + 12); r++) {
    for (let c = -12; c <= 12; c++) if (isSea[r * COLUMNS + ((column + c + COLUMNS) % COLUMNS)]) return true;
  }
  return false;
}

/** The way across an estuary that is narrower than a cell: at most three cells, ending at sea. */
function wayToSea(grid: Grid, ocean: Uint8Array, start: number): number[] {
  const ways = [[start]];
  for (const way of ways) {
    const i = way.at(-1)!;
    if (ocean[i]) return way;
    if (way.length < 4) for (const j of around(grid, i)) if (!way.includes(j)) ways.push([...way, j]);
  }
  return [];
}

/** Samples along rivers lie this far apart, degrees, and loose ends join a river within this distance. */
const RIVER_STEP = 0.05, RIVER_GAP = 0.12;

/**
 * The next cell downstream for every cell with a river; -1 where one ends.
 *
 * Rivers of different basins often share a cell, so this follows the lines
 * themselves from their mouths up. A cell then takes the course of its largest
 * river, the one with the most river above it. That number only grows on the
 * way down, so no course can lead in a circle.
 */
function followRivers(grid: Grid, ocean: Uint8Array, lakeOf: Uint16Array, cellAt: Int32Array): Map<number, number> {
  const at: (readonly [lon: number, lat: number])[] = [], links: number[][] = [], ends: number[] = [];
  const nodes = new Map<string, number>(), bins = new Map<string, number[]>();
  const binOf = (lon: number, lat: number): string => `${Math.floor(lon / RIVER_GAP)} ${Math.floor(lat / RIVER_GAP)}`;
  const nodeAt = (lon: number, lat: number): number => {
    const key = `${lon.toFixed(3)} ${lat.toFixed(3)}`;
    let node = nodes.get(key);
    if (node === undefined) {
      nodes.set(key, node = at.push([lon, lat]) - 1);
      links.push([]);
      bins.set(binOf(lon, lat), [...(bins.get(binOf(lon, lat)) ?? []), node]);
    }
    return node;
  };
  const link = (a: number, b: number): void => {
    if (a === b) return;
    links[a]!.push(b);
    links[b]!.push(a);
  };
  const drawn = GAPS.map((line) => ({ geometry: { type: 'LineString', coordinates: line }, properties: { name: '', featurecla: 'River' } }));
  for (const { geometry, properties } of [...rivers, ...drawn]) {
    if (!geometry || /Canal/.test(properties.featurecla) || NO_RIVERS.test(properties.name ?? '')) continue;
    const lines = (geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates) as unknown as number[][][];
    for (const line of lines) {
      let last = nodeAt(line[0]![0]!, line[0]![1]!);
      ends.push(last);
      for (let k = 1; k < line.length; k++) {
        const [lon, lat] = line[k]!, [lon0, lat0] = line[k - 1]!;
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(lon! - lon0!), Math.abs(lat! - lat0!)) / RIVER_STEP));
        for (let s = 1; s <= steps; s++) {
          const node = nodeAt(lon0! + ((lon! - lon0!) * s) / steps, lat0! + ((lat! - lat0!) * s) / steps);
          link(last, node);
          last = node;
        }
      }
      ends.push(last);
    }
  }
  const cellOf = at.map(([lon, lat]) => cellAt[pointAt(lat, lon)]!);
  for (const end of ends) {
    if (links[end]!.length > 1) continue;
    const [lon, lat] = at[end]!, own = new Set([end]);
    for (const n of own) if (own.size < 12) for (const m of links[n]!) own.add(m);
    let nearest = -1, gap = RIVER_GAP;
    for (const x of [-1, 0, 1]) {
      for (const y of [-1, 0, 1]) {
        for (const n of bins.get(binOf(lon + x * RIVER_GAP, lat + y * RIVER_GAP)) ?? []) {
          const distance = Math.hypot(at[n]![0] - lon, at[n]![1] - lat);
          if (!own.has(n) && distance < gap) [nearest, gap] = [n, distance];
        }
      }
    }
    if (nearest >= 0) link(end, nearest);
  }

  // From the mouths up, the nearest first.
  const next = new Int32Array(at.length).fill(-2), queue = new CellQueue(8 * at.length), order: number[] = [];
  const far = new Float64Array(at.length).fill(Infinity), estuary = new Map<number, number[]>();
  const start = (node: number): void => {
    next[node] = -1;
    far[node] = 0;
    queue.push(node, 0);
  };
  for (const end of ends) {
    const [lon, lat] = at[end]!, point = pointAt(lat, lon);
    if (links[end]!.length > 1 || heights[point]! >= 15 || !isNearSea(point)) continue;
    const way = wayToSea(grid, ocean, cellOf[end]!);
    if (way.length === 0) continue;
    estuary.set(end, way);
    start(end);
  }
  cellOf.forEach((i, node) => { if (next[node] === -2 && lakeOf[i] && lakes[lakeOf[i]!]!.isEnd) start(node); });
  const done = new Uint8Array(at.length);
  while (queue.length > 0) {
    const node = queue.pop();
    if (done[node]) continue;
    done[node] = 1;
    order.push(node);
    for (const other of links[node]!) {
      const distance = far[node]! + Math.hypot(at[node]![0] - at[other]![0], at[node]![1] - at[other]![1]);
      if (distance >= far[other]!) continue;
      far[other] = distance;
      next[other] = node;
      queue.push(other, distance);
    }
  }
  const size = new Float64Array(at.length).fill(1), largest = new Map<number, number>();
  for (const node of order.toReversed()) {
    if (next[node]! >= 0) size[next[node]!]! += size[node]!;
    const best = largest.get(cellOf[node]!);
    if (best === undefined || size[node]! > size[best]!) largest.set(cellOf[node]!, node);
  }
  const below = new Map<number, number>();
  for (const [i, node] of largest) {
    let n = node;
    while (n >= 0 && cellOf[n] === i) {
      const way = estuary.get(n);
      if (way && next[n] === -1) {
        way.forEach((cell, k) => { if (k > 0 && !below.has(way[k - 1]!)) below.set(way[k - 1]!, cell); });
        if (ocean[way.at(-1)!]) below.set(way.at(-1)!, -1);
      }
      n = next[n]!;
    }
    if (ocean[i]) below.set(i, -1);
    else if (n >= 0 && around(grid, i).includes(cellOf[n]!)) below.set(i, cellOf[n]!);
    else if (!below.has(i)) below.set(i, -1);
  }
  // Estuaries were added around the rivers, so look for circles once more.
  for (const first of below.keys()) {
    const seen = new Set<number>();
    for (let i = first; i >= 0; i = below.get(i) ?? -1) {
      if (seen.has(i)) { below.set(i, -1); break; }
      seen.add(i);
    }
  }
  return below;
}

/**
 * The map of rivers leaves gaps where one widens into an estuary or a great
 * lake. These lines, longitude and latitude, join the ends across them.
 */
const GAPS: readonly (readonly (readonly [number, number])[])[] = [
  // Amazon, Xingu, Tocantins, Congo, Yangtze
  [[-52.712, -1.584], [-51.5, -0.9], [-50.5, 0.2], [-49.5, 1]],
  [[-52.256, -1.699], [-51.5, -0.9]],
  [[-49.67, -2.676], [-49.1, -1.6], [-48.3, -0.5]],
  [[13.184, -5.856], [12.2, -6.05]],
  [[119.606, 32.197], [120.5, 31.95], [121.3, 31.7], [122.3, 31.4]],
  // St. Lawrence, then Lakes Ontario, Erie, Huron and Superior, and Lake Michigan
  [[-74.713, 44.999], [-73.5, 45.5], [-72.5, 46.3], [-71.2, 46.8], [-69.5, 47.9], [-67, 49.2]],
  [[-75.792, 44.497], [-76.6, 44.1], [-77.8, 43.6], [-79.059, 43.278]],
  [[-79.066, 43.106], [-79, 42.8], [-81.2, 42.2], [-83.1, 41.9], [-83.1, 42.3], [-82.645, 42.558]],
  [[-82.417, 43.017], [-82.2, 44.5], [-83.5, 45.6], [-84.5, 45.9], [-84.2, 46.3], [-84.7, 46.5], [-87, 47.5], [-90, 47.2]],
  [[-84.5, 45.9], [-86, 45.6], [-87, 43.5], [-87, 42.2]],
];

/** Links between two river systems. */
const NO_RIVERS = /Casiquiare|Canal/;

/** How deep lakes are made, m. Deep enough to count as lakes. */
const LAKE_DEPTH_M = 60;

/**
 * Cuts river valleys and lake beds into the heights. A mean over 120 km hides
 * every gorge, so without this the Congo would drown its own basin.
 */
function shapeWater(grid: Grid, planet: Observed, ocean: Uint8Array, lakeOf: Uint16Array, cellAt: Int32Array): void {
  const { elevationM: height, course } = planet;
  const below = followRivers(grid, ocean, lakeOf, cellAt);

  // Lakes get a flat bed under their real surface: the lowest ground on their shore.
  const lakeCells = new Map<number, number[]>();
  lakeOf.forEach((lake, i) => { if (lake) lakeCells.set(lake, [...(lakeCells.get(lake) ?? []), i]); });
  const surface = new Map<number, number>();
  for (const [lake, cells] of lakeCells) {
    const own = new Set(cells), rim: number[] = [];
    for (let point = 0; point < POINTS - COLUMNS; point++) {
      if ((lakeAt[point] === lake) !== (lakeAt[point + COLUMNS] === lake)) rim.push(heights[lakeAt[point] === lake ? point + COLUMNS : point]!);
    }
    rim.sort((a, b) => a - b);
    const level = lakes[lake]!.name === 'Caspian Sea' ? -28 : Math.max(3, rim[Math.floor(rim.length * 0.1)] ?? 3);
    surface.set(lake, level);
    for (const i of cells) {
      height[i] = level - LAKE_DEPTH_M;
      for (const j of around(grid, i)) if (!own.has(j) && !ocean[j] && !lakeOf[j]) height[j] = Math.max(height[j]!, level + 2);
    }
  }

  /** River cells from the mouths up. */
  const order = [...below].filter(([, next]) => next < 0).map(([i]) => i), above = new Map<number, number[]>();
  for (const [i, next] of below) if (next >= 0) above.set(next, [...(above.get(next) ?? []), i]);
  for (const i of order) order.push(...(above.get(i) ?? []));
  // Beds drop by at least 1 m a cell, which leaves no doubt about the direction.
  const lowest = new Map<number, number>();
  for (const i of order) {
    const next = below.get(i)!;
    if (next < 0) lowest.set(i, lakeOf[i] ? surface.get(lakeOf[i]!)! : 0);
    else {
      lowest.set(i, Math.max(lowest.get(next)! + 1, lakeOf[i] ? surface.get(lakeOf[i]!)! : -Infinity));
      if (!lakeOf[i] || !lakeOf[next]) course[i] = [...grid.neighbors.subarray(RING * i, RING * i + RING)].indexOf(next);
    }
  }
  const upstreamFirst = [...order].reverse();
  const cutBeds = (): void => {
    for (const i of upstreamFirst) {
      const next = below.get(i)!;
      if (ocean[i]) continue;
      if (!lakeOf[i]) height[i] = Math.max(Math.round(height[i]!), lowest.get(i)!);
      if (next < 0 || ocean[next] || lakeOf[next]) continue;
      height[next] = Math.min(height[next]!, (lakeOf[i] ? surface.get(lakeOf[i]!)! : height[i]!) - 1);
    }
  };

  // Whatever still fills with water, but is no lake on Earth, drains through a valley the grid is too coarse for.
  // Lakes that no river leaves on the map still have a way out.
  const outlets = (): void => {
    for (const [lake, cells] of lakeCells) {
      if (lakes[lake]!.isEnd || cells.some((i) => below.has(i) && below.get(i)! >= 0 && lakeOf[below.get(i)!] !== lake)) continue;
      cutValley(grid, height, ocean, (i) => lakeOf[i] !== 0, cells[0]!, surface.get(lake)! - 1);
    }
  };
  let left: number[] = [];
  for (let round = 0; round < 40; round++) {
    cutBeds();
    outlets();
    const { lake } = computeHydrology(grid, height, ocean, planet.temperatureC, planet.rainfallMm, undefined, planet);
    const wet = new Set(Array.from(lake.keys()).filter((i) => !lakeOf[i] && (lake[i] === LAKE.open || lake[i] === LAKE.closed)));
    left = [];
    let cuts = 0;
    while (wet.size > 0) {
      const pond = [wet.values().next().value!];
      wet.delete(pond[0]!);
      for (const i of pond) for (const j of around(grid, i)) if (wet.delete(j)) pond.push(j);
      const deepest = pond.reduce((a, b) => (height[b]! < height[a]! ? b : a));
      if (cutValley(grid, height, ocean, (i) => lakeOf[i] !== 0, deepest)) cuts++;
      else left.push(deepest);
    }
    if (cuts === 0) break;
  }
  if (left.length > 0) console.log(`  still wet: ${left.map((i) => place(grid, i)).join('; ')}`);
}

/** Valleys longer than this are not cut: then the hollow really has no way out, km. */
const LONGEST_VALLEY_KM = 1300;

/** Cuts an even slope from a hollow along the lowest way to lower ground, a lake or the sea. */
function cutValley(grid: Grid, height: Float32Array, ocean: Uint8Array, isLake: (cell: number) => boolean, start: number, top = height[start]!): boolean {
  const queue = new CellQueue(grid.cellCount * 2), from = new Map([[start, -1]]), level = new Map([[start, top]]);
  queue.push(start, top);
  while (queue.length > 0) {
    const i = queue.pop();
    if (i !== start && (ocean[i] || (!isLake(i) && height[i]! < top - 1) || (isLake(i) && height[i]! + LAKE_DEPTH_M < top - 1))) {
      const way: number[] = [];
      for (let step = i; step >= 0; step = from.get(step)!) way.unshift(step);
      if (way.length * grid.spacingKm > LONGEST_VALLEY_KM) return false;
      const bottom = Math.max(ocean[i] ? 0 : height[i]!, ocean[i] ? 0 : isLake(i) ? height[i]! + LAKE_DEPTH_M : -Infinity);
      let cut = false;
      way.slice(1, -1).forEach((cell, n) => {
        const goal = top + ((Math.min(top, bottom) - top) * (n + 1)) / (way.length - 1);
        if (isLake(cell) || height[cell]! <= goal) return;
        height[cell] = goal;
        cut = true;
      });
      return cut;
    }
    for (const j of around(grid, i)) {
      if (from.has(j)) continue;
      from.set(j, i);
      level.set(j, Math.max(level.get(i)!, height[j]!));
      queue.push(j, level.get(j)!);
    }
  }
  return false;
}

const planets = EARTH_LEVELS.map((level) => {
  const planet = buildPlanet(getGrid(level));
  say(`built grid ${level}`);
  return planet;
});
const bytes = writeEarth(planets);
writeFileSync(new URL('../src/earth/earth.bin', import.meta.url), bytes);
say(`wrote ${bytes.length} bytes`);
