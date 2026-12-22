import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BIOME } from '../sim/biomes.ts';
import { RING, ringSize, type Grid } from '../sim/grid.ts';
import { LAKE } from '../sim/hydrology.ts';
import type { Climate } from '../sim/simulate.ts';
import { LOOKUP, type CellTextures } from './cellTextures.ts';
import { DETAILS } from './detail.ts';
import type { Rgb } from './palette.ts';
import { PROP_FRAGMENT } from './toon.ts';

const CLOUD_CELLS = 2562;
/** Ground this high grows a rocky peak instead of plants, m. */
const PEAK_ABOVE_M = 2400;
/** Clouds start above the first rainfall and are most common at the second, mm a year. */
const CLOUD_RAIN_MM = [1300, 3200] as const;
const CLOUD_SHARE = 0.2;
/** Time from one swelling of a cloud to the next, seconds. */
const CLOUD_SECONDS = 26;
/** How far clouds drift in that time for each m/s of wind, planet radii. */
const CLOUD_DRIFT = 0.02;
/** The share of its life at which a cloud passes over its own cell. It arrives from upwind. */
const CLOUD_ARRIVES = 0.8;
const CLOUD_HEIGHT = 0.13;
/** Thickness of the ink around every prop, in planet radii. */
const INK_WIDTH = 0.0024;
/** How far props lean up the screen, so they show their side and not just their top. */
const LEAN = 0.75;

export type Prop = 'pine' | 'tree' | 'jungle' | 'acacia' | 'cactus' | 'bush' | 'peak';

/** What grows where: the prop, how many places have one, and its size in planet radii. */
const PLANTS: Readonly<Record<number, { prop: Prop; share: number; size: number }>> = {
  [BIOME.borealForest]: { prop: 'pine', share: 0.62, size: 0.05 },
  [BIOME.temperateForest]: { prop: 'tree', share: 0.5, size: 0.044 },
  [BIOME.rainforest]: { prop: 'jungle', share: 0.62, size: 0.052 },
  [BIOME.savanna]: { prop: 'acacia', share: 0.12, size: 0.044 },
  [BIOME.desert]: { prop: 'cactus', share: 0.06, size: 0.04 },
  [BIOME.grassland]: { prop: 'bush', share: 0.16, size: 0.024 },
};

/** What stands on a cell, if anything: a peak on high ground, or a plant that suits the biome. */
export function propAt(grid: Grid, climate: Climate, cell: number): { prop: Prop; size: number } | undefined {
  if (climate.ocean[cell]) return undefined;
  const { lake, river } = climate.hydrology;
  if (lake[cell] !== LAKE.none) return undefined;
  const height = climate.heightM[cell]!;
  if (height > PEAK_ABOVE_M) {
    if (cellNoise(cell, 1) > 0.5) return undefined;
    return { prop: 'peak', size: 0.05 + 0.04 * Math.min(1, (height - PEAK_ABOVE_M) / 2600) };
  }
  const plant = PLANTS[climate.biome[cell]!];
  if (!plant || river[cell] || cellNoise(cell, 1) > plant.share) return undefined;
  // A tree over the water's edge looks like a mistake.
  for (let k = 0; k < ringSize(grid.neighbors, cell); k++) {
    if (climate.ocean[grid.neighbors[RING * cell + k]!]) return undefined;
  }
  return plant;
}

export interface Cloud {
  readonly cell: number;
  readonly size: number;
  readonly phase: number;
}

/**
 * Clouds hang where it rains, more of them where it rains more. That alone
 * piles them up on the windy side of a ridge and leaves the far side clear.
 */
export function cloudsOver(climate: Climate, most: number): Cloud[] {
  const [some, plenty] = CLOUD_RAIN_MM;
  const clouds: (Cloud & { readonly claim: number })[] = [];
  for (let i = 0; i < CLOUD_CELLS; i++) {
    const wetness = Math.min(1, (climate.moisture.rainfallMm[i]! - some) / (plenty - some));
    const claim = CLOUD_SHARE * wetness - cellNoise(i, 7);
    if (claim > 0) clouds.push({ cell: i, size: 0.045 + 0.04 * wetness * cellNoise(i, 8) + 0.01, phase: cellNoise(i, 9), claim });
  }
  return clouds.sort((a, b) => b.claim - a.claim).slice(0, most);
}

