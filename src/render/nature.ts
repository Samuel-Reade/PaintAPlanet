import * as THREE from 'three';
import { RING, ringSize, type Grid } from '../sim/grid.ts';
import type { Climate } from '../sim/simulate.ts';
import { BlendedFields } from './blend.ts';
import { emptyLook, readLook, type Look } from './look.ts';
import {
  CLOUD_FRAGMENT, CLOUD_VERTEX, GROUND_FRAGMENT, GROUND_VERTEX, HALO_FRAGMENT, RIVER_FRAGMENT, RIVER_VERTEX,
} from './nature.glsl.ts';
import { noiseTile } from './noise.ts';
import { LAMP } from './toon.ts';

/** Where clouds float and where the air ends, planet radii. */
const CLOUD_RISE = 1.032;
const AIR_RISE = 1.3;
/** Time for colours and trees to cover 63% of the way to a new climate, seconds. */
const GROW_SECONDS = 0.16;
/** How much of its height land takes from the land around it. */
const SMOOTHING = 0.6;
/** Time for clouds to make way for the brush, seconds. */
const PART_SECONDS = 0.12;

/**
 * The planet as it might look from space. Shaders draw it for every pixel, from
 * the same numbers as the maps: heights, water, biomes, rain and wind. Only
 * texture finer than a cell is made up.
 */
export class Nature {
  readonly group = new THREE.Group();
  /** Rivers of the simulation and rivers drawn by hand. Their shapes come from the globe. */
  readonly rivers: readonly [THREE.Mesh, THREE.Mesh];
  private readonly grid: Grid;
  private readonly still: boolean;
  private readonly now: Look;
  private readonly goal: Look;
  private readonly wind: Float32Array;
  private readonly fields: BlendedFields;
  private readonly clouds: THREE.Mesh;
  private readonly uniforms;
  private lastClimate: Climate | undefined;
  private growing = false;
  private isFresh = true;
  private brushShown = false;

