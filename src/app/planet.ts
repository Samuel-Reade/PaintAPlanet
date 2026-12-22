import { Session } from './session.ts';
import { readEarth } from '../earth/earth.ts';
import earthUrl from '../earth/elevation.bin?url';
import { DetailGovernor, DETAILS } from '../render/detail.ts';
import { Globe } from '../render/globe.ts';
import { LAYERS, readLayer, type Layer } from '../render/palette.ts';
import { graphics } from '../render/support.ts';
import { encodeWorld, WorldFormatError } from '../share/codec.ts';
import { linkTo, worldInFile, worldInFragment } from '../share/link.ts';
import { BRUSH, GRID_LEVEL } from '../sim/constants.ts';
import { describePlace } from '../sim/explain.ts';
import { getGrid, nearestCell } from '../sim/grid.ts';
import { findOcean } from '../sim/ocean.ts';
import { findRidgeSite } from '../sim/scenarios.ts';
import type { Climate } from '../sim/simulate.ts';
import { DEFAULT_SETTINGS, EARTH_SEED, type Tool, type World } from '../sim/world.ts';
import { Bench } from '../ui/bench.ts';
import { makeWayForPanel, smallScreen } from '../ui/find.ts';
import { Gestures, listen } from '../ui/gestures.ts';
import { Keyboard } from '../ui/keyboard.ts';
import { Lab } from '../ui/lab.ts';
import { PlaceCard } from '../ui/placeCard.ts';
import { ShareBox } from '../ui/shareBox.ts';
import { Sound } from '../ui/sound.ts';
import { showStill } from '../ui/still.ts';
import { ClimateScheduler, type WorkerLike } from '../worker/scheduler.ts';

/** Picked by hand from 60 because its largest continent starts out green. */
const OPENING_SEED = 53;
/** Repeated in style.css, where the brush bar takes the same colours. */
const CURSOR_COLOR: Readonly<Record<Tool, number>> = { raise: 0xf6c667, lower: 0x86cbe4, smooth: 0xf4efe4 };
/** Adds to a resting keyboard brush this often, ms. */
const KEYBOARD_LINGER_MS = 200;
const TURN_HINT = window.matchMedia('(pointer: coarse)').matches
  ? 'Use two fingers to turn the planet.'
  : 'Drag the background, or right-drag, to turn the planet.';
/** How long the graphics chip may take to come back before the visitor is told to reload, ms. */
const PICTURE_PATIENCE_MS = 5000;
const TAP_HINT = `${window.matchMedia('(pointer: coarse)').matches ? 'Tap' : 'Click'} any place to see why it looks that way.`;
/** Where to look first on Earth: the Sahara and Europe. */
const EARTH_VIEW = [0.2, 0.42, 0.88] as const;

// Phones and computers without a graphics chip get a quarter of the cells, which keeps them quick.
const isPhone = window.matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
const isModest = isPhone || graphics === 'software';
const gridLevel = isModest ? GRID_LEVEL.coarse : GRID_LEVEL.full;
const grid = getGrid(gridLevel);

const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const globe = new Globe(canvas, grid, {
  reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  light: isModest,
});

/** The world in the page's address, if there is one, and what is wrong with it if not. */
function readAddress(): { world?: World; problem?: string } {
  try {
    const world = worldInFragment(location.hash);
    return world ? { world } : {};
  } catch (error) {
    if (!(error instanceof WorldFormatError)) throw error;
    return { problem: error.message };
  }
}
const address = readAddress();
// Earth's terrain has to be fetched first, so that world opens a moment later.
const opening = address.world && address.world.seed !== EARTH_SEED ? address.world : undefined;
const session = new Session(
  grid, opening?.seed ?? OPENING_SEED, opening?.settings ?? DEFAULT_SETTINGS, opening?.strokes,
);

