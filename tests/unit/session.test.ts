import { describe, expect, test } from 'vitest';
import { HISTORY_LIMIT, Session } from '../../src/app/session.ts';
import { applyStroke, StrokeApplier } from '../../src/sim/brush.ts';
import { BRUSH } from '../../src/sim/constants.ts';
import { decodeDirection, encodeDirection } from '../../src/sim/direction.ts';
import { getGrid, nearestCell } from '../../src/sim/grid.ts';
import { createRandom } from '../../src/sim/noise.ts';
import { buildElevation, seededElevation, seededRuggedness } from '../../src/sim/terrain.ts';
import { DEFAULT_SETTINGS, type Brush, type Stroke, type Tool } from '../../src/sim/world.ts';

const grid = getGrid(5);
const RAISE: Brush = { tool: 'raise', radius: 21, strength: 5 };

/** A point on a slow walk around the planet. */
function along(step: number): [number, number, number] {
  const lon = step * 0.03, lat = 0.4 * Math.sin(step * 0.05);
  return [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
}

function draw(session: Session, brush: Brush, from: number, count: number): void {
  session.beginStroke(brush);
  for (let step = from; step < from + count; step++) session.moveBrush(...along(step));
  session.endStroke();
}

describe('encoded directions', () => {
  test('come back within 8 km, and encode to themselves', () => {
    const random = createRandom(1);
    for (let n = 0; n < 2000; n++) {
      const y = 2 * random() - 1, lon = 2 * Math.PI * random(), ring = Math.sqrt(1 - y * y);
      const p = [ring * Math.sin(lon), y, ring * Math.cos(lon)] as const;
      const code = encodeDirection(...p);
      const q = decodeDirection(...code);
      expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * 6371).toBeLessThan(8);
      expect(encodeDirection(...q)).toEqual(code);
    }
  });
});

describe('brush', () => {
  const level = (height: number): Float32Array => new Float32Array(grid.cellCount).fill(height);
  const even = level(1);
  const line = (brush: Brush): Stroke => ({
    ...brush, points: Array.from({ length: 20 }, (_, n) => encodeDirection(...along(n))).flat(),
  });
  const under = nearestCell(grid, ...along(10));

  test('replaying a stroke matches drawing it live, bit for bit', () => {
    const rough = seededRuggedness(grid, 4);
    for (const tool of ['raise', 'lower', 'smooth'] as const satisfies readonly Tool[]) {
      const session = new Session(grid, 4, DEFAULT_SETTINGS);
      draw(session, { ...RAISE, tool }, 0, 40);
      const replayed = seededElevation(grid, 4);
      for (const stroke of session.world.strokes) applyStroke(grid, replayed, rough, stroke);
      expect(replayed).toEqual(session.elevationM);
      expect(buildElevation(grid, session.world)).toEqual(session.elevationM);
    }
  });

  test('one pass raises a mountain range, even from the sea floor', () => {
    const plain = level(300);
    applyStroke(grid, plain, even, line(RAISE));
    expect(plain[under]).toBeGreaterThan(2500);
    const sea = level(-4500);
    applyStroke(grid, sea, even, line(RAISE));
    expect(sea[under]).toBeGreaterThan(0);
  });

  test('more strength does more, and ground stays within its limits', () => {
    const heights = [1, 5, 10].map((strength) => {
      const ground = level(300);
      applyStroke(grid, ground, even, line({ ...RAISE, strength }));
      return ground[under]!;
    });
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
    for (const tool of ['raise', 'lower'] as const) {
      const ground = level(300);
      for (let n = 0; n < 60; n++) applyStroke(grid, ground, seededRuggedness(grid, 1), line({ tool, radius: 60, strength: 10 }));
      for (const h of ground) {
        expect(h).toBeLessThan(BRUSH.ceilingM * 1.15);
        expect(h).toBeGreaterThan(BRUSH.floorM * 1.15);
      }
    }
  });

  test('smoothing lowers peaks without moving the ground elsewhere', () => {
    const bumpy = seededElevation(grid, 8);
    const before = bumpy.slice();
    const roughness = (field: Float32Array): number => {
      let sum = 0;
      for (let k = 0; k < 5; k++) sum += Math.abs(field[grid.neighbors[6 * under + k]!]! - field[under]!);
      return sum;
    };
    for (let n = 0; n < 5; n++) applyStroke(grid, bumpy, even, line({ tool: 'smooth', radius: 30, strength: 10 }));
    expect(roughness(bumpy)).toBeLessThan(roughness(before));
    const farSide = nearestCell(grid, ...along(110));
    expect(bumpy[farSide]).toBe(before[farSide]);
  });

  test('lingering in one place keeps adding', () => {
    const ground = level(300);
    const applier = new StrokeApplier(grid, ground, even, RAISE);
    const [u, v] = encodeDirection(...along(10));
    const heights = Array.from({ length: 4 }, () => {
      applier.addPoint(u, v);
      return ground[under]!;
    });
    for (let n = 1; n < heights.length; n++) expect(heights[n]).toBeGreaterThan(heights[n - 1]!);
  });
});