  constructor(grid: Grid, still: boolean) {
    this.grid = grid;
    this.still = still;
    this.now = emptyLook(grid.cellCount);
    this.goal = { ...emptyLook(grid.cellCount), shape: this.now.shape };
    this.wind = new Float32Array(3 * grid.cellCount);
    this.fields = new BlendedFields(grid, { ...this.now, wind: this.wind });
    const { maps } = this.fields;
    this.uniforms = {
      groundMap: { value: maps.ground }, coverMap: { value: maps.cover }, shapeMap: { value: maps.shape }, windMap: { value: maps.wind },
      noiseMap: { value: noiseTile() }, clock: { value: 40 }, sun: { value: new THREE.Vector3() },
      brush: { value: new THREE.Vector4() }, cloudy: { value: 1 },
    };
    const { uniforms } = this;
    const material = (vertexShader: string, fragmentShader: string, more: THREE.ShaderMaterialParameters = {}): THREE.ShaderMaterial => (
      new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, ...more })
    );
    const sphere = sphereGeometry(grid);
    const ground = new THREE.Mesh(sphere, material(GROUND_VERTEX, GROUND_FRAGMENT));
    this.clouds = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 40), material(CLOUD_VERTEX, CLOUD_FRAGMENT, {
      transparent: true, depthWrite: false, defines: { RISE: CLOUD_RISE.toFixed(4) },
    }));
    const halo = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 24), material(CLOUD_VERTEX, HALO_FRAGMENT, {
      transparent: true, depthWrite: false, side: THREE.BackSide, blending: THREE.AdditiveBlending, defines: { RISE: AIR_RISE.toFixed(4) },
    }));
    const water = material(RIVER_VERTEX, RIVER_FRAGMENT, { transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.rivers = [new THREE.Mesh(new THREE.BufferGeometry(), water), new THREE.Mesh(new THREE.BufferGeometry(), water)];
    halo.renderOrder = -1;
    this.clouds.renderOrder = 1;
    this.group.add(halo, ground, ...this.rivers, this.clouds);
    // The shaders move vertices, so bounds worked out from geometry are wrong.
    for (const mesh of this.group.children) mesh.frustumCulled = false;
  }

  set cloudsVisible(visible: boolean) {
    this.uniforms.cloudy.value = visible ? 1 : 0;
    this.clouds.visible = visible;
  }

  /** Clouds make way for the brush, so they never hide what is being sculpted. */
  partClouds(at: readonly [number, number, number] | null): void {
    this.brushShown = at !== null;
    const { value } = this.uniforms.brush;
    if (at) value.set(at[0], at[1], at[2], value.w);
  }

  /** Takes in new ground or a new climate. */
  update(climate: Climate | undefined, heightM: Float32Array, paint: Uint8Array): void {
    readLook(this.grid, climate, heightM, paint, this.goal);
    this.fields.changed('shape');
    this.growing = true;
    if (!climate || climate === this.lastClimate) return;
    this.lastClimate = climate;
    this.wind.set(climate.wind.velocity);
    this.fields.changed('wind');
  }

  /** The drawn heights have moved, planet radii. */
  raise(lift: Float32Array): void {
    const { shape } = this.now, { neighbors, cellCount } = this.grid;
    for (let i = 0; i < cellCount; i++) {
      let around = 0;
      const sides = ringSize(neighbors, i);
      for (let k = 0; k < sides; k++) around += lift[neighbors[RING * i + k]!]!;
      // Water stays level. Land is smoothed, or a brush leaves walls instead of slopes.
      shape[4 * i] = shape[4 * i + 1]! < 0 ? lift[i]! : lift[i]! * (1 - SMOOTHING) + (around / sides) * SMOOTHING;
    }
    this.fields.changed('shape');
  }

  /** The graphics chip has lost the maps. */
  restore(): void {
    this.fields.changed('ground', 'cover', 'shape', 'wind');
  }

  /** Call before every frame. The light stays with the viewer, as it does in the other views. */
  prepare(renderer: THREE.WebGLRenderer, camera: THREE.Camera, seconds: number): void {
    const { clock, brush, sun } = this.uniforms;
    if (!this.still) clock.value += seconds;
    brush.value.w += (Number(this.brushShown) - brush.value.w) * (this.still ? 1 : 1 - Math.exp(-seconds / PART_SECONDS));
    sun.value.copy(LAMP).applyQuaternion(camera.quaternion);
    if (this.growing) this.grow(this.isFresh ? 1 : 1 - Math.exp(-seconds / GROW_SECONDS));
    this.fields.refresh(renderer);
  }

  private grow(share: number): void {
    let furthest = 0;
    for (const name of ['ground', 'cover'] as const) {
      const now = this.now[name], goal = this.goal[name];
      for (let i = 0; i < now.length; i++) {
        const gap = goal[i]! - now[i]!;
        if (gap === 0) continue;
        furthest = Math.max(furthest, Math.abs(gap));
        now[i] = now[i]! + gap * share;
      }
    }
    if (furthest < 0.004 || share === 1) {
      for (const name of ['ground', 'cover'] as const) this.now[name].set(this.goal[name]);
      this.growing = false;
    }
    this.isFresh = false;
    this.fields.changed('ground', 'cover');
  }
}

/** A corner at every cell and at every place where three cells meet. */
function sphereGeometry(grid: Grid): THREE.BufferGeometry {
  const { cellCount, centers, corners, cellCorners, neighbors } = grid;
  const position = new Float32Array(centers.length + corners.length), index: number[] = [];
  position.set(centers);
  position.set(corners, centers.length);
  for (let i = 0; i < cellCount; i++) {
    const sides = ringSize(neighbors, i);
    for (let k = 0; k < sides; k++) {
      index.push(i, cellCount + cellCorners[RING * i + k]!, cellCount + cellCorners[RING * i + ((k + 1) % sides)]!);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}
