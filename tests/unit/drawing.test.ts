import { describe, expect, test } from 'vitest';
import { Session } from '../../src/app/session.ts';
import { BIOME, type Biome } from '../../src/sim/biomes.ts';
import { BRUSH, PLANET_RADIUS_KM, RIVER } from '../../src/sim/constants.ts';
import { findReaches, type Reach } from '../../src/sim/course.ts';
import { drawnFlow, UNPAINTED } from '../../src/sim/drawing.ts';
import { describePlace } from '../../src/sim/explain.ts';
import { getGrid, nearestCell, RING, ringSize } from '../../src/sim/grid.ts';
import { LAKE } from '../../src/sim/hydrology.ts';
import type { RainRecord } from '../../src/sim/observed.ts';
import { findShore, previewSteps, simulateClimate, type Climate } from '../../src/sim/simulate.ts';
import { finish } from '../../src/sim/steps.ts';
import { buildLand } from '../../src/sim/terrain.ts';
import { DEFAULT_SETTINGS, OCEAN_SEED, type Brush, type WorldSettings } from '../../src/sim/world.ts';

const grid = getGrid(5);
/** How the page opens. */
const STEADY: WorldSettings = { ...DEFAULT_SETTINGS, living: false };
const LAND: Brush = { tool: 'land', radius: 40, strength: 5 };
const biomeBrush = (biome: Biome, radius = 21): Brush => ({ tool: 'biome', biome, radius, strength: 5 });

type Place = readonly [number, number, number];
/** A place by latitude and longitude, degrees. */
const at = (lat: number, lon: number): Place => {
  const a = (lat * Math.PI) / 180, o = (lon * Math.PI) / 180;
  return [Math.cos(a) * Math.sin(o), Math.sin(a), Math.cos(a) * Math.cos(o)];
};
const cellAt = (lat: number, lon: number): number => nearestCell(grid, ...at(lat, lon));
const distanceKm = (cell: number, [x, y, z]: Place): number =>
  PLANET_RADIUS_KM * Math.acos(Math.min(1, grid.centers[3 * cell]! * x + grid.centers[3 * cell + 1]! * y + grid.centers[3 * cell + 2]! * z));

/** Drags through some places, then holds still for a number of ticks. */
function drag(session: Session, brush: Brush, stops: readonly (readonly [lat: number, lon: number])[], ticks = 0): boolean {
  session.beginStroke(brush);
  stops.forEach(([lat, lon], n) => {
    const [fromLat, fromLon] = stops[Math.max(0, n - 1)]!;
    for (let k = 1; k <= 20; k++) session.moveBrush(...at(fromLat + ((lat - fromLat) * k) / 20, fromLon + ((lon - fromLon) * k) / 20));
  });
  for (let n = 0; n < ticks; n++) session.linger();
  return session.endStroke();
}
const climateOf = ({ elevationM, settings, drawing }: Session): Climate => simulateClimate(grid, elevationM, settings, drawing);
/** An island about 3,000 km across around 0° N 0° E. */
function island(settings = STEADY): Session {
  const session = new Session(grid, OCEAN_SEED, settings);
  drag(session, LAND, [[-8, -8], [8, -8], [8, 8], [-8, 8], [-8, 0], [8, 0]]);
  return session;
}

test('a planet starts as open sea, at any sea level', () => {
  for (const seaLevelM of [-1000, 0, 1000]) {
    const session = new Session(grid, OCEAN_SEED, { ...STEADY, seaLevelM });
    expect(findShore(grid, session.elevationM, session.settings, session.drawing.paint).ocean).not.toContain(0);
    expect(new Set(climateOf(session).biome)).toEqual(new Set([BIOME.ocean]));
  }
});