let climate: Climate | undefined;
const scheduler = new ClimateScheduler({
  createWorker: () => new Worker(new URL('../worker/climate.worker.ts', import.meta.url), { type: 'module' }) as WorkerLike,
  onClimate: (latest) => {
    climate = latest;
    globe.setClimate(latest, session.isSculpting);
    describePin();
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
  shareBox.close();
}

function faceMainland(glide: boolean): void {
  const { seaLevelM, spin } = session.settings;
  const ocean = findOcean(grid, session.elevationM.map((e) => e - seaLevelM));
  globe.orbit.face(...findRidgeSite(grid, ocean, spin).origin, glide);
}

/** Replaces the world with one from a link, a file or the Earth button. */
async function openWorld(world: World): Promise<void> {
  if (world.seed === EARTH_SEED && !session.earthM) {
    const reply = await fetch(earthUrl);
    if (!reply.ok) throw new Error(`Earth's terrain could not be loaded (${reply.status}).`);
    session.earthM = readEarth(await reply.arrayBuffer(), grid);
  }
  session.open(world);
  dropPin();
  settle();
  if (world.seed === EARTH_SEED) globe.orbit.face(...EARTH_VIEW, true);
  else faceMainland(true);
}

/** Opens a world and tells the visitor if that is not possible. */
async function tryToOpen(find: () => World | Promise<World>): Promise<void> {
  try {
    await openWorld(await find());
    bench.hint('');
  } catch (error) {
    console.warn(error);
    bench.hint(error instanceof WorldFormatError ? error.message : 'That world could not be loaded. Check your connection and try again.');
  }
}

/** The map on display. */
let layer: Layer = 'natural';
/** The place the visitor asked about, if any. */
let pin: { readonly at: readonly [number, number, number]; readonly cell: number } | undefined;

function askAbout(at: readonly [number, number, number] | null): void {
  if (!at) return;
  pin = { at, cell: nearestCell(grid, ...at) };
  makeWayForPanel();
  describePin();
  if (!hasAsked) bench.hint('');
  hasAsked = true;
}

function describePin(): void {
  if (pin && climate) card.show(describePlace(grid, climate, pin.cell));
}

function dropPin(): void {
  pin = undefined;
  card.hide();
}

const card = new PlaceCard(dropPin);
const sound = new Sound();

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
    dropPin();
    settle();
    faceMainland(true);
  },
  undo: () => {
    if (session.undo()) settle();
  },
  redo: () => {
    if (session.redo()) settle();
  },
  chooseLayer: (chosen) => {
    layer = chosen;
    globe.setLayer(chosen);
  },
  showWind: (visible) => { globe.windVisible = visible; },
  showClouds: (visible) => { globe.cloudsVisible = visible; },
  playSound: (on) => { sound.on = on; },
  brushChanged: () => refreshCursor(),
});

const shareBox = new ShareBox({
  link: () => linkTo(session.world, location.href),
  file: () => ({
    name: `pocket-planet-${session.world.seed === EARTH_SEED ? 'earth' : session.world.seed}.planet`,
    bytes: encodeWorld(session.world),
  }),
  openFile: (file) => void tryToOpen(() => worldInFile(file)),
});

new Lab({
  chooseLayer: (chosen) => bench.chooseLayer(chosen),
  openEarth: () => void tryToOpen(() => ({ seed: EARTH_SEED, settings: DEFAULT_SETTINGS, strokes: [] })),
  resized: () => makeSpace(),
});

/** Where the brush outline sits: under the pointer, at the centre, or nowhere. */
let cursor: { x: number; y: number } | 'center' | null = null;

function refreshCursor(): void {
  const at = cursor === null ? null : cursor === 'center' ? globe.orbit.center : globe.pick(cursor.x, cursor.y);
  const { tool, radius } = bench.brush;
  globe.setCursor(at, radius * BRUSH.radiusStepKm, CURSOR_COLOR[tool]);
  // Without a pointer on the planet, read the place that was asked about.
  const cell = at ? nearestCell(grid, ...at) : pin?.cell;
  if (climate && cell !== undefined) {
    const height = session.elevationM[cell]! - session.settings.seaLevelM;
    bench.read(`${at ? 'Under the brush' : 'At the pin'}: ${readLayer(grid, climate, layer, cell, height)}`);
  } else {
    bench.read(`${LAYERS[layer].label}: point at the planet to read it`);
  }
}

let hasSculpted = false, hasTurned = false, hasAsked = false;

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
  else if (session.moveBrush(...at)) sculpted();
}

