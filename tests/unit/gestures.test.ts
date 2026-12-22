import { beforeEach, describe, expect, test } from 'vitest';
import { Gestures, type PointerInput } from '../../src/ui/gestures.ts';

/** The planet covers x from 100 to 300. Everything the visitor causes is logged. */
let log: string[];
let gestures: Gestures;
let clock: number;
/** Whether a move is far enough for the brush to do something. */
let moves: boolean;

beforeEach(() => {
  log = [];
  clock = 0;
  moves = true;
  const note = (name: string) => () => { log.push(name); };
  gestures = new Gestures({
    isOnPlanet: (x) => x >= 100 && x <= 300,
    strokeStart: note('start'), strokeMove: () => { log.push('move'); return moves; }, strokeLinger: note('linger'),
    strokeEnd: note('end'), strokeCancel: note('cancel'),
    turn: note('turn'), turnRelease: note('release'), zoom: note('zoom'), tap: note('tap'),
  });
});

const input = (x: number, y: number, extra: Partial<PointerInput> = {}): PointerInput => ({
  pointerId: 1, pointerType: 'mouse', button: 0, shiftKey: false, clientX: x, clientY: y, timeStamp: clock, ...extra,
});
const finger = (id: number, x: number, y: number): PointerInput => input(x, y, { pointerId: id, pointerType: 'touch' });
const wait = (ms: number): void => {
  for (const end = clock + ms; clock < end;) {
    clock += 10;
    gestures.tick(clock);
  }
};
const did = (name: string): boolean => log.includes(name);

describe('mouse', () => {
  test('dragging the planet sculpts', () => {
    gestures.down(input(200, 200));
    gestures.move(input(220, 200));
    gestures.up(input(220, 200));
    expect(log).toEqual(['start', 'move', 'end']);
  });

  test.each([
    ['the background', { }, 20],
    ['with the right button', { button: 2 }, 200],
    ['with shift held', { shiftKey: true }, 200],
  ])('dragging %s turns', (_, extra, x) => {
    gestures.down(input(x, 200, extra));
    gestures.move(input(x + 30, 200, extra));
    gestures.up(input(x + 30, 200, extra));
    expect(log).toEqual(['turn', 'release']);
  });

  test('a turn that rested before release does not coast', () => {
    gestures.down(input(20, 200));
    gestures.move(input(60, 200));
    wait(100);
    gestures.up(input(60, 200));
    expect(did('release')).toBe(false);
  });

  test('rubbing one spot counts as staying there', () => {
    const lingers = (): number => log.filter((name) => name === 'linger').length;
    gestures.down(input(200, 200));
    gestures.move(input(220, 200));
    moves = false;
    for (let n = 0; n < 30; n++) {
      gestures.move(input(220 + (n % 2), 200));
      wait(20);
    }
    expect(lingers()).toBeGreaterThanOrEqual(3);
    log = [];
    moves = true;
    for (let n = 0; n < 30; n++) {
      gestures.move(input(220 + n, 200));
      wait(20);
    }
    expect(lingers()).toBe(0);
  });

  test('a click is a tap, not a stroke', () => {
    gestures.down(input(200, 200));
    gestures.move(input(201, 201));
    wait(100);
    gestures.up(input(201, 201));
    expect(log).toEqual(['tap']);
  });

  test('a click during a frozen moment is still a click', () => {
    gestures.down(input(200, 200));
    // No frame is drawn for half a second, and the first one after it comes before the release.
    clock += 500;
    gestures.tick(clock);
    gestures.up(input(200, 200));
    expect(log).toEqual(['tap']);
  });

  test('pressing and holding sculpts in place', () => {
    gestures.down(input(200, 200));
    wait(1000);
    gestures.up(input(200, 200));
    expect(log[0]).toBe('start');
    expect(log.filter((entry) => entry === 'linger').length).toBeGreaterThanOrEqual(3);
    expect(log.at(-1)).toBe('end');
  });
});

describe('touch', () => {
  test('one finger sculpts', () => {
    gestures.down(finger(1, 200, 200));
    wait(80);
    gestures.move(finger(1, 230, 200));
    gestures.up(finger(1, 230, 200));
    expect(log).toEqual(['start', 'move', 'end']);
  });

  test('two fingers landing close together never touch the ground', () => {
    gestures.down(finger(1, 180, 200));
    clock += 20;
    gestures.move(finger(1, 195, 200));
    clock += 20;
    gestures.down(finger(2, 240, 200));
    gestures.move(finger(1, 210, 220));
    gestures.move(finger(2, 260, 220));
    gestures.up(finger(1, 210, 220));
    gestures.up(finger(2, 260, 220));
    expect(did('start')).toBe(false);
    expect(did('turn') && did('zoom')).toBe(true);
  });

  test('no gap up to 400 ms between two fingers leaves an edit', () => {
    for (const slides of [false, true]) {
      for (let gap = 0; gap <= 400; gap += 10) {
        log = [];
        gestures.down(finger(1, 180, 200));
        if (slides) gestures.move(finger(1, 195, 200));
        wait(gap);
        gestures.down(finger(2, 260, 200));
        gestures.move(finger(2, 280, 200));
        gestures.up(finger(1, 195, 200));
        gestures.up(finger(2, 280, 200));
        const strokes = log.filter((entry) => ['start', 'end', 'cancel'].includes(entry));
        expect(strokes.length === 0 || strokes.join() === 'start,cancel', `${gap} ms, ${slides ? 'sliding' : 'still'}`).toBe(true);
        wait(50);
      }
    }
  });

  test('a late second finger takes the stroke back', () => {
    gestures.down(finger(1, 180, 200));
    wait(100);
    gestures.move(finger(1, 200, 200));
    wait(150);
    gestures.down(finger(2, 260, 200));
    expect(log.at(-1)).toBe('cancel');
  });

  test('a second finger during real work keeps the work', () => {
    gestures.down(finger(1, 180, 200));
    wait(100);
    gestures.move(finger(1, 200, 200));
    wait(700);
    gestures.down(finger(2, 260, 200));
    expect(log.at(-1)).toBe('end');
    expect(did('cancel')).toBe(false);
  });

  test('the finger left over after a pinch does nothing', () => {
    gestures.down(finger(1, 180, 200));
    gestures.down(finger(2, 240, 200));
    gestures.up(finger(2, 240, 200));
    log.length = 0;
    wait(600);
    gestures.move(finger(1, 250, 260));
    gestures.up(finger(1, 250, 260));
    expect(log).toEqual([]);
    gestures.down(finger(3, 200, 200));
    wait(80);
    gestures.move(finger(3, 230, 200));
    expect(did('start')).toBe(true);
  });

  test('a touch the system takes over is undone', () => {
    gestures.down(finger(1, 180, 200));
    wait(100);
    gestures.move(finger(1, 200, 200));
    gestures.cancel(finger(1, 200, 200));
    expect(log.at(-1)).toBe('cancel');
  });
});
