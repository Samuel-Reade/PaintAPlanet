import * as THREE from 'three';
import { RING, type Grid } from '../sim/grid.ts';
import { TOON_FRAGMENT } from './toon.ts';

const WIDTH = 256;

/**
 * Per-cell heights and colours as small textures the shaders look up by cell
 * number. The mesh itself never changes, so a brush stroke uploads one texture
 * of about 160 KB.
 */
export class CellTextures {
  /** Height above the unit sphere, in planet radii. */
  readonly lift: Float32Array;
  /** Colours being faded from and to, RGBA bytes. */
  readonly fromColor: Uint8Array;
  readonly toColor: Uint8Array;
  /** Shared by every material that uses these textures. */
  readonly uniforms: {
    readonly liftMap: { readonly value: THREE.DataTexture };
    readonly fromColorMap: { readonly value: THREE.DataTexture };
    readonly toColorMap: { readonly value: THREE.DataTexture };
    readonly fade: { value: number };
    /** Where each cell is, and the cells around it. These never change. */
    readonly centerMap: { readonly value: THREE.DataTexture };
    readonly ringMap: { readonly value: THREE.DataTexture };
  };

  constructor(grid: Grid) {
    const { cellCount } = grid;
    const height = Math.ceil(cellCount / WIDTH);
    const centers = new Float32Array(4 * WIDTH * height);
    const rings = new Float32Array(RING * WIDTH * height);
    for (let i = 0; i < cellCount; i++) {
      centers.set(grid.centers.subarray(3 * i, 3 * i + 3), 4 * i);
      for (let k = 0; k < RING; k++) {
        const neighbor = grid.neighbors[RING * i + k]!;
        // Twelve cells have only five neighbours; the cell itself fills the gap.
        rings[RING * i + k] = neighbor < 0 ? i : neighbor;
      }
    }
    this.lift = new Float32Array(WIDTH * height);
    this.fromColor = new Uint8Array(4 * WIDTH * height);
    this.toColor = new Uint8Array(4 * WIDTH * height);
    this.uniforms = {
      liftMap: { value: new THREE.DataTexture(this.lift, WIDTH, height, THREE.RedFormat, THREE.FloatType) },
      fromColorMap: { value: new THREE.DataTexture(this.fromColor, WIDTH, height) },
      toColorMap: { value: new THREE.DataTexture(this.toColor, WIDTH, height) },
      fade: { value: 1 },
      centerMap: { value: new THREE.DataTexture(centers, WIDTH, height, THREE.RGBAFormat, THREE.FloatType) },
      ringMap: { value: new THREE.DataTexture(rings, RING * WIDTH, height, THREE.RedFormat, THREE.FloatType) },
    };
    this.uniforms.centerMap.value.needsUpdate = true;
    this.uniforms.ringMap.value.needsUpdate = true;
    this.liftChanged();
    this.colorsChanged();
  }

  liftChanged(): void {
    this.uniforms.liftMap.value.needsUpdate = true;
  }

  colorsChanged(): void {
    this.uniforms.fromColorMap.value.needsUpdate = true;
    this.uniforms.toColorMap.value.needsUpdate = true;
  }

  /** Makes whatever is on screen now the start of a new fade. */
  restartFade(): void {
    const { fade } = this.uniforms;
    for (let k = 0; k < this.fromColor.length; k++) {
      this.fromColor[k] = Math.round(this.fromColor[k]! + (this.toColor[k]! - this.fromColor[k]!) * fade.value);
    }
    fade.value = 0;
  }
}

/** GLSL helpers for reading the textures above. */
export const LOOKUP = /* glsl */ `
  uniform highp sampler2D liftMap;
  ivec2 cellTexel(float cell) {
    int i = int(cell + 0.5);
    return ivec2(i % ${WIDTH}, i / ${WIDTH});
  }
  float liftOf(float cell) { return texelFetch(liftMap, cellTexel(cell), 0).r; }
`;

/** Slopes are shaded this many times steeper than they are drawn. */
const RELIEF = 1.2;

/** Which way a cell leans and how steeply, from the heights around it. */
const TILT = /* glsl */ `
  uniform highp sampler2D centerMap;
  uniform highp sampler2D ringMap;
  vec3 tiltOf(float cell) {
    ivec2 texel = cellTexel(cell);
    vec3 center = texelFetch(centerMap, texel, 0).xyz;
    float lift = liftOf(cell);
    vec3 uphill = vec3(0.0);
    for (int k = 0; k < ${RING}; k++) {
      float other = texelFetch(ringMap, ivec2(${RING} * texel.x + k, texel.y), 0).r;
      vec3 way = texelFetch(centerMap, cellTexel(other), 0).xyz - center;
      uphill += (liftOf(other) - lift) * way / max(dot(way, way), 1e-9);
    }
    return uphill * -${(2 * RELIEF / RING).toFixed(4)};
  }
`;

/**
 * Terrain vertices carry three cells: the one they belong to, then the others
 * that meet there. Height is the average; colour comes from the first.
 */
export function drapeTerrain(material: THREE.Material, textures: CellTextures): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, textures.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `#include <common>
        attribute vec3 cells;
        varying vec3 vPaint;
        varying vec3 vUp;
        varying vec3 vTilt;
        uniform sampler2D fromColorMap;
        uniform sampler2D toColorMap;
        uniform float fade;
        ${LOOKUP}
        ${TILT}
        vec3 toLinear(vec3 c) {
          return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
        }`)
      .replace('#include <begin_vertex>', /* glsl */ `
        vec3 transformed = position * (1.0 + (liftOf(cells.x) + liftOf(cells.y) + liftOf(cells.z)) / 3.0);
        ivec2 texel = cellTexel(cells.x);
        vPaint = toLinear(mix(texelFetch(fromColorMap, texel, 0).rgb, texelFetch(toColorMap, texel, 0).rgb, fade));
        vUp = normalMatrix * position;
        vTilt = normalMatrix * tiltOf(cells.x);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${TOON_FRAGMENT.head}`)
      .replace('#include <color_fragment>', TOON_FRAGMENT.color);
  };
}

/** The terrain's own shape, slightly larger. Drawn inside out, only its rim shows. */
export function drapeOutline(material: THREE.Material, textures: CellTextures, gap: number): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { liftMap: textures.uniforms.liftMap });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `#include <common>
        attribute vec3 cells;
        ${LOOKUP}`)
      .replace('#include <begin_vertex>', /* glsl */ `
        float lift = (liftOf(cells.x) + liftOf(cells.y) + liftOf(cells.z)) / 3.0;
        vec3 transformed = position * (1.0 + ${gap.toFixed(4)} + lift);`);
  };
}

/** Ribbon vertices blend up to four cells, plus a small gap above the ground. */
export function drapeRibbon(material: THREE.Material, textures: CellTextures, gap: number, nearOnly = false): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { liftMap: textures.uniforms.liftMap });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `#include <common>
        attribute vec4 cells;
        attribute vec4 weights;
        varying float vNear;
        ${LOOKUP}`)
      .replace('#include <begin_vertex>', /* glsl */ `
        vec4 lifts = vec4(liftOf(cells.x), liftOf(cells.y), liftOf(cells.z), liftOf(cells.w));
        vec3 transformed = position * (1.0 + ${gap.toFixed(4)} + dot(lifts, weights));
        vNear = -dot(normalize(normalMatrix * position), normalize((modelViewMatrix * vec4(transformed, 1.0)).xyz));`);
    if (!nearOnly) return;
    // Seen edge-on at the rim, arrows are only specks.
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vNear;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= smoothstep(0.22, 0.42, vNear);');
  };
}
