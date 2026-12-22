import * as THREE from 'three';
import { expect, test } from 'vitest';
import { emptyLook, readLook, type Look } from '../../src/render/look.ts';
import { noiseTile } from '../../src/render/noise.ts';
import { LAYERS, paintCell } from '../../src/render/palette.ts';
import { surfGeometry } from '../../src/render/ribbons.ts';
import { drawnGeometry, riverGeometry } from '../../src/render/rivers.ts';
import { BIOME } from '../../src/sim/biomes.ts';
import { BIOME_LIMITS, PLANET_RADIUS_KM } from '../../src/sim/constants.ts';
import { findReaches, RiverCourse } from '../../src/sim/course.ts';
import { emptyDrawing, UNPAINTED } from '../../src/sim/drawing.ts';
import { getGrid, RING, ringSize } from '../../src/sim/grid.ts';
import { LAKE } from '../../src/sim/hydrology.ts';
import { findRidgeSite, raiseRidge, toLocal } from '../../src/sim/scenarios.ts';
import { simulateClimate, type Climate } from '../../src/sim/simulate.ts';
import { seededElevation } from '../../src/sim/terrain.ts';
import { DEFAULT_SETTINGS } from '../../src/sim/world.ts';

const grid = getGrid(5);
const elevation = seededElevation(grid, 53);
const before = simulateClimate(grid, elevation, DEFAULT_SETTINGS);
const site = findRidgeSite(grid, before.ocean, 1);
raiseRidge(grid, elevation, site, 3500);
const after = simulateClimate(grid, elevation, DEFAULT_SETTINGS);

const unpainted = new Uint8Array(grid.cellCount).fill(UNPAINTED);
function look(climate: Climate | undefined, heightM: Float32Array, paint = unpainted): Look {
  const found = emptyLook(grid.cellCount);
  readLook(grid, climate, heightM, paint, found);
  return found;
}
const seen = look(after, after.heightM), seenBefore = look(before, before.heightM);
const isLake = (i: number): boolean => after.hydrology.lake[i] === LAKE.open || after.hydrology.lake[i] === LAKE.closed;
const cells = Array.from({ length: grid.cellCount }, (_, i) => i);
const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

test('trees stand only where the climate suits them, and never in water or high up', () => {
  const woods: readonly number[] = [BIOME.borealForest, BIOME.temperateForest, BIOME.rainforest];
  const bare: readonly number[] = [BIOME.ice, BIOME.tundra, BIOME.desert];
  let wooded = 0;
  for (const i of cells) {
    const trees = seen.cover[4 * i]!, biome = after.biome[i]!;
    if (after.ocean[i] || isLake(i) || bare.includes(biome) || after.heightM[i]! > 3000) expect(trees, `cell ${i}`).toBe(0);
    else if (woods.includes(biome) && after.heightM[i]! < 1900) {
      expect(trees, `cell ${i}`).toBeGreaterThan(0.8);
      wooded++;
    }
  }
  expect(wooded).toBeGreaterThan(100);
});

test('raising a ridge puts snow on it', () => {
  const snowy = (of: Look): number => cells.filter((i) => of.cover[4 * i + 1]! > 0.4 && after.biome[i] !== BIOME.ice && before.biome[i] !== BIOME.ice).length;
  expect(snowy(seen)).toBeGreaterThan(snowy(seenBefore) + 5);
});

test('the shore follows the simulation, and land keeps its colour up to the beach', () => {
  for (const i of cells) {
    const isWater = after.ocean[i] === 1 || isLake(i), [r, g, b, land] = seen.ground.subarray(4 * i, 4 * i + 4);
    expect(land).toBe(isWater ? 0 : 1);
    // Even a lone island or pond stays on its own side of the shore.
    expect(Math.sign(seen.shape[4 * i + 1]!), `cell ${i}`).toBe(isWater ? -1 : 1);
    // Colours are blended by their share of land, so water must not add any.
    if (isWater) expect([r, g, b]).toEqual([0, 0, 0]);
    else expect(Math.min(r!, g!, b!)).toBeGreaterThan(0);
  }
});

