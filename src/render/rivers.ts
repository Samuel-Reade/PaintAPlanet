import * as THREE from 'three';
import { HYDROLOGY, PLANET_RADIUS_KM, RIVER } from '../sim/constants.ts';
import type { Reach } from '../sim/course.ts';
import { drawnFlow } from '../sim/drawing.ts';
import { nearestCell, RING, ringSize, type Grid } from '../sim/grid.ts';
import { LAKE } from '../sim/hydrology.ts';
import type { Climate } from '../sim/simulate.ts';
import { LOOKUP, type CellTextures } from './cellTextures.ts';

/** Width of a river in planet radii: a least width, and how fast it grows with the root of its flow. */
const WIDTH = { least: 0.0024, perRootFlow: 0.00005 } as const;
/** How thick the darker banks are on either side, planet radii. */
const BANK = 0.0012;
/** Pieces of ribbon per cell. Enough for bends to look round when zoomed in. */
const PIECES = 6;
/** How far from the middle of a border a river may cross it, as a share of the way to its end. */
const WANDER = 0.5;
/** Springs start this much narrower. */
const SPRING_WIDTH = 0.25;
/** River mouths open to this many times the width, and reach this far into the water. */
const MOUTH = { width: 1.7, reach: 0.005 } as const;
/** How much a bend swings out between two borders. */
const SWING = 0.45;
/** A drawn river gets closer to its full width by this share at every step. */
const WIDENING = 0.08;
/** Steps before its mouth over which a drawn river opens. */
const OPENING_STEPS = 4;
/** Ripples are spaced by the cells of the full grid, km, so a drawn river looks alike on every grid. */
const RIPPLE_KM = 120;

type Vector = readonly [number, number, number];

/** Where a river leaves a cell, and which way it points there. */
interface Crossing {
  readonly at: Vector;
  /** Square to the border, so the next cell can carry on without a kink. */
  readonly ahead: Vector;
}

/** Rivers drawn by hand, as smooth ribbons that follow their lines and lie on the terrain. */
export function drawnGeometry(grid: Grid, { hydrology }: Climate, drawn: readonly Reach[]): THREE.BufferGeometry {
  const ribbons = new Ribbons(grid);
  drawn.forEach((reach, n) => ribbons.reach(reach, hydrology.dischargeM3S, cellNoise(n, 24)));
  return ribbons.build();
}

/**
 * Rivers the simulation finds, as the same kind of ribbons. Only their cells are
 * known. Inside every cell a curve runs from each border the water enters by to
 * the one it leaves by. Tributaries share that last point, so they flow together
 * instead of meeting at a corner. Where a drawn river runs, others join its line.
 */
export function riverGeometry(grid: Grid, climate: Climate, drawn: readonly Reach[] = []): THREE.BufferGeometry {
  const { ocean, hydrology } = climate, { river, downstream, dischargeM3S, lake } = hydrology;
  const holdsWater = (cell: number): boolean =>
    ocean[cell] === 1 || lake[cell] === LAKE.open || lake[cell] === LAKE.closed;
  const ribbons = new Ribbons(grid);
  const crossings = new Map<number, Crossing>();
  const crossing = (cell: number): Crossing => {
    let found = crossings.get(cell);
    if (!found) crossings.set(cell, found = crossingBetween(grid, cell, downstream[cell]!));
    return found;
  };
  const steps = stepsToMouth(grid, climate, holdsWater);

  /** The drawn places in each cell, with the direction of the water. */
  const line = new Map<number, Crossing[]>();
  for (const reach of drawn) {
    reach.cells.forEach((cell, n) => {
      const places = line.get(cell);
      if (places) places.push(placeOn(reach, n));
      else line.set(cell, [placeOn(reach, n)]);
    });
  }
  const onLine = (cell: number, { at }: Crossing): Crossing => line.get(cell)!.reduce((best, place) => (
    dot(place.at, at) > dot(best.at, at) ? place : best
  ));
  const ends = new Set(drawn.filter(({ into }) => into < 0).map(({ cells }) => cells.at(-1)!));

  for (let i = 0; i < grid.cellCount; i++) {
    const next = downstream[i]!, isDrawn = line.has(i);
    if (!river[i] || (next < 0 && !isDrawn)) continue;
    const entries: number[] = [];
    for (let k = RING * i; k < RING * i + RING; k++) {
      const j = grid.neighbors[k]!;
      if (j < 0 || downstream[j] !== i) continue;
      // A lake that spills over feeds a river too.
      const spills = lake[j] === LAKE.open && dischargeM3S[j]! >= HYDROLOGY.riverThresholdM3S;
      if (river[j] || spills) entries.push(j);
    }
    const width = widthOf(dischargeM3S[i]!), isMouth = next >= 0 && holdsWater(next);
    if (isDrawn) {
      // The line itself is there already. Only show what joins it, and where water leaves it.
      for (const j of entries) {
        if (line.has(j)) continue;
        const from = crossing(j), joining = widthOf(dischargeM3S[j]!);
        ribbons.curve(i, from, onLine(i, from), joining, joining, false, steps[i]!);
      }
      if (next < 0 || line.has(next) || !(isMouth ? ends.has(i) : river[next])) continue;
      ribbons.curve(i, onLine(i, crossing(i)), crossing(i), width, width, isMouth, steps[i]!);
      if (isMouth) ribbons.mouth(next, crossing(i), width, steps[i]!);
      continue;
    }
    const out = crossing(i);
    for (const j of entries) ribbons.curve(i, crossing(j), out, widthOf(dischargeM3S[j]!), width, isMouth, steps[i]!);
    if (entries.length === 0) ribbons.curve(i, springIn(grid, i, out), out, SPRING_WIDTH * width, width, isMouth, steps[i]!);
    if (isMouth) ribbons.mouth(next, out, width, steps[i]!);
  }
  return ribbons.build();
}

