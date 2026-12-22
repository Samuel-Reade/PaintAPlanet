import { describe, expect, test } from 'vitest';
import { Session } from '../../src/app/session.ts';
import { BitReader, BitWriter, fold, unfold } from '../../src/share/bits.ts';
import { brushWork, decodeWorld, encodeWorld, FORMAT_VERSION, MAX_WORK, WorldFormatError } from '../../src/share/codec.ts';
import { linkTo, MAX_FILE_BYTES, MAX_LINK_LENGTH, worldInFile, worldInFragment } from '../../src/share/link.ts';
import type { Biome } from '../../src/sim/biomes.ts';
import { BRUSH } from '../../src/sim/constants.ts';
import { decodeDirection, DIRECTION_STEPS } from '../../src/sim/direction.ts';
import { getGrid, nearestCell } from '../../src/sim/grid.ts';
import { createRandom } from '../../src/sim/noise.ts';
import { cleanName, DEFAULT_SETTINGS, draws, MAX_NAME_LENGTH, OCEAN_SEED, type Stroke, type Tool, type World } from '../../src/sim/world.ts';
import { withChecksum } from '../support/checksum.ts';

const PAGE = 'https://example.test/planet/';
const random = createRandom(12);
const whole = (from: number, to: number): number => from + Math.floor(random() * (to - from + 1));

const TOOLS: readonly Tool[] = ['raise', 'lower', 'smooth', 'land', 'water', 'river', 'biome'];

const NAMES = ['', 'Zorb', 'Planète d’Élise', '小さな惑星', '🪐 Ringworld 👩‍🚀', '界'.repeat(MAX_NAME_LENGTH)];

/** A drag of small steps, as a hand makes them, with a pause here and there. */
function drag(points: number): Stroke {
  let u = whole(500, 3500), v = whole(500, 3500);
  const path = [u, v];
  for (let n = 1; n < points; n++) {
    if (random() > 0.1) [u, v] = [u + whole(-12, 12), v + whole(-12, 12)];
    path.push(u, v);
  }
  const tool = TOOLS[whole(0, TOOLS.length - 1)]!;
  return {
    tool, radius: whole(BRUSH.minRadius, 60), strength: whole(1, 10), points: path,
    ...(tool === 'biome' && { biome: whole(1, 10) as Biome }),
    ...((draws(tool) || tool === 'river') && { seaLevelM: 50 * whole(-20, 20) }),
  };
}

function randomWorld(strokes: number): World {
  const name = NAMES[whole(0, NAMES.length - 1)];
  return {
    ...(name && { name }),
    seed: random() < 0.2 ? OCEAN_SEED : whole(0, 999_999),
    settings: { seaLevelM: 50 * whole(-20, 20), warmthC: 0.5 * whole(-20, 20), spin: random() < 0.5 ? 1 : -1, living: random() < 0.5 },
    strokes: Array.from({ length: strokes }, () => drag(whole(1, 60))),
  };
}

const decode = (bytes: Uint8Array): World => decodeWorld(bytes, MAX_WORK.file);
const fragmentOf = (link: string): string => link.slice(link.indexOf('#'));

test('numbers of every size survive packing', () => {
  const numbers = [0, 1, 2, 7, 8, 100, 4095, 999_999, 2 ** 29];
  for (let order = 0; order < 8; order++) {
    const out = new BitWriter();
    for (const n of numbers) out.writeNumber(n, order);
    const input = new BitReader(out.finish());
    expect(numbers.map(() => input.readNumber(order))).toEqual(numbers);
  }
  for (const n of [0, 1, -1, 500, -500]) expect(unfold(fold(n))).toBe(n);
});

