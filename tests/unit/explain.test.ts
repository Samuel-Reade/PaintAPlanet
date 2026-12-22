import { describe, expect, test } from 'vitest';
import { getGrid, nearestCell } from '../../src/sim/grid.ts';
import { describePlace, directionTo, type Cause, type Place } from '../../src/sim/explain.ts';
import { eastwardFrame, raiseRidge, RIDGE, testContinent, toLocal } from '../../src/sim/scenarios.ts';
import { simulateClimate, type Climate } from '../../src/sim/simulate.ts';
import { seededElevation } from '../../src/sim/terrain.ts';
import { DEFAULT_SETTINGS } from '../../src/sim/world.ts';
import { record } from '../support/record.ts';

const grid = getGrid(5);
const placesOf = (climate: Climate): Place[] =>
  Array.from({ length: grid.cellCount }, (_, i) => describePlace(grid, climate, i));

test('compass directions follow the map', () => {
  const at = (lat: number, lon: number): number => {
    const a = (lat * Math.PI) / 180, o = (lon * Math.PI) / 180;
    return nearestCell(grid, Math.cos(a) * Math.sin(o), Math.sin(a), Math.cos(a) * Math.cos(o));
  };
  for (const [lat, lon] of [[0, 0], [30, 100], [-40, -170]] as const) {
    const here = at(lat, lon);
    expect(directionTo(grid, here, at(lat + 15, lon))).toBe('north');
    expect(directionTo(grid, here, at(lat - 15, lon))).toBe('south');
    expect(directionTo(grid, here, at(lat, lon + 12))).toBe('east');
    expect(directionTo(grid, here, at(lat, lon - 12))).toBe('west');
    expect(directionTo(grid, here, at(lat + 10, lon + 10 / Math.cos((lat * Math.PI) / 180)))).toBe('northeast');
  }
});

describe('behind a ridge across the trade wind', () => {
  // The wind blows from the east here, so the ridge lies east of the dry side.
  const frame = eastwardFrame(15);
  const elevation = testContinent(grid, 3, 15);
  raiseRidge(grid, elevation, frame, 1500);
  const climate = simulateClimate(grid, elevation, DEFAULT_SETTINGS);
  const places = placesOf(climate);
  const between = (from: number, to: number): Place[] => places.filter((_, i) => {
    const at = toLocal(frame, grid.centers[3 * i]!, grid.centers[3 * i + 1]!, grid.centers[3 * i + 2]!);
    return at && !climate.ocean[i] && Math.abs(at.left) < 900 && at.ahead > from && at.ahead < to;
  });
  const share = (group: readonly Place[], cause: Cause): number => group.filter((p) => p.cause === cause).length / group.length;

  test('the dry side blames the mountains, and points at them', () => {
    const sheltered = between(-1500, -RIDGE.radiusKm);
    expect(sheltered.length).toBeGreaterThan(20);
    expect(share(sheltered, 'rainShadow')).toBeGreaterThan(0.8);
    for (const { cause, why } of sheltered) {
      if (cause === 'rainShadow') expect(why).toMatch(/^Dry because the mountains to the (north|south)?east catch the rain first/);
    }
  });

  test('the windy side does not', () => {
    const windy = between(100, 1500);
    expect(share(windy, 'rainShadow')).toBe(0);
    expect(share(between(100, RIDGE.radiusKm), 'climbingAir')).toBeGreaterThan(0.6);
  });
});

test('taking the named mountains away brings the rain back', () => {
  // Seeds that were not used to choose the limits in explain.ts.
  let blamed = 0, wetter = 0, others = 0, othersWetter = 0;
  for (const seed of [201, 202, 203, 204, 205, 206]) {
    const elevation = seededElevation(grid, seed);
    const climate = simulateClimate(grid, elevation, DEFAULT_SETTINGS);
    const flattened = simulateClimate(grid, elevation.map((h) => Math.min(h, 700)), DEFAULT_SETTINGS);
    placesOf(climate).forEach(({ cause, rainfallMm }, i) => {
      const gained = flattened.moisture.rainfallMm[i]! > 1.3 * rainfallMm;
      if (cause === 'rainShadow') {
        blamed++;
        wetter += Number(gained);
      } else if (cause === 'sinkingAir' || cause === 'thirstyAir' || cause === 'inland') {
        others++;
        othersWetter += Number(gained);
      }
    });
  }
  const right = wetter / blamed;
  record('extra-explain', {
    test: 10.5,
    title: 'Place cards tell the truth about mountains (beyond spec)',
    target: 'at least 80% of places that blame mountains get 1.3 times the rain when all land is cut to 700 m',
    measured: `${(100 * right).toFixed(0)}% of ${blamed} places on 6 new planets; ${((100 * othersWetter) / others).toFixed(0)}% of the ${others} dry places with another reason`,
    passed: right >= 0.8,
  });
  expect(blamed).toBeGreaterThan(300);
  expect(right).toBeGreaterThanOrEqual(0.8);
});

test('every place on many worlds gets one finished sentence that fits its numbers', () => {
  const seen = new Set<Cause>();
  for (const [seed, warmthC, seaLevelM] of [[53, 0, 0], [7, -10, -600], [21, 10, 800], [88, 4, 0]] as const) {
    const settings = { ...DEFAULT_SETTINGS, warmthC, seaLevelM };
    for (const place of placesOf(simulateClimate(grid, seededElevation(grid, seed), settings))) {
      seen.add(place.cause);
      expect(place.why).toMatch(/^[A-Z][^.]*(\.\d[^.]*)*\.$/);
      expect(place.why).not.toMatch(/NaN|undefined|Infinity|--/);
      expect(place.why.length).toBeLessThan(170);
      if (place.cause === 'highCold') expect(place.heightM).toBeGreaterThan(1000);
    }
  }
  expect([...seen].sort()).toEqual([
    'climbingAir', 'closedLake', 'coldPlanet', 'coolGround', 'highCold', 'inland', 'meetingWinds', 'moistAir', 'openLake',
    'polarCold', 'rainShadow', 'sea', 'seaIce', 'seaWind', 'sinkingAir', 'thirstyAir',
  ]);
});