describe('session', () => {
  test('undoes and redoes 40 mixed edits exactly', () => {
    const session = new Session(grid, 2, DEFAULT_SETTINGS);
    const moments = [{ world: session.world, elevation: session.elevationM.slice() }];
    for (let n = 0; n < 40; n++) {
      if (n % 7 === 3) {
        session.draft({ warmthC: n / 4 });
        session.draft({ warmthC: n / 5 });
        session.commitDraft();
      } else if (n % 13 === 5) session.newWorld(100 + n);
      else draw(session, { ...RAISE, tool: (['raise', 'lower', 'smooth'] as const)[n % 3]! }, n * 3, 12);
      moments.push({ world: session.world, elevation: session.elevationM.slice() });
    }
    for (let n = 39; n >= 0; n--) {
      expect(session.undo()).toBe(true);
      expect(session.world).toEqual(moments[n]!.world);
      expect(session.elevationM).toEqual(moments[n]!.elevation);
    }
    expect(session.undo()).toBe(false);
    for (let n = 1; n <= 40; n++) {
      expect(session.redo()).toBe(true);
      expect(session.elevationM).toEqual(moments[n]!.elevation);
    }
    expect(session.redo()).toBe(false);
  });

  test('keeps at least 30 steps and forgets the oldest beyond its limit', () => {
    expect(HISTORY_LIMIT).toBeGreaterThanOrEqual(30);
    const session = new Session(getGrid(3), 1, DEFAULT_SETTINGS);
    for (let n = 1; n <= HISTORY_LIMIT + 5; n++) {
      session.draft({ seaLevelM: n });
      session.commitDraft();
    }
    let steps = 0;
    while (session.undo()) steps++;
    expect(steps).toBe(HISTORY_LIMIT);
    expect(session.settings.seaLevelM).toBe(5);
  });

  test('a cancelled stroke leaves no trace', () => {
    const session = new Session(grid, 2, DEFAULT_SETTINGS);
    const before = session.elevationM.slice();
    session.beginStroke(RAISE);
    for (let n = 0; n < 10; n++) session.moveBrush(...along(n));
    expect(session.elevationM).not.toEqual(before);
    session.cancelStroke();
    expect(session.elevationM).toEqual(before);
    expect(session.canUndo).toBe(false);
  });

  test('leaving the planet mid-stroke does not draw a line across the gap', () => {
    const session = new Session(grid, 2, DEFAULT_SETTINGS);
    const gap = nearestCell(grid, ...along(30));
    const before = session.elevationM[gap];
    session.beginStroke(RAISE);
    for (let n = 0; n < 6; n++) session.moveBrush(...along(n));
    session.liftBrush();
    for (let n = 60; n < 66; n++) session.moveBrush(...along(n));
    session.endStroke();
    expect(session.elevationM[gap]).toBe(before);
    expect(session.world.strokes).toHaveLength(2);
    session.undo();
    expect(session.world.strokes).toHaveLength(0);
  });

  test('settings that end where they started are not an edit', () => {
    const session = new Session(getGrid(3), 1, DEFAULT_SETTINGS);
    session.draft({ warmthC: 5 });
    session.draft({ warmthC: 0 });
    session.commitDraft();
    expect(session.canUndo).toBe(false);
  });
});