/** Width of a river, planet radii. */
function widthOf(dischargeM3S: number): number {
  return WIDTH.least + WIDTH.perRootFlow * Math.sqrt(dischargeM3S);
}

/** Radius of the outline around the pointer while drawing a river, which fits around its water, km. */
export function riverPenKm(strength: number): number {
  return (widthOf(drawnFlow(strength)) / 2 + 0.006) * PLANET_RADIUS_KM;
}

/** Cells from each river cell to the end of its river, so that glints can travel along it without a jump. */
function stepsToMouth(grid: Grid, { hydrology }: Climate, holdsWater: (cell: number) => boolean): Float32Array {
  const { river, downstream } = hydrology;
  const steps = new Float32Array(grid.cellCount).fill(-1);
  const trail: number[] = [];
  for (let start = 0; start < grid.cellCount; start++) {
    if (!river[start]) continue;
    trail.length = 0;
    let cell = start;
    while (cell >= 0 && steps[cell]! < 0 && river[cell] && !holdsWater(cell)) {
      trail.push(cell);
      cell = downstream[cell]!;
    }
    // Rivers that end in different places should not glint in step.
    let count = cell >= 0 && steps[cell]! >= 0 ? steps[cell]! + 1 : cellNoise(Math.max(0, cell), 21);
    for (let n = trail.length - 1; n >= 0; n--, count++) steps[trail[n]!] = count;
  }
  return steps;
}

/** Rivers cross a border a little off its middle, which makes them wander. */
function crossingBetween(grid: Grid, cell: number, next: number): Crossing {
  const { centers, neighbors, cellCorners, corners } = grid;
  const sides = ringSize(neighbors, cell);
  let slot = 0;
  while (neighbors[RING * cell + slot] !== next) slot++;
  const p = 3 * cellCorners[RING * cell + ((slot + sides - 1) % sides)]!, q = 3 * cellCorners[RING * cell + slot]!;
  const share = 0.5 + WANDER * (cellNoise(cell, 22) - 0.5);
  const at = unit([0, 1, 2].map((c) => corners[p + c]! * (1 - share) + corners[q + c]! * share) as unknown as Vector);
  const ahead = unit([0, 1, 2].map((c) => centers[3 * next + c]! - centers[3 * cell + c]!) as unknown as Vector);
  return { at, ahead };
}

/** A river without tributaries begins near the middle of its cell, and bends toward its way out. */
function springIn(grid: Grid, cell: number, { at }: Crossing): Crossing {
  const center = [...grid.centers.subarray(3 * cell, 3 * cell + 3)] as unknown as Vector;
  const toward = unit(minus(at, center)), side = cross(center, toward);
  const lean = 1.6 * (cellNoise(cell, 23) - 0.5);
  return { at: center, ahead: unit([toward[0] + lean * side[0], toward[1] + lean * side[1], toward[2] + lean * side[2]]) };
}

/** One place on a drawn river, and which way it points there. */
function placeOn({ places, cells }: Reach, n: number): Crossing {
  const place = (m: number): Vector => [places[3 * m]!, places[3 * m + 1]!, places[3 * m + 2]!];
  return { at: unit(place(n)), ahead: unit(minus(place(Math.min(cells.length - 1, n + 1)), place(Math.max(0, n - 1)))) };
}