test('what the visitor paints shows at once, before the climate has caught up', () => {
  const i = cells.find((cell) => after.biome[cell] === BIOME.desert && after.heightM[cell]! < 1000)!;
  const paint = unpainted.slice().fill(BIOME.rainforest, i, i + 1);
  expect(seen.cover[4 * i]).toBe(0);
  expect(look(after, after.heightM, paint).cover[4 * i]).toBe(1);
  // New land in the sea is bare, and has no trees until the climate says so.
  const sea = cells.find((cell) => after.ocean[cell] === 1 && after.biome[cell] === BIOME.ocean)!, heightM = after.heightM.slice();
  heightM[sea] = 300;
  const raised = look(after, heightM);
  expect([raised.ground[4 * sea + 3], raised.cover[4 * sea]]).toEqual([1, 0]);
  // Before the first climate there is only sea and bare land.
  const early = look(undefined, after.heightM);
  expect(cells.filter((cell) => early.cover[4 * cell]! > 0 || early.cover[4 * cell + 3]! > 0)).toEqual([]);
});

test('sea ice thins out toward open water', () => {
  const ice = cells.map((i) => seen.cover[4 * i + 2]!);
  expect(ice.filter((amount) => amount > 0.95).length).toBeGreaterThan(20);
  expect(ice.filter((amount) => amount > 0.05 && amount < 0.95).length).toBeGreaterThan(20);
  expect(cells.filter((i) => seen.ground[4 * i + 3] === 1 && ice[i]! > 0)).toEqual([]);
});

test('clouds hang only where it rains, and gather on the windy side of a ridge', () => {
  const windy: number[] = [], sheltered: number[] = [];
  for (const i of cells) {
    const cloud = seen.cover[4 * i + 3]!;
    if (after.moisture.rainfallMm[i]! < 250) expect(cloud, `cell ${i}`).toBe(0);
    const at = toLocal(site, grid.centers[3 * i]!, grid.centers[3 * i + 1]!, grid.centers[3 * i + 2]!);
    if (!at || Math.abs(at.left) > 1200 || Math.abs(at.ahead) > 1500) continue;
    (at.ahead < 0 ? windy : sheltered).push(cloud);
  }
  expect(mean(windy)).toBeGreaterThan(0.1);
  expect(mean(windy)).toBeGreaterThan(5 * mean(sheltered));
});

test('the noise repeats without a seam, and is the same every time', () => {
  const { data, width } = noiseTile().image as { data: Uint16Array; width: number };
  expect(noiseTile().image.data).toEqual(data);
  const soft = (x: number, y: number): number => THREE.DataUtils.fromHalfFloat(data[4 * (x + width * y)]!);
  let across = 0, inside = 0;
  for (let y = 0; y < width; y++) {
    across = Math.max(across, Math.abs(soft(0, y) - soft(width - 1, y)));
    for (let x = 1; x < width; x++) inside = Math.max(inside, Math.abs(soft(x, y) - soft(x - 1, y)));
  }
  expect(across).toBeLessThanOrEqual(1.2 * inside);
});

test('lakes and seas are painted exactly where the simulation has water', () => {
  const colorOf = (name: string): readonly number[] => LAYERS.biome.legend.find(({ label }) => label === name)!.color;
  const out = new Uint8Array(4);
  let lakes = 0;
  for (let i = 0; i < grid.cellCount; i++) {
    paintCell(after, 'biome', i, after.heightM[i]!, out, 0);
    const isLake = !after.ocean[i] && (after.hydrology.lake[i] === LAKE.open || after.hydrology.lake[i] === LAKE.closed);
    // The simulation freezes lakes in the coldest places, and they are painted as ice.
    const isFrozen = after.temperatureC[i]! < BIOME_LIMITS.iceBelowC;
    if (isLake) expect([...out.subarray(0, 3)]).toEqual(colorOf(isFrozen ? 'Ice' : 'Lake'));
    else expect([...out.subarray(0, 3)]).not.toEqual(colorOf('Lake'));
    if (isLake && !isFrozen) lakes++;
    if (after.ocean[i]) expect(out[2]).toBeGreaterThan(out[0]!);
  }
  expect(lakes).toBeGreaterThan(5);
});

test('surf runs along every border of land and sea, and nowhere else', () => {
  let borders = 0;
  for (let i = 0; i < grid.cellCount; i++) {
    if (after.ocean[i]) continue;
    for (let k = 0; k < ringSize(grid.neighbors, i); k++) borders += after.ocean[grid.neighbors[RING * i + k]!]!;
  }
  const cells = surfGeometry(grid, after).getAttribute('cells');
  expect(borders).toBeGreaterThan(100);
  expect(cells.count).toBe(4 * borders);
  for (let v = 0; v < cells.count; v++) {
    const around = [cells.getX(v), cells.getY(v), cells.getZ(v)].map((cell) => after.ocean[cell]);
    expect(around).toContain(1);
    expect(around).toContain(0);
  }
});