describe('drawing land', () => {
  test('brings land out of the sea at the first touch, exactly under the brush', () => {
    const session = new Session(grid, OCEAN_SEED, STEADY);
    drag(session, LAND, [[0, 0]]);
    const { ocean } = climateOf(session), rim = LAND.radius * BRUSH.radiusStepKm;
    for (let i = 0; i < grid.cellCount; i++) {
      const km = distanceKm(i, at(0, 0));
      if (km < rim - 1) expect(ocean[i]).toBe(0);
      if (km > rim + 1) expect(ocean[i]).toBe(1);
    }
  });

  test('rises the longer the brush stays, first plains and then mountains', () => {
    // Five ticks a second, as the gestures send them.
    const heights = [0, 5, 15, 30].map((ticks) => {
      const session = new Session(grid, OCEAN_SEED, STEADY);
      drag(session, LAND, [[0, 0]], ticks);
      return session.elevationM[cellAt(0, 0)]!;
    });
    for (let n = 1; n < heights.length; n++) expect(heights[n]).toBeGreaterThan(heights[n - 1]! + 200);
    expect(heights[0]).toBeLessThan(200);
    expect(heights[3]).toBeGreaterThan(1500);
  });

  test('rises with every pass too, whichever biome is drawn', () => {
    const session = island(), middle = cellAt(0, 0);
    let last = session.elevationM[middle]!;
    for (const brush of [LAND, biomeBrush(BIOME.desert), biomeBrush(BIOME.rainforest)]) {
      drag(session, brush, [[-6, 0], [6, 0]]);
      expect(session.elevationM[middle]).toBeGreaterThan(last + 50);
      last = session.elevationM[middle]!;
    }
  });
});

describe('drawing biomes', () => {
  test('puts any biome anywhere, whatever the climate would do', () => {
    for (const living of [false, true]) {
      const session = island({ ...STEADY, living });
      for (const biome of Object.values(BIOME)) {
        if (biome === BIOME.ocean || biome === BIOME.seaIce) continue;
        drag(session, biomeBrush(biome), [[0, 0]]);
        const climate = climateOf(session);
        expect(climate.biome[cellAt(0, 0)]).toBe(biome);
        expect(climate.drawn[cellAt(0, 0)]).toBe(1);
      }
    }
  });

  test('works on open sea in one go', () => {
    const session = new Session(grid, OCEAN_SEED, STEADY);
    drag(session, biomeBrush(BIOME.desert), [[0, 0], [0, 12]]);
    expect(climateOf(session).biome[cellAt(0, 6)]).toBe(BIOME.desert);
  });

  test('stays put when mountains rise, the planet warms, or the wind turns', () => {
    const session = island({ ...STEADY, living: true });
    drag(session, biomeBrush(BIOME.rainforest), [[-5, -5], [5, -5]]);
    const painted = [...climateOf(session).drawn.keys()].filter((i) => session.drawing.paint[i] === BIOME.rainforest);
    expect(painted.length).toBeGreaterThan(20);
    drag(session, { tool: 'raise', radius: 21, strength: 10 }, [[-8, 5], [8, 5]], 10);
    session.draft({ warmthC: -10, spin: -1 });
    session.commitDraft();
    const { biome } = climateOf(session);
    for (const i of painted) expect(biome[i]).toBe(BIOME.rainforest);
  });

  test('the land tool hands painted ground back to the climate', () => {
    const session = island();
    const before = climateOf(session).biome[cellAt(0, 0)];
    drag(session, biomeBrush(BIOME.ice), [[0, 0]]);
    drag(session, LAND, [[0, 0]]);
    expect(session.drawing.paint[cellAt(0, 0)]).toBe(UNPAINTED);
    expect(climateOf(session).biome[cellAt(0, 0)]).toBe(before);
  });

  test('undo takes paint away and redo brings it back', () => {
    const session = island();
    const plain = climateOf(session).biome;
    drag(session, biomeBrush(BIOME.tundra), [[0, -5], [0, 5]]);
    const painted = climateOf(session).biome;
    expect(painted).not.toEqual(plain);
    session.undo();
    expect(climateOf(session).biome).toEqual(plain);
    session.redo();
    expect(climateOf(session).biome).toEqual(painted);
  });
});