class Ribbons {
  private readonly grid: Grid;
  private readonly points: number[] = [];
  private readonly banks: number[] = [];
  private readonly flows: number[] = [];
  private readonly cells: number[] = [];
  private readonly weights: number[] = [];
  private readonly index: number[] = [];

  constructor(grid: Grid) {
    this.grid = grid;
  }

  /** A drawn river along its line. */
  reach(reach: Reach, dischargeM3S: Float32Array, phase: number): void {
    const { cells, into } = reach, last = cells.length - 1, flow = drawnFlow(reach.strength);
    const along = (n: number): number => -phase - (n * RIVER.stepKm) / RIPPLE_KM;
    let width = widthOf(flow) * (reach.fromWater ? 1 : SPRING_WIDTH);
    cells.forEach((cell, n) => {
      const { at, ahead } = placeOn(reach, n);
      width += WIDENING * (widthOf(Math.max(flow, dischargeM3S[cell]!)) - width);
      const opening = into >= 0 ? 1 + (MOUTH.width - 1) * Math.max(0, 1 - (last - n) / OPENING_STEPS) ** 2 : 1;
      this.station(cell, at, ahead, width * opening, along(n), 1, n > 0, true);
    });
    const end = placeOn(reach, last);
    if (into >= 0) {
      this.mouth(into, end, width, along(last));
      return;
    }
    // A round end where the line stops on land.
    for (const [share, size] of [[0.2, 0.92], [0.36, 0.7], [0.46, 0.4], [0.5, 0.05]] as const) {
      this.station(cells[last]!, unit(plus(end.at, end.ahead, width * share)), end.ahead, width * size, along(last), 1, true, true);
    }
  }

  /** One river's way through a cell. */
  curve(cell: number, from: Crossing, to: Crossing, startWidth: number, endWidth: number, opens: boolean, steps: number): void {
    const swing = SWING * Math.hypot(...minus(to.at, from.at));
    const a = from.at, d = to.at;
    const b = plus(a, from.ahead, swing), c = plus(d, to.ahead, -swing);
    for (let n = 0; n <= PIECES; n++) {
      const t = n / PIECES, s = 1 - t;
      const at = [0, 1, 2].map((k) => s * s * s * a[k]! + 3 * s * s * t * b[k]! + 3 * s * t * t * c[k]! + t * t * t * d[k]!);
      const ahead = [0, 1, 2].map((k) => s * s * (b[k]! - a[k]!) + 2 * s * t * (c[k]! - b[k]!) + t * t * (d[k]! - c[k]!));
      const opening = opens ? 1 + (MOUTH.width - 1) * Math.max(0, (t - 0.5) / 0.5) ** 2 : 1;
      const width = (startWidth + (endWidth - startWidth) * t) * opening;
      this.station(cell, unit(at as unknown as Vector), unit(ahead as unknown as Vector), width, steps + 1 - t, 1, n > 0);
    }
  }

  /** A rounded end that runs out into the sea or a lake. The banks stay on land. */
  mouth(water: number, from: Crossing, width: number, steps: number): void {
    const open = width * MOUTH.width;
    [[0, 1], [0.45, 0.88], [0.8, 0.55], [1, 0.12]].forEach(([share, size], n) => {
      this.station(water, unit(plus(from.at, from.ahead, MOUTH.reach * share!)), from.ahead, open * size!, steps - 0.3 * share!, 0, n > 0);
    });
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.points, 3));
    geometry.setAttribute('bank', new THREE.Float32BufferAttribute(this.banks, 3));
    geometry.setAttribute('flow', new THREE.Float32BufferAttribute(this.flows, 2));
    geometry.setAttribute('cells', new THREE.Float32BufferAttribute(this.cells, 4));
    geometry.setAttribute('weights', new THREE.Float32BufferAttribute(this.weights, 4));
    geometry.setIndex(this.index);
    return geometry;
  }

  /** The left and right edge at one place, joined to the station before it. Wide rivers may reach into cells next door. */
  private station(
    cell: number, at: Vector, ahead: Vector, width: number, along: number, bank: number, joins: boolean, isWide = false,
  ): void {
    const side = unit(cross(at, ahead));
    const first = this.points.length / 3;
    for (const hand of [1, -1]) {
      const place = plus(at, side, (hand * width) / 2);
      this.points.push(place[0], place[1], place[2]);
      this.banks.push(hand * bank * side[0], hand * bank * side[1], hand * bank * side[2]);
      this.flows.push(along, hand);
      this.drape(isWide ? nearestCell(this.grid, ...place, cell) : cell, place);
    }
    if (joins) this.index.push(first - 2, first - 1, first, first - 1, first + 1, first);
  }

  /**
   * Finds how the ground's height at a place follows from the cells around it.
   * A cell is drawn as a fan of triangles from its centre, and a corner has the
   * mean height of the three cells that meet there.
   */
  private drape(cell: number, place: Vector): void {
    const { centers, neighbors, cellCorners, corners } = this.grid;
    const sides = ringSize(neighbors, cell), center = 3 * cell;
    const corner = (k: number): number => 3 * cellCorners[RING * cell + (k === sides ? 0 : k)]!;
    // The triangle is the one between two corners on either side of the line from the centre through the place.
    let slot = 0, turn = volume(centers, center, place, 0, corners, corner(0));
    for (; slot < sides - 1; slot++) {
      const next = volume(centers, center, place, 0, corners, corner(slot + 1));
      if (turn <= 0 && next >= 0) break;
      turn = next;
    }
    const p = corner(slot), q = corner(slot + 1);
    const middle = Math.max(0, volume(place, 0, corners, p, corners, q));
    const first = Math.max(0, volume(place, 0, corners, q, centers, center));
    const second = Math.max(0, volume(place, 0, centers, center, corners, p));
    const total = middle + first + second, x = first / total / 3, y = second / total / 3;
    const near = (k: number): number => neighbors[RING * cell + (k % sides)]!;
    this.cells.push(cell, near(slot), near(slot + 1), near(slot + 2));
    this.weights.push(middle / total + x + y, x, x + y, y);
  }
}