/** Where a cloud is and how large, `age` running from 0 to 1. The shader does the same. */
export function cloudAt(grid: Grid, climate: Climate, { cell, size }: Cloud, age: number): { place: THREE.Vector3; size: number } {
  const place = new THREE.Vector3().fromArray(climate.wind.velocity, 3 * cell).multiplyScalar(CLOUD_DRIFT * (age - CLOUD_ARRIVES))
    .add(new THREE.Vector3().fromArray(grid.centers, 3 * cell)).normalize();
  return { place, size: size * THREE.MathUtils.smoothstep(age, 0, 0.12) * (1 - THREE.MathUtils.smoothstep(age, 0.88, 1)) };
}

/** Trees, peaks and clouds. The climate decides all of them. */
export class Scenery {
  readonly group = new THREE.Group();
  private readonly grid: Grid;
  private readonly still: boolean;
  /** Props stand on the first cells of the grid, which are an evenly spread coarser grid. */
  private propCells = DETAILS[0]!.propCells;
  private maxClouds = DETAILS[0]!.clouds;
  private readonly crowds: Readonly<Record<Prop, Crowd>>;
  private readonly clouds: Crowd;
  /** The prop on each cell and when it appeared, so only new ones pop up. */
  private readonly standing = new Map<number, { prop: Prop; born: number }>();
  private readonly uniforms = { clock: { value: 0 }, brush: { value: new THREE.Vector4(0, 0, 0, 0) } };
  private brushShown = false;

  constructor(grid: Grid, textures: CellTextures, ink: number, still: boolean) {
    this.grid = grid;
    this.still = still;
    const shared = { ...this.uniforms, liftMap: textures.uniforms.liftMap };
    const crowd = (shape: THREE.BufferGeometry, floats = false): Crowd => {
      const made = new Crowd(shape, shared, ink, floats);
      this.group.add(...made.meshes);
      return made;
    };
    this.crowds = {
      pine: crowd(pine()), tree: crowd(tree()), jungle: crowd(jungle()), acacia: crowd(acacia()),
      cactus: crowd(cactus()), bush: crowd(bush()), peak: crowd(peak()),
    };
    this.clouds = crowd(cloud(), true);
  }

  /** Sets how much to draw. Takes effect at the next update. */
  limit(propCells: number, maxClouds: number): void {
    this.propCells = propCells;
    this.maxClouds = maxClouds;
  }

  update(climate: Climate): void {
    for (const crowd of Object.values(this.crowds)) crowd.clear();
    const now = this.uniforms.clock.value;
    for (let i = 0; i < Math.min(this.propCells, this.grid.cellCount); i++) {
      const choice = propAt(this.grid, climate, i);
      if (!choice) {
        this.standing.delete(i);
        continue;
      }
      let entry = this.standing.get(i);
      if (entry?.prop !== choice.prop) {
        entry = { prop: choice.prop, born: this.still ? -10 : now + 0.25 * cellNoise(i, 5) };
        this.standing.set(i, entry);
      }
      const size = choice.size * (0.8 + 0.45 * cellNoise(i, 2));
      // A slight turn only: a cactus seen from the side hides its arms.
      this.crowds[choice.prop].add(this.grid.centers, i, size, cellNoise(i, 3) - 0.5, entry.born);
    }
    for (const crowd of Object.values(this.crowds)) crowd.commit();
    this.hangClouds(climate);
  }

  set cloudsVisible(visible: boolean) {
    for (const mesh of this.clouds.meshes) mesh.visible = visible;
  }

  /** Clouds make way for the brush, so they never hide what is being sculpted. */
  partClouds(at: readonly [number, number, number] | null): void {
    this.brushShown = at !== null;
    if (at) this.uniforms.brush.value.set(at[0], at[1], at[2], this.uniforms.brush.value.w);
  }

  animate(seconds: number): void {
    const { clock, brush } = this.uniforms;
    clock.value += seconds;
    const goal = this.brushShown ? 1 : 0;
    brush.value.w += (goal - brush.value.w) * (this.still ? 1 : 1 - Math.exp(-seconds / 0.12));
  }

  private hangClouds(climate: Climate): void {
    this.clouds.clear();
    const { velocity } = climate.wind;
    for (const { cell, size, phase } of cloudsOver(climate, this.maxClouds)) {
      const wind = [velocity[3 * cell]!, velocity[3 * cell + 1]!, velocity[3 * cell + 2]!] as const;
      this.clouds.add(this.grid.centers, cell, size, 0, phase, wind);
    }
    this.clouds.commit();
  }
}

/** Every copy of one shape: a filled mesh and, behind it, a slightly larger one in ink. */
class Crowd {
  readonly meshes: readonly [THREE.Mesh, THREE.Mesh];
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly places: number[] = [];
  private readonly looks: number[] = [];
  private readonly drifts: number[] = [];