describe('a stored world', () => {
  test('comes back exactly', () => {
    for (let n = 0; n < 200; n++) {
      const world = randomWorld(whole(0, 12));
      expect(decode(encodeWorld(world))).toEqual(world);
    }
  });

  test('rebuilds the same ground after sculpting', () => {
    const grid = getGrid(5);
    const session = new Session(grid, 53, DEFAULT_SETTINGS);
    for (const from of [0, 2, 4]) {
      session.beginStroke({ tool: 'raise', radius: 21, strength: 6 });
      for (let n = 0; n < 40; n++) {
        const lon = from + 0.03 * n;
        session.moveBrush(Math.cos(0.2) * Math.sin(lon), Math.sin(0.2), Math.cos(0.2) * Math.cos(lon));
      }
      session.linger();
      session.endStroke();
    }
    const reopened = new Session(grid, 1, DEFAULT_SETTINGS);
    reopened.open(worldInFragment(fragmentOf(linkTo(session.world, PAGE)!))!);
    expect(reopened.elevationM).toEqual(session.elevationM);
    expect(reopened.world).toEqual(session.world);
  });

  test('survives a file', async () => {
    const world = randomWorld(300);
    expect(await worldInFile(new Blob([encodeWorld(world) as BlobPart]))).toEqual(world);
  });

  test('fits a link until it is really large, and is never cut short', () => {
    // Ordinary drags, 30 points each.
    const world = { ...randomWorld(0), strokes: Array.from({ length: 100 }, () => drag(30)) };
    const link = linkTo(world, PAGE)!;
    expect(link.length).toBeLessThanOrEqual(MAX_LINK_LENGTH);
    expect(worldInFragment(fragmentOf(link))).toEqual(world);
    let last = 100;
    while (linkTo({ ...world, strokes: Array.from({ length: last }, () => drag(30)) }, PAGE)) last += 10;
    expect(last).toBeLessThan(400);
    // Too much brush work for a link, though the text itself would be short.
    const jumps: Stroke = { tool: 'raise', radius: 60, strength: 1, points: Array.from({ length: 1000 }, (_, n) => (n % 4 < 2 ? 0 : 2047)) };
    expect(linkTo({ ...world, strokes: [jumps, jumps, jumps, jumps, jumps] }, PAGE)).toBeUndefined();
  });
});

describe('untrusted data', () => {
  const good = encodeWorld(randomWorld(6));

  test('any single flipped bit or missing piece is refused', () => {
    for (let bit = 0; bit < 8 * good.length; bit++) {
      const bad = good.slice();
      bad[bit >> 3]! ^= 1 << (bit & 7);
      expect(() => decode(bad)).toThrow(WorldFormatError);
    }
    for (let length = 0; length < good.length; length++) expect(() => decode(good.subarray(0, length))).toThrow(WorldFormatError);
  });

  test('random data with a valid checksum never escapes the limits', () => {
    let accepted = 0;
    for (let n = 0; n < 20_000; n++) {
      // Half are pure noise, half are real worlds with a few bits changed.
      const body = n % 2 === 0
        ? Uint8Array.from([whole(1, FORMAT_VERSION), ...Array.from({ length: whole(1, 60) }, () => whole(0, 255))])
        : encodeWorld(randomWorld(whole(0, 2))).slice(0, -2);
      if (n % 2 === 1) for (let k = whole(1, 3); k > 0; k--) body[whole(1, body.length - 1)]! ^= 1 << whole(0, 7);
      const bytes = withChecksum(body);
      let world: World;
      try {
        world = decode(bytes);
      } catch (error) {
        expect(error).toBeInstanceOf(WorldFormatError);
        continue;
      }
      accepted++;
      expect(world.name ?? '').toBe(cleanName(world.name ?? ''));
      expect(Math.abs(world.settings.seaLevelM)).toBeLessThanOrEqual(1000);
      expect(Math.abs(world.settings.warmthC)).toBeLessThanOrEqual(10);
      for (const { radius, strength, points } of world.strokes) {
        expect(radius >= BRUSH.minRadius && radius <= 60 && strength >= 1 && strength <= 10).toBe(true);
        expect(points.length >= 2 && points.length % 2 === 0).toBe(true);
        expect(points.every((p) => Number.isInteger(p) && p >= 0 && p <= DIRECTION_STEPS)).toBe(true);
      }
    }
    expect(accepted).toBeGreaterThan(500);
  });

  test('too much brush work is refused before any of it is done', () => {
    const points = Array.from({ length: 4000 }, (_, n) => (n % 4 < 2 ? 0 : 2047));
    const heavy: Stroke = { tool: 'smooth', radius: 60, strength: 10, points };
    expect(brushWork(heavy)).toBeGreaterThan(MAX_WORK.file);
    expect(() => decode(encodeWorld({ ...randomWorld(0), strokes: [heavy] }))).toThrow(/too much brush work/);
  });

  test('tells a world from a newer version apart from a garbled one', () => {
    const newer = Uint8Array.from([FORMAT_VERSION + 1, ...good.subarray(1, -2)]);
    expect(() => decode(withChecksum(newer))).toThrow(/newer version/);
    expect(() => decode(Uint8Array.from([FORMAT_VERSION + 1, ...good.subarray(1)]))).toThrow(/damaged/);
    expect(() => decode(withChecksum(Uint8Array.from([0, ...good.subarray(1, -2)])))).toThrow(/damaged/);
  });

  test('odd links are explained, and other fragments are left alone', async () => {
    expect(worldInFragment('')).toBeUndefined();
    expect(worldInFragment('#globe')).toBeUndefined();
    for (const bad of ['#world=', '#world=%00', '#world=<script>', '#world=abcde', `#world=${'A'.repeat(9000)}`]) {
      expect(() => worldInFragment(bad)).toThrow(WorldFormatError);
    }
    await expect(worldInFile(new Blob([new Uint8Array(MAX_FILE_BYTES + 1)]))).rejects.toThrow(/too large/);
    await expect(worldInFile(new Blob(['not a world']))).rejects.toThrow(WorldFormatError);
  });
});