test('rivers are drawn exactly where the simulation has them', () => {
  const { river, downstream } = after.hydrology;
  const cells = riverGeometry(grid, after).getAttribute('cells');
  const drawn = new Set<number>(), allowed = new Set<number>(), wanted = new Set<number>();
  // The first of the cells a point hangs from is the one it lies in.
  for (let v = 0; v < cells.count; v++) drawn.add(cells.getX(v));
  for (let i = 0; i < grid.cellCount; i++) {
    if (!river[i] || downstream[i]! < 0) continue;
    wanted.add(i);
    allowed.add(i).add(downstream[i]!);
  }
  expect(wanted.size).toBeGreaterThan(20);
  expect([...wanted].filter((i) => !drawn.has(i))).toEqual([]);
  expect([...drawn].filter((i) => !allowed.has(i))).toEqual([]);
});

test('rivers bend without a corner, and lie on the ground', () => {
  const ribbon = riverGeometry(grid, after);
  const position = ribbon.getAttribute('position'), flow = ribbon.getAttribute('flow'), cells = ribbon.getAttribute('cells');
  const weights = ribbon.getAttribute('weights');
  const middle = (v: number): [number, number, number] => [
    (position.getX(v) + position.getX(v + 1)) / 2, (position.getY(v) + position.getY(v + 1)) / 2, (position.getZ(v) + position.getZ(v + 1)) / 2,
  ];
  let corners = 0, bends = 0;
  // Stations come in pairs, one point on either side of the river.
  for (let v = 0; v + 5 < position.count; v += 2) {
    const sum = weights.getX(v) + weights.getY(v) + weights.getZ(v) + weights.getW(v);
    expect(sum).toBeCloseTo(1, 4);
    if (cells.getX(v) !== cells.getX(v + 4) || !(flow.getX(v) > flow.getX(v + 2) && flow.getX(v + 2) > flow.getX(v + 4))) continue;
    const [a, b, c] = [middle(v), middle(v + 2), middle(v + 4)];
    const before = a.map((x, k) => b[k]! - x), then = b.map((x, k) => c[k]! - x);
    const lengths = Math.hypot(...before) * Math.hypot(...then);
    if (lengths === 0) continue;
    bends++;
    if (before.reduce((total, x, k) => total + x * then[k]!, 0) / lengths < Math.cos(Math.PI / 4)) corners++;
  }
  expect(bends).toBeGreaterThan(100);
  expect(corners / bends).toBeLessThan(0.01);
});

test('a drawn river shows along its line, and the rivers it meets run into it', () => {
  const ground = elevation.slice(), drawing = emptyDrawing(grid.cellCount);
  // Straight across the rivers that are there already.
  const [x, y, z] = site.origin, line = Array.from({ length: 41 }, (_, n) => {
    const share = (n - 20) * 0.012, length = Math.hypot(x + share, y - share, z);
    return [(x + share) / length, (y - share) / length, z / length] as const;
  });
  new RiverCourse(grid, ground, drawing, 0, 5).extend(line);
  const climate = simulateClimate(grid, ground, DEFAULT_SETTINGS, drawing);
  const reaches = findReaches(grid, drawing, (cell) => climate.ocean[cell] === 1);
  const ribbon = drawnGeometry(grid, climate, reaches), position = ribbon.getAttribute('position'), weights = ribbon.getAttribute('weights');
  const kmTo = (v: number, [a, b, c]: readonly [number, number, number]): number =>
    PLANET_RADIUS_KM * Math.hypot(position.getX(v) - a, position.getY(v) - b, position.getZ(v) - c);
  expect(position.count).toBeGreaterThan(200);
  for (let v = 0; v < position.count; v++) {
    expect(Math.min(...line.map((place) => kmTo(v, place)))).toBeLessThan(140);
    expect(weights.getX(v) + weights.getY(v) + weights.getZ(v) + weights.getW(v)).toBeCloseTo(1, 4);
  }
  const own = new Set(reaches.flatMap(({ cells }) => cells)), { river, downstream } = climate.hydrology;
  const joining = [...own].filter((i) => [...river.keys()].some((j) => river[j] && downstream[j] === i && !own.has(j)));
  expect(joining.length).toBeGreaterThan(2);
  const natural = riverGeometry(grid, climate, reaches).getAttribute('cells'), drawn = new Set<number>();
  for (let v = 0; v < natural.count; v++) drawn.add(natural.getX(v));
  expect(joining.filter((i) => !drawn.has(i))).toEqual([]);
});
