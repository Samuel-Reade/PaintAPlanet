import { describe, expect, test } from 'vitest';
import { DetailGovernor, DETAILS } from '../../src/render/detail.ts';

/** Plays a device whose frame time depends on the detail level. */
function play(gapAt: (level: number, seconds: number) => number, seconds: number): { level: number; changes: number[] } {
  const changes: number[] = [];
  const governor = new DetailGovernor(DETAILS.length, (level) => changes.push(level));
  let now = 0;
  while (now < seconds * 1000) {
    governor.frame(now);
    now += gapAt(governor.level, now / 1000);
  }
  return { level: governor.level, changes };
}

describe('automatic detail', () => {
  test('a quick device keeps everything', () => {
    expect(play(() => 16.7, 120).changes).toEqual([]);
    expect(play(() => 8.3, 120).changes).toEqual([]);
  });

  test('a slow device steps down within a few seconds, and only as far as it needs', () => {
    const middling = play((level) => [40, 20, 17][level]!, 10);
    expect(middling.changes).toEqual([1]);
    const slow = play((level) => [90, 50, 28][level]!, 10);
    expect(slow.changes).toEqual([1, 2]);
  });

  test('a device held to 30 frames a second gets its detail back', () => {
    const { level, changes } = play(() => 33.3, 60);
    expect(level).toBe(0);
    // Tried once, saw no gain, and is in no hurry to try again.
    expect(changes.length).toBeLessThanOrEqual(6);
    expect(changes.slice(0, 2)).toEqual([1, 0]);
  });

  test('one stutter changes nothing', () => {
    expect(play((_, seconds) => (seconds > 5 && seconds < 5.6 ? 200 : 16.7), 30).changes).toEqual([]);
  });

  test('detail returns once a busy spell is over', () => {
    const { level, changes } = play((of, seconds) => (seconds < 20 ? [45, 30, 17][of]! : 16.7), 120);
    expect(changes.slice(0, 2)).toEqual([1, 2]);
    expect(level).toBe(0);
  });

  test('a device that only copes with less detail is asked less and less often', () => {
    const { changes } = play((level) => (level === 0 ? 40 : 16.7), 600);
    // Each failed try at full detail doubles the wait for the next.
    expect(changes.filter((level) => level === 0).length).toBeLessThanOrEqual(6);
    expect(changes.at(-1)).toBe(1);
  });

  test('time spent hidden does not count as a slow frame', () => {
    const changes: number[] = [];
    const governor = new DetailGovernor(DETAILS.length, (level) => changes.push(level));
    for (let n = 0; n < 5; n++) {
      governor.frame(n * 60_000);
      governor.forget();
    }
    expect(changes).toEqual([]);
  });
});
