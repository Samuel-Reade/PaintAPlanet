import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getGrid } from '../../src/sim/grid.ts';
import { simulateClimate, type Climate } from '../../src/sim/simulate.ts';
import { seededElevation } from '../../src/sim/terrain.ts';
import { DEFAULT_SETTINGS } from '../../src/sim/world.ts';
import { createClimateService } from '../../src/worker/climateService.ts';
import type { ClimateReply, ClimateRequest, Quality } from '../../src/worker/protocol.ts';
import { ClimateScheduler, type WorkerLike } from '../../src/worker/scheduler.ts';

const GRID_LEVEL = 4;
const grid = getGrid(GRID_LEVEL);

/** A worker that only records requests; the test decides when it answers. */
class FakeWorker implements WorkerLike {
  onmessage: ((event: { data: ClimateReply }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  readonly requests: ClimateRequest[] = [];
  terminated = false;
  postMessage(request: ClimateRequest): void {
    this.requests.push(request);
  }
  terminate(): void {
    this.terminated = true;
  }
  /** Answers with a climate that names the request it was made for. */
  answer(id: number, quality: Quality): void {
    this.onmessage?.({ data: { id, quality, climate: { madeFor: id } as unknown as Climate } });
  }
}

describe('scheduler', () => {
  let workers: FakeWorker[];
  let shown: [id: number, quality: Quality][];
  let settled: boolean;
  let failures: string[];
  let scheduler: ClimateScheduler;
  const world = (height = 0) => ({
    gridLevel: GRID_LEVEL, elevationM: new Float32Array(grid.cellCount).fill(height), settings: DEFAULT_SETTINGS,
  });
  const worker = (): FakeWorker => workers.at(-1)!;

  beforeEach(() => {
    vi.useFakeTimers();
    workers = [];
    shown = [];
    failures = [];
    settled = false;
    scheduler = new ClimateScheduler({
      createWorker: () => {
        workers.push(new FakeWorker());
        return worker();
      },
      onClimate: (climate, quality) => shown.push([(climate as unknown as { madeFor: number }).madeFor, quality]),
      onSettled: (value) => { settled = value; },
      onFailure: (message) => failures.push(message),
      stuckAfterMs: 1000,
    });
  });
  afterEach(() => {
    scheduler.dispose();
    vi.useRealTimers();
  });

  test('shows a preview and then the full climate', () => {
    scheduler.update(world(), false);
    worker().answer(1, 'preview');
    expect(settled).toBe(false);
    worker().answer(1, 'full');
    expect(shown).toEqual([[1, 'preview'], [1, 'full']]);
    expect(settled).toBe(true);
  });

  test('an answer about an older world is never shown', () => {
    scheduler.update(world(), false);
    scheduler.update(world(), false);
    worker().answer(1, 'full');
    expect(shown).toEqual([]);
    expect(settled).toBe(false);
    worker().answer(2, 'full');
    worker().answer(2, 'preview');
    worker().answer(1, 'full');
    expect(shown[0]).toEqual([2, 'full']);
    expect(shown.every(([id]) => id === 2)).toBe(true);
  });

  test('a finished climate from before a drag cannot appear during it', () => {
    scheduler.update(world(), false);
    scheduler.update(world(), true);
    worker().answer(1, 'full');
    expect(shown).toEqual([]);
    worker().answer(2, 'preview');
    expect(shown).toEqual([[2, 'preview']]);
  });

  test('previews from an undone drag cannot appear after the undo', () => {
    scheduler.update(world(500), true);
    scheduler.update(world(0), false);
    worker().answer(1, 'preview');
    expect(shown).toEqual([]);
  });

  test('a drag has one preview in flight, and the next uses the latest ground', () => {
    const ground = world(0);
    scheduler.update(ground, true);
    for (let height = 1; height <= 50; height++) {
      ground.elevationM.fill(height);
      scheduler.update(ground, true);
    }
    expect(worker().requests).toHaveLength(1);
    worker().answer(1, 'preview');
    expect(worker().requests).toHaveLength(2);
    expect(worker().requests[1]!.elevationM[0]).toBe(50);
  });

  test('a stuck worker is replaced and asked again', () => {
    scheduler.update(world(7), false);
    const first = worker();
    vi.advanceTimersByTime(1001);
    expect(first.terminated).toBe(true);
    expect(workers).toHaveLength(2);
    expect(worker().requests[0]!.elevationM[0]).toBe(7);
    first.answer(1, 'full');
    expect(shown).toEqual([]);
    worker().answer(2, 'full');
    expect(settled).toBe(true);
  });

  test('gives up with a message after repeated failures, then recovers on the next edit', () => {
    scheduler.update(world(), false);
    for (let n = 0; n < 3; n++) worker().onerror?.({ message: 'broken' });
    expect(failures).toEqual(['broken']);
    scheduler.update(world(), false);
    worker().answer(worker().requests.at(-1)!.id, 'full');
    expect(settled).toBe(true);
  });
});

describe('climate service', () => {
  const elevation = seededElevation(grid, 3);
  const request = (id: number, live: boolean, warmthC = 0): ClimateRequest => ({
    id, gridLevel: GRID_LEVEL, elevationM: elevation.slice(), settings: { ...DEFAULT_SETTINGS, warmthC }, live,
  });
  const nextTask = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const idle = async (replies: ClimateReply[], id: number): Promise<void> => {
    await vi.waitFor(() => expect(replies.some((r) => r.id === id && 'quality' in r && r.quality === 'full')).toBe(true), 5000);
  };

  test('a full answer equals running the simulation directly', async () => {
    const replies: ClimateReply[] = [];
    createClimateService((reply) => replies.push(reply), nextTask)(request(1, false));
    await idle(replies, 1);
    const [preview, full] = replies as Extract<ClimateReply, { climate: Climate }>[];
    expect([preview!.quality, full!.quality]).toEqual(['preview', 'full']);
    const direct = simulateClimate(grid, elevation, DEFAULT_SETTINGS);
    expect(full!.climate.biome).toEqual(direct.biome);
    expect(full!.climate.moisture.rainfallMm).toEqual(direct.moisture.rainfallMm);
  });

  test('abandons work that a newer request makes stale', async () => {
    const replies: ClimateReply[] = [];
    let pauses = 0;
    const handle = createClimateService((reply) => replies.push(reply), async () => {
      if (++pauses === 1) for (let id = 2; id <= 30; id++) handle(request(id, false, id / 10));
      await nextTask();
    });
    // The clock jumps, so the service pauses after its first slice.
    const clock = vi.spyOn(performance, 'now').mockImplementation((() => { let t = 0; return () => (t += 20); })());
    handle(request(1, false));
    await idle(replies, 30);
    clock.mockRestore();
    expect(new Set(replies.map((r) => r.id))).toEqual(new Set([30]));
  });

  test('reports a broken request and keeps working', async () => {
    const replies: ClimateReply[] = [];
    const handle = createClimateService((reply) => replies.push(reply), nextTask);
    handle({ ...request(1, false), settings: null as never });
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toHaveProperty('error');
    handle(request(2, false));
    await idle(replies, 2);
  });
});