describe('drawing water', () => {
  test('cuts sea into land, and deeper the longer it goes on', () => {
    const depths = [0, 20].map((ticks) => {
      const session = island();
      drag(session, { tool: 'water', radius: 15, strength: 5 }, [[0, -20], [0, 0]], ticks);
      expect(climateOf(session).biome[cellAt(0, 0)]).toBe(BIOME.ocean);
      return -session.elevationM[cellAt(0, 0)]!;
    });
    expect(depths[0]).toBeGreaterThan(0);
    expect(depths[1]).toBeGreaterThan(depths[0]! + 500);
  });

  test('is sea even in the middle of a continent, where a hollow would stay dry', () => {
    const session = island();
    drag(session, { tool: 'water', radius: 12, strength: 1 }, [[0, 0]]);
    expect(climateOf(session).biome[cellAt(0, 0)]).toBe(BIOME.ocean);
  });

  test('lakes lie flat on land and are refused at sea, as are rivers', () => {
    const session = island();
    expect(drag(session, biomeBrush(BIOME.lake), [[-2, 0], [2, 0]])).toBe(true);
    const { biome, hydrology } = climateOf(session);
    const lake = [...biome.keys()].filter((i) => biome[i] === BIOME.lake && session.drawing.paint[i] === BIOME.lake);
    expect(lake.length).toBeGreaterThan(5);
    expect(new Set(lake.map((i) => hydrology.surfaceM[i])).size).toBe(1);
    for (const i of lake) expect([LAKE.open, LAKE.closed]).toContain(hydrology.lake[i]);

    const strokes = session.world.strokes.length;
    expect(drag(session, biomeBrush(BIOME.lake), [[0, 90], [0, 100]])).toBe(false);
    expect(drag(session, { tool: 'river', radius: BRUSH.minRadius, strength: 5 }, [[0, 90], [0, 100]])).toBe(false);
    expect(session.world.strokes).toHaveLength(strokes);
  });

  test('sea ice covers the sea, even at the equator', () => {
    const session = new Session(grid, OCEAN_SEED, STEADY);
    drag(session, biomeBrush(BIOME.seaIce), [[0, 0]]);
    expect(climateOf(session).biome[cellAt(0, 0)]).toBe(BIOME.seaIce);
  });
});

test('no river or lake appears on land unless somebody draws it', () => {
  for (const session of [island(), ...[7, 21, 53].map((seed) => new Session(grid, seed, STEADY))]) {
    drag(session, { tool: 'raise', radius: 21, strength: 6 }, [[-8, 5], [8, 5]], 5);
    const { hydrology, biome } = climateOf(session);
    expect(hydrology.river).not.toContain(1);
    expect(new Set(hydrology.lake)).toEqual(new Set([LAKE.none]));
    expect(biome).not.toContain(BIOME.lake);
  }
  // Rain makes them as soon as the climate is alive.
  expect(climateOf(island({ ...STEADY, living: true })).hydrology.river).toContain(1);
});