  constructor(shape: THREE.BufferGeometry, uniforms: Record<string, THREE.IUniform>, ink: number, floats: boolean) {
    for (const name of ['position', 'normal', 'color', 'swell']) this.geometry.setAttribute(name, shape.getAttribute(name));
    this.commit();
    const paint = new THREE.MeshBasicMaterial({ vertexColors: true });
    const line = new THREE.MeshBasicMaterial({ color: ink, side: THREE.BackSide });
    plant(paint, uniforms, floats, 0);
    plant(line, uniforms, floats, INK_WIDTH);
    this.meshes = [new THREE.Mesh(this.geometry, line), new THREE.Mesh(this.geometry, paint)];
    // The shader moves every copy, so bounds worked out from the shape are wrong.
    for (const mesh of this.meshes) mesh.frustumCulled = false;
  }

  clear(): void {
    this.places.length = this.looks.length = this.drifts.length = 0;
  }

  add(
    centers: Float64Array, cell: number, size: number, twist: number, born: number,
    drift: readonly [number, number, number] = [0, 0, 0],
  ): void {
    this.places.push(centers[3 * cell]!, centers[3 * cell + 1]!, centers[3 * cell + 2]!, cell);
    this.looks.push(size, twist, born);
    this.drifts.push(...drift);
  }

  commit(): void {
    const { geometry } = this;
    geometry.dispose();
    geometry.setAttribute('place', new THREE.InstancedBufferAttribute(new Float32Array(this.places), 4));
    geometry.setAttribute('look', new THREE.InstancedBufferAttribute(new Float32Array(this.looks), 3));
    geometry.setAttribute('drift', new THREE.InstancedBufferAttribute(new Float32Array(this.drifts), 3));
    geometry.instanceCount = this.places.length / 4;
  }
}

