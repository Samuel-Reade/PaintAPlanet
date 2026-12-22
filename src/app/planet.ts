import { Session } from './session.ts';
import { readEarth } from '../earth/earth.ts';
import earthUrl from '../earth/earth.bin?url';
import { DetailGovernor, DETAILS } from '../render/detail.ts';
import { Globe } from '../render/globe.ts';
import { biomeStyle, LAYERS, OPENING_LAYER, readLayer } from '../render/palette.ts';
import { riverPenKm } from '../render/rivers.ts';
import { graphics } from '../render/support.ts';
import { encodeWorld, WorldFormatError } from '../share/codec.ts';
import { linkTo, worldInFile, worldInFragment } from '../share/link.ts';
import { BIOME } from '../sim/biomes.ts';
import { BRUSH, GRID_LEVEL } from '../sim/constants.ts';
import { describePlace } from '../sim/explain.ts';
import { getGrid, nearestCell } from '../sim/grid.ts';
import type { Observed } from '../sim/observed.ts';
import { findRidgeSite } from '../sim/scenarios.ts';
import { findShore, type Climate } from '../sim/simulate.ts';
import { DEFAULT_SETTINGS, EARTH_SEED, OCEAN_SEED, type Brush, type Tool, type World } from '../sim/world.ts';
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

const SITE_NAME = document.title;
/** Nothing but sea, and a climate that leaves everything where the visitor puts it. */
const OPENING_WORLD: World = { seed: OCEAN_SEED, settings: { ...DEFAULT_SETTINGS, living: false }, strokes: [] };
/** Repeated in style.css, where the brush bar takes the same colours. Biomes use their own colour. */
const CURSOR_COLOR: Readonly<Record<Exclude<Tool, 'biome'>, number>> = {
  land: 0xb4d877, water: 0x6cb6ea, river: 0x5fd0ee, raise: 0xf6c667, lower: 0xe3a98c, smooth: 0xf4efe4,
};
/** Adds to a resting keyboard brush this often, ms. */
const KEYBOARD_LINGER_MS = 200;
const TURN_HINT = window.matchMedia('(pointer: coarse)').matches
  ? 'Use two fingers to turn the planet.'
  : 'Drag the background, or right-drag, to turn the planet.';
/** How long the graphics chip may take to come back before the visitor is told to reload, ms. */
const PICTURE_PATIENCE_MS = 5000;
const BIOME_HINT = 'Now pick a biome and drag it over your land. Stay in one spot to raise mountains.';
/** Shown when a drag did nothing, because there was only sea. */
const NEEDS_LAND_HINT = {
  river: 'Rivers need land. Draw some first, then drag a line across it.',
  lake: 'Lakes need land around them. Draw some land first.',
} as const;
const TAP_HINT = `${window.matchMedia('(pointer: coarse)').matches ? 'Tap' : 'Click'} any place to see why it looks that way.`;
/** Where to look first on Earth: the Sahara and Europe. */
const EARTH_VIEW = [0.2, 0.42, 0.88] as const;
/** Where to look on a planet without land. Warm water, so that new land there turns green. */
const SEA_VIEW = [0, 0.36, 0.93] as const;

// Phones and computers without a graphics chip get a quarter of the cells, which keeps them quick.
const isPhone = window.matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
const isModest = isPhone || graphics === 'software';
const gridLevel = isModest ? GRID_LEVEL.coarse : GRID_LEVEL.full;
const grid = getGrid(gridLevel);