describe('drawing rivers', () => {
  const river: Brush = { tool: 'river', radius: BRUSH.minRadius, strength: 5 };
  type Stops = readonly (readonly [lat: number, lon: number])[];
  /** What shows of the drawn rivers. */
  const reachesOf = (session: Session, { ocean } = climateOf(session)): Reach[] =>
    findReaches(grid, session.drawing, (cell) => ocean[cell] === 1 || session.drawing.paint[cell] === BIOME.lake);
  const placesOf = ({ places }: Reach): Place[] =>
    Array.from({ length: places.length / 3 }, (_, n) => [places[3 * n]!, places[3 * n + 1]!, places[3 * n + 2]!]);
  const kmBetween = (a: Place, b: Place): number => PLANET_RADIUS_KM * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const kmToRiver = (session: Session, place: Place): number =>
    Math.min(...reachesOf(session).flatMap(placesOf).map((on) => kmBetween(on, place)));
  const circle: Stops = Array.from({ length: 25 }, (_, n) => [5 * Math.sin((n * Math.PI) / 12), 5 * Math.cos((n * Math.PI) / 12)]);

  test.each<[string, Stops]>([
    ['from the hills to the sea', [[0, 0], [4, 4], [0, 8], [-4, 12], [-4, 25]]],
    ['from the sea inland', [[-4, 25], [-4, 12], [0, 8], [4, 4], [0, 0]]],
    ['and stopped on land', [[-5, -6], [2, -3], [-3, 0], [3, 5]]],
    ['in a circle', circle],
    ['across itself', [[-5, 0], [5, 5], [5, -5], [-5, 3]]],
  ])('drawn %s, it is the line that was drawn, in either climate', (_, stops) => {
    for (const living of [false, true]) {
      const session = island({ ...STEADY, living });
      // Hills in the way, which the river must cut through.
      drag(session, { tool: 'raise', radius: 21, strength: 6 }, [[-8, 5], [8, 5]], 5);
      expect(drag(session, river, stops)).toBe(true);
      const climate = climateOf(session);
      // Corners are rounded, so a place there may lie a little off the line.
      for (const [lat, lon] of stops) if (!climate.ocean[cellAt(lat, lon)]) expect(kmToRiver(session, at(lat, lon))).toBeLessThan(60);
      for (const reach of reachesOf(session)) {
        for (const cell of reach.cells) {
          expect(climate.hydrology.river[cell]).toBe(1);
          expect(climate.hydrology.lake[cell]).toBe(LAKE.none);
        }
      }
    }
  });

  test('there is nothing but the line, and it ends where the drag ends', () => {
    const session = island();
    drag(session, river, [[-5, -6], [2, -3], [-3, 0], [3, 5]]);
    const { hydrology } = climateOf(session), reaches = reachesOf(session);
    expect(reaches).toHaveLength(1);
    const cells = new Set(reaches[0]!.cells);
    hydrology.river.forEach((isRiver, i) => expect(isRiver === 1).toBe(cells.has(i)));
    const places = placesOf(reaches[0]!);
    expect(kmBetween(places[0]!, at(-5, -6))).toBeLessThan(10);
    expect(kmBetween(places.at(-1)!, at(3, 5))).toBeLessThan(30);
    expect(reaches[0]!.into).toBe(-1);
  });

  test('it flows the way it was drawn, or down to the sea it started from', () => {
    for (const stops of [[[0, 0], [0, 25]], [[0, 25], [0, 0]]] as const) {
      const session = island();
      drag(session, river, stops);
      const climate = climateOf(session), [reach] = reachesOf(session, climate);
      expect(kmBetween(placesOf(reach!)[0]!, at(0, 0))).toBeLessThan(30);
      expect(climate.ocean[reach!.into]).toBe(1);
    }
  });

  test('its bed never climbs, even through mountains', () => {
    const session = island();
    drag(session, { tool: 'raise', radius: 21, strength: 6 }, [[-8, 5], [8, 5]], 5);
    drag(session, river, [[0, -6], [2, 0], [-2, 8], [0, 25]]);
    const { heightM } = climateOf(session);
    const bed = reachesOf(session)[0]!.cells.map((cell) => heightM[cell]!);
    for (let n = 1; n < bed.length; n++) expect(bed[n]).toBeLessThanOrEqual(bed[n - 1]!);
  });

  test('it opens a valley through high mountains, and leaves hills beside it alone', () => {
    const session = island();
    for (let n = 0; n < 2; n++) drag(session, { tool: 'raise', radius: 21, strength: 10 }, [[-8, 0], [8, 0]]);
    const uncut = session.elevationM.slice();
    drag(session, river, [[0, -7], [0, 25]]);
    const cells = new Set(reachesOf(session)[0]!.cells), steepest = RIVER.valleyRise * grid.spacingKm;
    expect(Math.max(...[...cells].map((cell) => uncut[cell]!))).toBeGreaterThan(5000);
    let lowered = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      if (cells.has(i)) {
        for (let k = RING * i; k < RING * i + ringSize(grid.neighbors, i); k++) {
          expect(session.elevationM[grid.neighbors[k]!]! - session.elevationM[i]!).toBeLessThanOrEqual(steepest + 1);
        }
      } else if (session.elevationM[i] !== uncut[i]) {
        lowered++;
        expect(uncut[i]).toBeGreaterThan(steepest);
      }
    }
    expect(lowered).toBeGreaterThan(3);
    session.undo();
    expect(session.elevationM).toEqual(uncut);
  });

  test('water drains one way however wildly rivers are drawn', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const session = island(seed % 2 ? STEADY : { ...STEADY, living: true });
      const wild = (n: number): number => 9 * Math.sin(seed * 12.9 + n * (1.7 + seed / 5));
      for (const from of [0, 100]) drag(session, river, Array.from({ length: 9 }, (_, n) => [wild(from + n), wild(from + n + 40)] as const));
      const { downstream, river: rivers } = climateOf(session).hydrology;
      for (let i = 0; i < grid.cellCount; i++) {
        if (!rivers[i]) continue;
        let steps = 0;
        for (let cell = i; cell >= 0 && steps <= 500; cell = downstream[cell]!) steps++;
        expect(steps).toBeLessThan(500);
      }
    }
  });

  test('a bigger size carries more water', () => {
    const flows = [1, 4, 10].map((strength) => {
      const session = island();
      drag(session, { ...river, strength }, [[0, 0], [0, 25]]);
      return climateOf(session).hydrology.dischargeM3S[cellAt(0, 5)]!;
    });
    expect(flows[1]).toBeGreaterThan(5 * flows[0]!);
    expect(flows[2]).toBeGreaterThan(5 * flows[1]!);
  });

  test('runs into a lake that was drawn in its way', () => {
    const session = island();
    drag(session, biomeBrush(BIOME.lake, 12), [[0, 5]]);
    drag(session, river, [[0, -5], [0, 5]]);
    const [reach] = reachesOf(session), { hydrology } = climateOf(session);
    expect(session.drawing.paint[reach!.into]).toBe(BIOME.lake);
    session.drawing.paint.forEach((paint, i) => {
      if (paint !== BIOME.lake) return;
      expect(hydrology.dischargeM3S[i]).toBe(drawnFlow(river.strength));
      expect(hydrology.river[i]).toBe(0);
    });
  });

  test('stays under a biome drawn over it, but fresh land and water wipe it out for good', () => {
    for (const eraser of [LAND, { tool: 'water', radius: 12, strength: 5 } as const]) {
      const session = island(), small = { ...eraser, radius: 12 };
      drag(session, river, [[0, -6], [0, 25]]);
      drag(session, biomeBrush(BIOME.desert), [[0, 0]]);
      expect(kmToRiver(session, at(0, 0))).toBeLessThan(30);
      drag(session, small, [[0, 0]]);
      expect(kmToRiver(session, at(0, 0))).toBeGreaterThan(100);
      // The rest is still there, on both sides.
      expect(reachesOf(session)).toHaveLength(2);
      // Another river there does not bring it back.
      drag(session, LAND, [[0, 0]]);
      drag(session, river, [[-6, 0], [6, 0]]);
      expect(kmToRiver(session, at(0, 2))).toBeGreaterThan(100);
      expect(kmToRiver(session, at(0, 0))).toBeLessThan(30);
    }
  });

  test('needs a drag, and land', () => {
    const session = island(), strokes = session.world.strokes.length;
    expect(drag(session, river, [[0, 0]])).toBe(false);
    expect(drag(session, river, [[0, 90], [0, 100]])).toBe(false);
    expect(session.world.strokes).toHaveLength(strokes);
    expect(session.drawing.rivers).toHaveLength(0);
  });
});