/** Stands each copy on its cell, or floats it along the wind. */
function plant(
  material: THREE.Material, uniforms: Record<string, THREE.IUniform>, floats: boolean, swell: number,
): void {
  // Clouds swell, drift downwind and shrink again, each at its own moment.
  const stand = floats ? /* glsl */ `
      float age = fract(clock / ${CLOUD_SECONDS.toFixed(1)} + look.z);
      vec3 up = normalize(place.xyz + drift * ${CLOUD_DRIFT.toFixed(4)} * (age - ${CLOUD_ARRIVES.toFixed(2)}));
      float grown = smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(0.88, 1.0, age));
      grown *= 1.0 - brush.w * (1.0 - smoothstep(0.2, 0.42, distance(up, brush.xyz)));
      float base = 1.0 + ${CLOUD_HEIGHT.toFixed(3)};`
    : /* glsl */ `
      float age = clamp((clock - look.z) / 0.45, 0.0, 1.0) - 1.0;
      vec3 up = place.xyz;
      // Overshoots a little, so new trees pop up with a bounce.
      float grown = 1.0 + 2.7 * age * age * age + 1.7 * age * age;
      float base = 0.998 + liftOf(place.w);`;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `#include <common>
        attribute vec4 place;
        attribute vec3 look;
        attribute vec3 drift;
        attribute vec3 swell;
        uniform float clock;
        uniform vec4 brush;
        varying vec3 vUp;
        varying vec3 vFace;
        ${LOOKUP}`)
      .replace('#include <begin_vertex>', /* glsl */ `
        ${stand}
        vec3 screenRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 screenUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        float faced = max(0.0, dot(up, normalize(cameraPosition - up)));
        vec3 axis = normalize(up + ${LEAN.toFixed(2)} * faced * screenUp);
        vec3 east = normalize(screenRight - axis * dot(axis, screenRight));
        vec3 north = cross(axis, east);
        float c = cos(look.y), s = sin(look.y);
        mat3 turn = mat3(c * east + s * north, axis, s * east - c * north);
        vec3 shape = position * look.x * grown + swell * ${swell.toFixed(4)} * step(0.05, grown);
        vec3 transformed = up * base + turn * shape;
        vUp = normalMatrix * up;
        vFace = normalMatrix * (turn * normal);`);
    if (swell > 0) return;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PROP_FRAGMENT.head}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${PROP_FRAGMENT.color}`);
  };
  // Materials with different shader edits must not share a compiled program.
  material.customProgramCacheKey = () => `scenery ${floats} ${swell}`;
}

/** A steady number from 0 to 1 for a cell, so the same places always match. */
export function cellNoise(cell: number, salt: number): number {
  let h = Math.imul(cell + 1, 0x9e3779b1) ^ Math.imul(salt + 11, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

// Shapes are one unit tall, stand on the origin and point up along y.

const TRUNK: Rgb = [134, 84, 52];

function pine(): THREE.BufferGeometry {
  return join([
    [new THREE.CylinderGeometry(0.07, 0.09, 0.3, 6).translate(0, 0.1, 0), TRUNK],
    [new THREE.ConeGeometry(0.34, 0.5, 8).translate(0, 0.42, 0), [28, 118, 104]],
    [new THREE.ConeGeometry(0.26, 0.45, 8).translate(0, 0.72, 0), [40, 142, 120]],
  ]);
}

function tree(): THREE.BufferGeometry {
  return join([
    [new THREE.CylinderGeometry(0.08, 0.1, 0.4, 6).translate(0, 0.15, 0), TRUNK],
    [ball(0.36, 0, 0.62, 0), [96, 206, 78]],
  ]);
}

function jungle(): THREE.BufferGeometry {
  return join([
    [new THREE.CylinderGeometry(0.06, 0.1, 0.5, 6).translate(0, 0.2, 0), TRUNK],
    [ball(0.32, -0.12, 0.55, 0.04), [16, 150, 74]],
    [ball(0.3, 0.16, 0.7, -0.04), [32, 176, 86]],
  ]);
}

function acacia(): THREE.BufferGeometry {
  return join([
    [new THREE.CylinderGeometry(0.05, 0.08, 0.6, 6).translate(0, 0.28, 0), TRUNK],
    [ball(0.46, 0, 0, 0).scale(1, 0.38, 1).translate(0, 0.68, 0), [150, 178, 52]],
  ]);
}

function cactus(): THREE.BufferGeometry {
  const green: Rgb = [66, 170, 96];
  return join([
    [new THREE.CapsuleGeometry(0.13, 0.62, 3, 8).translate(0, 0.42, 0), green],
    [new THREE.CapsuleGeometry(0.08, 0.2, 3, 6).translate(0.27, 0.58, 0), green],
    [new THREE.CapsuleGeometry(0.08, 0.16, 3, 6).translate(-0.27, 0.46, 0), green],
    [new THREE.CapsuleGeometry(0.07, 0.4, 3, 6).rotateZ(Math.PI / 2).translate(0, 0.42, 0), green],
  ]);
}

function bush(): THREE.BufferGeometry {
  return join([[ball(0.5, 0, 0.3, 0), [126, 200, 66]], [ball(0.36, 0.42, 0.22, 0.1), [144, 214, 76]]]);
}

function peak(): THREE.BufferGeometry {
  return join([
    [new THREE.CylinderGeometry(0.21, 0.52, 0.7, 6).translate(0, 0.25, 0), [186, 158, 140]],
    [new THREE.ConeGeometry(0.245, 0.42, 6).translate(0, 0.79, 0), [255, 255, 255]],
  ], true);
}

function cloud(): THREE.BufferGeometry {
  const white: Rgb = [255, 255, 255];
  return join([
    [ball(0.62, 0, 0.1, 0), white], [ball(0.46, 0.68, 0, 0.1), white], [ball(0.44, -0.66, 0, -0.06), white],
    [ball(0.4, 0.24, 0.02, 0.5), white], [ball(0.38, -0.26, 0, -0.5), white],
  ]);
}

function ball(radius: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.SphereGeometry(radius, 10, 7).translate(x, y, z);
}

/** Merges coloured parts, noting which way each point moves to make the ink outline. */
function join(parts: readonly (readonly [THREE.BufferGeometry, Rgb])[], faceted = false): THREE.BufferGeometry {
  return mergeGeometries(parts.map(([part, rgb]) => {
    const shape = part.toNonIndexed();
    if (faceted) shape.computeVertexNormals();
    shape.deleteAttribute('uv');
    shape.computeBoundingBox();
    const middle = shape.boundingBox!.getCenter(new THREE.Vector3());
    const position = shape.getAttribute('position');
    const color = new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace);
    const colors: number[] = [], swell: number[] = [];
    const away = new THREE.Vector3();
    for (let v = 0; v < position.count; v++) {
      colors.push(color.r, color.g, color.b);
      away.fromBufferAttribute(position, v).sub(middle).normalize();
      swell.push(away.x, away.y, away.z);
    }
    shape.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    shape.setAttribute('swell', new THREE.Float32BufferAttribute(swell, 3));
    return shape;
  }));
}