/** The brush changed the ground. */
function sculpted(): void {
  change = 'live';
  sound.rumble();
}

function noticeTurn(): void {
  if (hasSculpted && !hasTurned) bench.hint(hasAsked ? '' : TAP_HINT);
  hasTurned = hasSculpted;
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
    if (session.linger()) sculpted();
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
  tap: (x, y) => askAbout(globe.pick(x, y)),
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
      sculpted();
    }
  },
  strokeEnd: finishStroke,
  inspect: () => askAbout(globe.orbit.center),
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') dropPin();
});
canvas.addEventListener('focus', () => {
  if (canvas.matches(':focus-visible')) cursor = 'center';
});
canvas.addEventListener('blur', () => { cursor = null; });

const governor = new DetailGovernor(DETAILS.length, (level) => { globe.detail = DETAILS[level]!; });
if (graphics === 'software') governor.start(DETAILS.length - 1);
let lastFrame = performance.now(), nextFrame = 0;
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
  if (pin) card.follow(globe.locate(pin.at));
  governor.frame(now);
  onFrame?.(now);
  nextFrame = requestAnimationFrame(frame);
}

function run(): void {
  lastFrame = performance.now();
  governor.forget();
  nextFrame = requestAnimationFrame(frame);
}

// Nobody is looking, so do nothing: no frames, no sound, no new climates.
document.addEventListener('visibilitychange', () => {
  cancelAnimationFrame(nextFrame);
  sound.asleep = document.hidden;
  if (!document.hidden) run();
});

// Phones may take the graphics chip away from a page. The renderer rebuilds
// everything once it is back.
let pictureLost: ReturnType<typeof setTimeout> | undefined;
canvas.addEventListener('webglcontextlost', () => {
  pictureLost = setTimeout(() => {
    showStill('The graphics chip stopped drawing. Reload the page to go on.');
    sound.on = false;
  }, PICTURE_PATIENCE_MS);
});
canvas.addEventListener('webglcontextrestored', () => {
  clearTimeout(pictureLost);
  governor.forget();
});

// The planet sits in the space above the brush tray, or above the lab on phones.
const tray = document.querySelector<HTMLElement>('#brush')!, lab = document.querySelector<HTMLElement>('#lab')!;
function makeSpace(): void {
  const isSheet = !lab.hidden && smallScreen.matches;
  const top = isSheet ? Math.min(tray.offsetTop, lab.offsetTop) : tray.offsetTop;
  globe.coveredPixels = Math.max(0, canvas.offsetTop + canvas.clientHeight - top);
  document.documentElement.style.setProperty('--covered', `${window.innerHeight - top}px`);
}
const spaceWatch = new ResizeObserver(makeSpace);
for (const panel of [tray, lab]) spaceWatch.observe(panel);
window.addEventListener('resize', makeSpace);
makeSpace();

settle();
faceMainland(false);
globe.orbit.idle();
if (address.problem) bench.hint(`${address.problem} Here is a fresh planet instead.`);
else if (address.world && !opening) void tryToOpen(() => address.world!);
window.addEventListener('hashchange', () => {
  const { world, problem } = readAddress();
  if (world) void tryToOpen(() => world);
  else if (problem) bench.hint(problem);
});
for (const type of ['pointerdown', 'keydown'] as const) canvas.addEventListener(type, () => globe.orbit.rest(), true);

/** Set while the page is being measured. */
let onFrame: ((now: number) => void) | undefined;
if (new URLSearchParams(location.search).has('meter')) {
  // Adding ?meter to the address shows how fast this device is.
  void import('../ui/meter.ts').then(({ Meter }) => {
    const meter = new Meter(canvas, () => ({ isSculpting: session.isSculpting, detail: governor.level + 1, cells: grid.cellCount }));
    onFrame = (now) => meter.frame(now);
  });
}
run();

if (import.meta.env.MODE === 'e2e') {
  // Lets browser tests read state that is only visible as pixels.
  Object.assign(window, {
    planet: { grid, session, globe, governor, get climate() { return climate; }, faceMainland: () => faceMainland(false) },
  });
}
