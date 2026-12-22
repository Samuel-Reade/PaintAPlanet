import { Session } from './app/session.ts';
import { Globe } from './render/globe.ts';
import { BRUSH, GRID_LEVEL } from './sim/constants.ts';
import { getGrid } from './sim/grid.ts';
import { findOcean } from './sim/ocean.ts';
import { findRidgeSite } from './sim/scenarios.ts';
import type { Climate } from './sim/simulate.ts';
import { DEFAULT_SETTINGS, type Tool } from './sim/world.ts';
import { Bench } from './ui/bench.ts';
import { Gestures, listen } from './ui/gestures.ts';
import { Keyboard } from './ui/keyboard.ts';
import { ClimateScheduler, type WorkerLike } from './worker/scheduler.ts';

/** Picked by hand from 60 because its largest continent starts out green. */
const OPENING_SEED = 53;
/** Repeated in style.css, where the brush bar takes the same colours. */
const CURSOR_COLOR: Readonly<Record<Tool, number>> = { raise: 0xf6c667, lower: 0x86cbe4, smooth: 0xf4efe4 };
/** Adds to a resting keyboard brush this often, ms. */
const KEYBOARD_LINGER_MS = 200;
const TURN_HINT = window.matchMedia('(pointer: coarse)').matches
  ? 'Use two fingers to turn the planet.'
  : 'Drag the background, or right-drag, to turn the planet.';

// Phones get a quarter of the cells, which keeps them quick.
const isPhone = window.matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
const gridLevel = isPhone ? GRID_LEVEL.coarse : GRID_LEVEL.full;
const grid = getGrid(gridLevel);

const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const globe = new Globe(canvas, grid, {
  reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  light: isPhone,
});
const session = new Session(grid, OPENING_SEED, DEFAULT_SETTINGS);

let climate: Climate | undefined;
const scheduler = new ClimateScheduler({
  createWorker: () => new Worker(new URL('./worker/climate.worker.ts', import.meta.url), { type: 'module' }) as WorkerLike,
  onClimate: (latest) => {
    climate = latest;
    globe.setClimate(latest, session.isSculpting);
  },
  onSettled: (settled) => {
    document.documentElement.dataset.climate = settled ? 'settled' : 'working';
  },
  onFailure: () => bench.hint('The climate stopped responding. Reload the page to try again.'),
});

/** What changed since the last frame: nothing, a change in progress, or a finished one. */
let change: 'none' | 'live' | 'done' = 'done';

/** Ends a change: the full climate runs and the controls catch up. */
function settle(): void {
  change = 'done';
  bench.show(session.settings, session.canUndo, session.canRedo);
}

function faceMainland(glide: boolean): void {
  const { seaLevelM, spin } = session.settings;
  const ocean = findOcean(grid, session.elevationM.map((e) => e - seaLevelM));
  globe.orbit.face(...findRidgeSite(grid, ocean, spin).origin, glide);
}

const bench = new Bench({
  draft: (settings) => {
    session.draft(settings);
    bench.show(session.settings, session.canUndo, session.canRedo);
    change = 'live';
  },
  commitDraft: () => {
    session.commitDraft();
    settle();
  },
  reverseSpin: () => {
    session.draft({ spin: session.settings.spin === 1 ? -1 : 1 });
    session.commitDraft();
    settle();
  },
  newWorld: () => {
    session.newWorld(1 + Math.floor(Math.random() * 999_999));
    settle();
    faceMainland(true);
  },
  undo: () => {
    if (session.undo()) settle();
  },
  redo: () => {
    if (session.redo()) settle();
  },
  chooseLayer: (layer) => globe.setLayer(layer),
  showWind: (visible) => { globe.windVisible = visible; },
  showClouds: (visible) => { globe.cloudsVisible = visible; },
  brushChanged: () => refreshCursor(),
});

/** Where the brush outline sits: under the pointer, at the centre, or nowhere. */
let cursor: { x: number; y: number } | 'center' | null = null;

function refreshCursor(): void {
  const at = cursor === null ? null : cursor === 'center' ? globe.orbit.center : globe.pick(cursor.x, cursor.y);
  const { tool, radius } = bench.brush;
  globe.setCursor(at, radius * BRUSH.radiusStepKm, CURSOR_COLOR[tool]);
}

let hasSculpted = false;