test('a name is kept as one short line', () => {
  expect(cleanName('  New \n\t Terra ')).toBe('New Terra');
  expect(cleanName('\u202eabc\u0007\ud800')).toBe('abc');
  expect(cleanName(' \n ')).toBe('');
  // An emoji at the limit is left out whole, not cut in half.
  expect(cleanName(`${'a'.repeat(MAX_NAME_LENGTH - 1)}🪐`)).toBe('a'.repeat(MAX_NAME_LENGTH - 1));
});

test('a link from before planets had names still opens', () => {
  expect(worldInFragment('#world=AoADUmC4joAeJiuE-hLBxsDwsA')).toEqual({
    seed: 53, settings: { seaLevelM: 120, warmthC: 1.5, spin: -1, living: false },
    strokes: [{ tool: 'biome', biome: 8, seaLevelM: 120, radius: 12, strength: 5, points: [1000, 1200, 1010, 1190] }],
  });
});

// Links are recipes. If this fails, links that people already share have changed
// their meaning: give the format a new version and keep the old recipe for old links.
test('a link from the first release still makes the same ground', () => {
  const link =
    '#world=AYTyQmC5MVa6NWXSKy8rLy4wLjAxMjIzNDM3Njg2PDg8du37p66fuCC4fuCC2IbYgtiGnRdKQO_JVedVlV5VeVXlWZVmVbjW5Vvh74deHHZt0a9GnJlyY8mHBfnlmjmeRLRU4VNljhU4WOlTpY6WPFj5c8WvFbpW6VulLhW4UtlbhS0UgH3G';
  const world = worldInFragment(link)!;
  const grid = getGrid(4);
  const { elevationM } = new Session(grid, world.seed, world.settings, world.strokes);
  // The start, middle and end of each stroke, then six places far apart.
  const sculpted = world.strokes.flatMap(({ points }) =>
    [0, 10, 20].map((n) => nearestCell(grid, ...decodeDirection(points[2 * n]!, points[2 * n + 1]!))));
  const heights = [...sculpted, 0, 400, 800, 1200, 1600, 2000].map((cell) => Math.round(elevationM[cell]!));
  expect(world.settings).toEqual({ seaLevelM: 120, warmthC: 1.5, spin: -1, living: true });
  expect(world.strokes.map((stroke) => stroke.points.length / 2)).toEqual([21, 21, 21]);
  expect(heights).toEqual([1059, 289, -1061, -3927, -739, -2509, -2976, 289, 1603, 386, 280, -3579, -3608, -747, -3629]);
});