const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const globe = new Globe(canvas, grid, {
  reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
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
const { name: openingName, seed, settings: openingSettings, strokes } = opening ?? OPENING_WORLD;
const session = new Session(grid, seed, openingSettings, strokes, openingName);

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
  showWorld();
  showWind();
  shareBox.close();
}

/** Brings the controls and the page's title in line with the world. */
function showWorld(): void {
  const { name = '', settings } = session.world;
  bench.show(name, settings, session.canUndo, session.canRedo);
  document.title = name ? `${name} · ${SITE_NAME}` : SITE_NAME;
}

/** Introduces a planet that someone named. */
const greeting = ({ name }: World): string => (name ? `Welcome to ${name}.` : '');

function faceMainland(glide: boolean): void {
  const { elevationM, settings, drawing } = session;
  const { ocean } = findShore(grid, elevationM, settings, drawing.paint);
  const view = ocean.includes(0) ? findRidgeSite(grid, ocean, settings.spin).origin : SEA_VIEW;
  globe.orbit.face(...view, glide);
}

let wantsWind = true;
/** Arrows only say something where the wind has a say. */
function showWind(): void {
  globe.windVisible = wantsWind && session.settings.living;
}

/** What the real Earth is like, once it has been downloaded. */
let earth: Observed | undefined;

/** Replaces the world with one from a link, a file or the Earth button. */
async function openWorld(world: World): Promise<void> {
  if (world.seed === EARTH_SEED && !earth) {
    const reply = await fetch(earthUrl);
    if (!reply.ok) throw new Error(`The real Earth could not be loaded (${reply.status}).`);
    earth = readEarth(await reply.arrayBuffer(), grid);
    session.earthM = earth.elevationM;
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
    bench.hint(greeting(session.world));
  } catch (error) {
    console.warn(error);
    bench.hint(error instanceof WorldFormatError ? error.message : 'That world could not be loaded. Check your connection and try again.');
  }
}

/** The map on display. */
let layer = OPENING_LAYER;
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

function startOver(seed: number): void {
  session.newWorld(seed);
  dropPin();
  settle();
  faceMainland(true);
}

const card = new PlaceCard(dropPin);
const sound = new Sound();

const bench = new Bench({
  draft: (settings) => {
    session.draft(settings);
    showWorld();
    change = 'live';
  },
  commitDraft: () => {
    session.commitDraft();
    settle();
  },
  // The link on display has the old name.
  editName: () => shareBox.close(),
  rename: (name) => {
    session.rename(name);
    showWorld();
  },
  reverseSpin: () => {
    session.draft({ spin: session.settings.spin === 1 ? -1 : 1 });
    session.commitDraft();
    settle();
  },
  live: (on) => {
    session.draft({ living: on });
    session.commitDraft();
    settle();
  },
  blankWorld: () => startOver(OCEAN_SEED),
  newWorld: () => startOver(1 + Math.floor(Math.random() * 999_999)),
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
  showWind: (visible) => {
    wantsWind = visible;
    showWind();
  },
  showClouds: (visible) => { globe.cloudsVisible = visible; },
  playSound: (on) => { sound.on = on; },
  brushChanged: () => refreshCursor(),
});

/** Tells saved files apart: by name, without what file systems refuse, or else by where the land came from. */
function fileLabel({ name = '', seed }: World): string {
  const label = name.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
  return label || ({ [EARTH_SEED]: 'earth', [OCEAN_SEED]: 'drawn' }[seed] ?? String(seed));
}

const shareBox = new ShareBox({
  link: () => linkTo(session.world, location.href),
  file: () => ({
    name: `paint-a-planet-${fileLabel(session.world)}.planet`,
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
  const at = cursor === null ? null : cursor === 'center' ? globe.orbit.center : globe.pick(cursor.x, cursor.y, riverLift);
  const { brush } = bench;
  globe.setCursor(at, brush.tool === 'river' ? riverPenKm(brush.strength) : brush.radius * BRUSH.radiusStepKm, cursorColor(brush));
  // Without a pointer on the planet, read the place that was asked about.
  const cell = at ? nearestCell(grid, ...at) : pin?.cell;
  if (climate && cell !== undefined) {
    const height = session.elevationM[cell]! - session.settings.seaLevelM;
    const reading = readLayer(grid, climate, layer, cell, height);
    // Biomes say nothing about height, which is what a brush that stays in one spot changes.
    const showsHeight = (layer === 'biome' || layer === 'natural') && height >= 0;
    bench.read(`${at ? 'Under the brush' : 'At the pin'}: ${reading}${showsHeight ? `, ${Math.round(height).toLocaleString('en')} m` : ''}`);
  } else {
    bench.read(`${LAYERS[layer].label}: point at the planet to read it`);
  }
}

/** The brush outline takes the biome's colour, a little lighter so that dark forests show on the sea. */
function cursorColor({ tool, biome }: Brush): number {
  if (tool !== 'biome') return CURSOR_COLOR[tool];
  return biomeStyle(biome!).color.reduce<number>((sum, part) => sum * 256 + Math.round(part + (255 - part) * 0.25), 0);
}

/**
 * Height of the river being drawn, planet radii. It cuts through any mountain in
 * its way, so the pointer has to aim at its bed and not at the mountain. Infinity
 * for one that has touched the sea: it may be followed upstream, where the ground rises.
 */
let riverLift: number | undefined;

let strokesDone = 0, hasTurned = false, hasAsked = false;

function beginStroke(): void {
  session.beginStroke(bench.brush);
  riverLift = undefined;
}

function finishStroke(): void {
  const { tool, biome } = bench.brush;
  const hasWorked = session.endStroke();
  riverLift = undefined;
  settle();
  if (!hasWorked) {
    if (tool === 'river') bench.hint(NEEDS_LAND_HINT.river);
    else if (biome === BIOME.lake) bench.hint(NEEDS_LAND_HINT.lake);
    return;
  }
  strokesDone++;
  if (strokesDone === 1) bench.hint(BIOME_HINT);
  else if (!hasTurned) bench.hint(TURN_HINT);
  else if (hasAsked) bench.hint('');
}

function moveStroke(x: number, y: number): boolean {
  const at = globe.pick(x, y, riverLift);
  if (!at) {
    session.liftBrush();
    riverLift = undefined;
  } else if (session.moveBrush(...at)) {
    if (bench.brush.tool === 'river') {
      const lift = globe.liftAt(at);
      if (lift <= 0) riverLift = Infinity;
      else if (riverLift !== Infinity) riverLift = Math.min(riverLift ?? lift, lift);
    }
    sculpted();
    return true;
  }
  return false;
}

/** The brush changed the ground. */
function sculpted(): void {
  change = 'live';
  sound.rumble();
}

function noticeTurn(): void {
  if (strokesDone > 0 && !hasTurned) bench.hint(hasAsked ? '' : TAP_HINT);
  hasTurned = strokesDone > 0;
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
    return moveStroke(x, y);
  },
  strokeLinger: () => {
    if (session.linger()) sculpted();
  },
  strokeEnd: finishStroke,
  strokeCancel: () => {
    session.cancelStroke();
    riverLift = undefined;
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
    const { settings, elevationM, drawing } = session;
    globe.setTerrain(elevationM, settings.seaLevelM, drawing);
    const observed = session.world.seed === EARTH_SEED ? earth : undefined;
    scheduler.update({ gridLevel, elevationM, drawing, settings, ...(observed && { observed }) }, change === 'live');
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
else if (opening?.name) bench.hint(greeting(opening));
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