function beginStroke(): void {
  session.beginStroke(bench.brush);
}

function finishStroke(): void {
  session.endStroke();
  settle();
  if (!hasSculpted) bench.hint(TURN_HINT);
  hasSculpted = true;
}

function moveStroke(x: number, y: number): void {
  const at = globe.pick(x, y);
  if (!at) session.liftBrush();
  else if (session.moveBrush(...at)) change = 'live';
}

function noticeTurn(): void {
  if (hasSculpted) bench.hint('');
}

const gestures = new Gestures({
  isOnPlanet: (x, y) => globe.pick(x, y) !== null,
  strokeStart: (x, y) => {
    beginStroke();
    cursor = { x, y };
    moveStroke(x, y);
  },
  strokeMove: (x, y) => {
    cursor = { x, y };
    moveStroke(x, y);
  },
  strokeLinger: () => {
    if (session.linger()) change = 'live';
  },
  strokeEnd: finishStroke,
  strokeCancel: () => {
    session.cancelStroke();
    settle();
  },
  turn: (dx, dy) => {
    cursor = null;
    globe.orbit.turn(dx, dy, globe.viewHeight);
    noticeTurn();
  },
  turnRelease: (vx, vy) => globe.orbit.release(vx, vy, globe.viewHeight),
  zoom: (factor) => globe.orbit.zoom(factor),
  // Reserved for the place card in milestone 4.
  tap: () => {},
});
listen(canvas, gestures, (factor) => globe.orbit.zoom(factor));

// A mouse shows the brush outline before pressing; a finger covers it anyway.
canvas.addEventListener('pointermove', (event) => {
  if (event.pointerType === 'mouse' && event.buttons === 0) cursor = { x: event.clientX, y: event.clientY };
});
for (const type of ['pointerleave', 'pointerup', 'pointercancel'] as const) {
  canvas.addEventListener(type, (event) => {
    if (event.pointerType !== 'mouse' || type === 'pointerleave') cursor = null;
  });
}

let lastKeyboardDab = 0;
const keyboard = new Keyboard(canvas, {
  turnBy: (longitude, latitude) => {
    cursor = 'center';
    globe.orbit.turnBy(longitude, latitude);
    noticeTurn();
  },
  zoom: (factor) => globe.orbit.zoom(factor),
  strokeStart: () => {
    cursor = 'center';
    beginStroke();
  },
  strokeContinue: (time) => {
    const moved = session.moveBrush(...globe.orbit.center);
    if (moved || (time - lastKeyboardDab > KEYBOARD_LINGER_MS && session.linger())) {
      lastKeyboardDab = time;
      change = 'live';
    }
  },
  strokeEnd: finishStroke,
});
canvas.addEventListener('focus', () => {
  if (canvas.matches(':focus-visible')) cursor = 'center';
});
canvas.addEventListener('blur', () => { cursor = null; });

let lastFrame = performance.now();
function frame(now: number): void {
  const seconds = Math.min(0.05, Math.max(0, now - lastFrame) / 1000);
  lastFrame = now;
  gestures.tick(now);
  keyboard.tick(now, seconds);
  if (change !== 'none') {
    const { settings, elevationM } = session;
    globe.setTerrain(elevationM, settings.seaLevelM);
    scheduler.update({ gridLevel, elevationM, settings }, change === 'live');
    change = 'none';
  }
  refreshCursor();
  globe.render(seconds);
  requestAnimationFrame(frame);
}

// The planet sits in the space above the brush tray.
const tray = document.querySelector<HTMLElement>('#brush')!;
const makeSpace = (): void => {
  globe.coveredPixels = Math.max(0, canvas.offsetTop + canvas.clientHeight - tray.offsetTop);
};
new ResizeObserver(makeSpace).observe(tray);
window.addEventListener('resize', makeSpace);
makeSpace();

settle();
faceMainland(false);
globe.orbit.idle();
for (const type of ['pointerdown', 'keydown'] as const) canvas.addEventListener(type, () => globe.orbit.rest(), true);
requestAnimationFrame(frame);

if (import.meta.env.MODE === 'e2e') {
  // Lets browser tests read state that is only visible as pixels.
  Object.assign(window, {
    planet: { grid, session, globe, get climate() { return climate; }, faceMainland: () => faceMainland(false) },
  });
}