test('replaying every tool gives the same planet as drawing it live, bit for bit', () => {
  const session = new Session(grid, OCEAN_SEED, { ...STEADY, seaLevelM: 150 });
  const brushes: Brush[] = [
    LAND, biomeBrush(BIOME.desert), { tool: 'raise', radius: 21, strength: 7 }, { tool: 'water', radius: 12, strength: 4 },
    biomeBrush(BIOME.lake, 5), { tool: 'river', radius: 5, strength: 8 }, { tool: 'smooth', radius: 30, strength: 5 }, biomeBrush(BIOME.seaIce),
  ];
  brushes.forEach((brush, n) => {
    drag(session, brush, [[n - 4, -8], [4 - n, 0], [n - 2, 8]], n);
    // The shore a stroke was drawn from must not move with the slider.
    session.draft({ seaLevelM: 150 - 50 * n });
    session.commitDraft();
  });
  const replayed = buildLand(grid, session.world);
  expect(replayed.elevationM).toEqual(session.elevationM);
  expect(replayed.drawing).toEqual(session.drawing);
});

describe('what an edit changes elsewhere', () => {
  const FAR_KM = 3000;
  const ridge = (session: Session): Place => {
    drag(session, { tool: 'raise', radius: 21, strength: 8 }, [[-10, 0], [10, 0]], 9);
    return at(0, 0);
  };
  const changedFarAway = (before: Climate, after: Climate, place: Place): number => {
    let changed = 0, land = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      if (distanceKm(i, place) < FAR_KM || before.ocean[i]) continue;
      land++;
      changed += Number(before.biome[i] !== after.biome[i]);
    }
    expect(land).toBeGreaterThan(1000);
    return changed / land;
  };

  test('with a steady climate, nothing at all', () => {
    for (const seed of [7, 21, 53]) {
      const session = new Session(grid, seed, STEADY), before = climateOf(session);
      const place = ridge(session), after = climateOf(session);
      expect(after.biome).not.toEqual(before.biome);
      expect(changedFarAway(before, after, place)).toBe(0);
      expect(after.moisture.rainfallMm).toEqual(before.moisture.rainfallMm);
    }
  });

  test('with a living climate, little, and the preview during the drag agrees', () => {
    const coarse = getGrid(4);
    for (const seed of [7, 21, 53]) {
      const session = new Session(grid, seed, DEFAULT_SETTINGS), before = climateOf(session);
      const first = finish(previewSteps(grid, coarse, session.elevationM, session.settings, session.drawing));
      const last: RainRecord = { rough: first.roughRainMm, full: before.moisture.rainfallMm };
      // Unchanged ground must look unchanged, or every colour jumps when a drag starts.
      const idle = finish(previewSteps(grid, coarse, session.elevationM, session.settings, session.drawing, last));
      expect(idle.climate.biome).toEqual(before.biome);
      const place = ridge(session);
      const during = finish(previewSteps(grid, coarse, session.elevationM, session.settings, session.drawing, last)).climate;
      expect(changedFarAway(before, during, place)).toBeLessThan(0.025);
      expect(changedFarAway(climateOf(session), during, place)).toBeLessThan(0.025);
    }
  });
});