/**
 * Lays river ribbons on the terrain. The banks are the same ribbons, a little
 * wider and lower, so where rivers join, the water of one covers the bank of the other.
 */
export function drapeRiver(material: THREE.Material, textures: CellTextures, part: 'water' | 'bank', clock: { value: number }): void {
  const isBank = part === 'bank';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { liftMap: textures.uniforms.liftMap, clock });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `#include <common>
        attribute vec4 cells;
        attribute vec4 weights;
        attribute vec3 bank;
        attribute vec2 flow;
        varying vec2 vFlow;
        ${LOOKUP}`)
      .replace('#include <begin_vertex>', /* glsl */ `
        vec4 lifts = vec4(liftOf(cells.x), liftOf(cells.y), liftOf(cells.z), liftOf(cells.w));
        vec3 transformed = (position + bank * ${(isBank ? BANK : 0).toFixed(4)}) * (1.0 + ${isBank ? '0.0015' : '0.0021'} + dot(lifts, weights));
        vFlow = flow;`);
    if (isBank) return;
    // Thin light ripples that travel downstream. Each has its own place, length and strength, or they look like road markings.
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */ `#include <common>
        varying vec2 vFlow;
        uniform float clock;
        float chance(float ripple, float salt) { return fract(sin(ripple * 12.9898 + salt) * 43758.5453); }
        float ripples(float along, float salt) {
          float ripple = floor(along), place = fract(along);
          float reach = 0.35 + 0.5 * chance(ripple, salt), side = 1.1 * chance(ripple, salt + 1.7) - 0.55;
          float ends = smoothstep(0.0, 0.3 * reach, place) * (1.0 - smoothstep(0.55 * reach, reach, place));
          float across = 1.0 - smoothstep(0.05, 0.24, abs(vFlow.y - side));
          return ends * across * (0.3 + 0.7 * chance(ripple, salt + 4.1));
        }`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
        float light = max(ripples(0.8 * vFlow.x + 0.42 * clock, 1.0), ripples(0.55 * vFlow.x + 0.31 * clock, 7.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82, 0.95, 1.0), 0.6 * light);`);
  };
  material.customProgramCacheKey = () => `river ${part}`;
}

function cross(a: Vector, b: Vector): Vector {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** a · (b × c), for vectors that start at some place in a list. It is called too often to make new arrays. */
function volume(a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number, c: ArrayLike<number>, k: number): number {
  return a[i]! * (b[j + 1]! * c[k + 2]! - b[j + 2]! * c[k + 1]!)
    + a[i + 1]! * (b[j + 2]! * c[k]! - b[j]! * c[k + 2]!)
    + a[i + 2]! * (b[j]! * c[k + 1]! - b[j + 1]! * c[k]!);
}

function dot(a: Vector, b: Vector): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function plus(a: Vector, b: Vector, share: number): Vector {
  return [a[0] + share * b[0], a[1] + share * b[1], a[2] + share * b[2]];
}

function minus(a: Vector, b: Vector): Vector {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function unit(a: Vector): Vector {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
}

/** A steady number from 0 to 1 for a cell, so the same places always match. */
function cellNoise(cell: number, salt: number): number {
  let h = Math.imul(cell + 1, 0x9e3779b1) ^ Math.imul(salt + 11, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}
