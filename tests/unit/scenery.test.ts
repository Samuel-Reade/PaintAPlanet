import type * as THREE from 'three';
import { expect, test } from 'vitest';
import { CellTextures } from '../../src/render/cellTextures.ts';
import { LAYERS, paintCell } from '../../src/render/palette.ts';
import { surfGeometry } from '../../src/render/ribbons.ts';
import { drawnGeometry, riverGeometry } from '../../src/render/rivers.ts';
import { cloudAt, cloudsOver, propAt, Scenery, type Prop } from '../../src/render/scenery.ts';
import { BIOME } from '../../src/sim/biomes.ts';
import { BIOME_LIMITS, PLANET_RADIUS_KM } from '../../src/sim/constants.ts';
import { findReaches, RiverCourse } from '../../src/sim/course.ts';
import { emptyDrawing } from '../../src/sim/drawing.ts';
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

function count(climate: Climate, wanted: (prop: Prop, cell: number) => boolean): number {
  let total = 0;
  for (let i = 0; i < grid.cellCount; i++) {
    const found = propAt(grid, climate, i);
    if (found && wanted(found.prop, i)) total++;
  }
  return total;
}

test('plants stand only where the climate suits them, and never in water', () => {
  const home: Readonly<Partial<Record<Prop, number>>> = {
    pine: BIOME.borealForest, tree: BIOME.temperateForest, jungle: BIOME.rainforest,
    acacia: BIOME.savanna, cactus: BIOME.desert, bush: BIOME.grassland,
  };
  for (const [prop, biome] of Object.entries(home)) {
    expect(count(after, (p) => p === prop), prop).toBeGreaterThan(0);
    expect(count(after, (p, i) => p === prop && after.biome[i] !== biome), prop).toBe(0);
  }
  expect(count(after, (_, i) => after.ocean[i] === 1 || after.hydrology.lake[i] !== 0)).toBe(0);
  expect(count(after, (p, i) => p !== 'peak' && after.hydrology.river[i] === 1)).toBe(0);
});

test('raising a ridge raises peaks', () => {
  const peaks = (climate: Climate): number => count(climate, (prop) => prop === 'peak');
  expect(peaks(after)).toBeGreaterThan(peaks(before) + 5);
});

test('the same world always gets the same scenery', () => {
  const list = (): unknown[] => Array.from({ length: grid.cellCount }, (_, i) => propAt(grid, after, i));
  expect(list()).toEqual(list());
});

test('clouds hang only where it rains', () => {
  const clouds = cloudsOver(after, 30);
  expect(clouds.length).toBeGreaterThan(10);
  for (const { cell } of clouds) {
    expect(after.moisture.rainfallMm[cell]).toBeGreaterThan(1000);
    expect(after.biome[cell]).not.toBe(BIOME.desert);
  }
});

test('clouds gather on the windy side of a ridge', () => {
  let windy = 0, sheltered = 0;
  for (const cloud of cloudsOver(after, 30)) {
    for (let age = 0; age < 1; age += 0.02) {
      const { place, size } = cloudAt(grid, after, cloud, age);
      const at = toLocal(site, place.x, place.y, place.z);
      if (!at || Math.abs(at.left) > 1200 || Math.abs(at.ahead) > 1500) continue;
      if (at.ahead < 0) windy += size;
      else sheltered += size;
    }
  }
  expect(windy).toBeGreaterThan(0);
  expect(windy).toBeGreaterThan(5 * sheltered);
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

test('new scenery grows in once, and stands at once for reduced motion', () => {
  /** When each prop on show was planted, on the scenery's own clock, by place. */
  const planted = (scenery: Scenery): Map<string, number> => {
    const found = new Map<string, number>();
    for (const mesh of scenery.group.children.slice(0, -2) as THREE.Mesh[]) {
      const place = mesh.geometry.getAttribute('place'), look = mesh.geometry.getAttribute('look');
      for (let n = 0; n < place.count; n++) found.set(`${place.getW(n)}`, look.getZ(n));
    }
    return found;
  };
  const lively = new Scenery(grid, new CellTextures(grid), 0, false);
  lively.animate(5);
  lively.update(before);
  const first = planted(lively);
  expect(first.size).toBeGreaterThan(100);
  for (const born of first.values()) expect(born).toBeGreaterThanOrEqual(5);
  lively.animate(5);
  lively.update(before);
  expect(planted(lively)).toEqual(first);
  lively.update(after);
  expect([...planted(lively).values()].some((born) => born >= 10)).toBe(true);

  const still = new Scenery(grid, new CellTextures(grid), 0, true);
  still.update(after);
  for (const born of planted(still).values()) expect(born).toBeLessThan(-1);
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