test('places in a drawn or steady world are explained without blaming wind or mountains', () => {
  const session = new Session(grid, 53, STEADY);
  drag(session, biomeBrush(BIOME.desert), [[0, 0], [0, 10]]);
  drag(session, biomeBrush(BIOME.lake), [[20, 0], [20, 10]]);
  drag(session, { tool: 'water', radius: 21, strength: 5 }, [[-20, 0], [-20, 10]]);
  const climate = climateOf(session), seen = new Set<string>();
  for (let i = 0; i < grid.cellCount; i++) {
    const { cause, why } = describePlace(grid, climate, i);
    seen.add(cause);
    expect(why).toMatch(/^[A-Z][^.]*(\.\d[^.]*)*\.$/);
    expect(why).not.toMatch(/NaN|undefined|Infinity|--|wind|mountains/);
    expect(why.length).toBeLessThan(170);
    expect(cause === 'drawn').toBe(climate.drawn[i] === 1);
  }
  for (const cause of ['drawn', 'dryBelt', 'wetBelt', 'rainyLatitude', 'coolGround', 'sea']) expect(seen).toContain(cause);
  expect(describePlace(grid, climate, cellAt(0, 5)).why).toMatch(/^Desert because you drew it here; left to itself, this would be [a-z ]+\.$/);
});
