import * as THREE from 'three';
import type { Grid } from '../sim/grid.ts';

/** The fields a map can hold, and how many numbers each has per cell. */
export type FieldName = 'ground' | 'cover' | 'shape' | 'wind';
const PARTS: Readonly<Record<FieldName, 3 | 4>> = { ground: 4, cover: 4, shape: 4, wind: 3 };

/**
 * Turns numbers per cell into cube maps, so a shader can ask for the value in any
 * direction and gets a blend of the cells around it. The graphics chip draws the
 * maps, from the middle of a sphere whose corners are the cells.
 */
export class BlendedFields {
  readonly maps: Readonly<Record<FieldName, THREE.CubeTexture>>;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly passes: Readonly<Record<FieldName, { scene: THREE.Scene; eye: THREE.CubeCamera }>>;
  private readonly stale = new Set<FieldName>();

  constructor(grid: Grid, values: Readonly<Record<FieldName, Float32Array>>) {
    const { geometry } = this;
    geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(grid.centers), 3));
    geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(grid.cornerCells), 1));
    // About three texels from one cell to the next.
    const size = 2 ** Math.round(Math.log2(Math.sqrt(grid.cellCount) * 1.25));
    const make = (name: FieldName): { scene: THREE.Scene; eye: THREE.CubeCamera } => {
      const parts = PARTS[name];
      geometry.setAttribute(name, new THREE.BufferAttribute(values[name], parts).setUsage(THREE.DynamicDrawUsage));
      const material = new THREE.ShaderMaterial({
        side: THREE.DoubleSide, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
        vertexShader: `attribute vec${parts} ${name}; varying vec${parts} v;
          void main() { v = ${name}; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `varying vec${parts} v; void main() { gl_FragColor = ${parts === 4 ? 'v' : 'vec4(v, 1.0)'}; }`,
      });
      const mesh = new THREE.Mesh(geometry, material), scene = new THREE.Scene();
      mesh.frustumCulled = false;
      scene.add(mesh);
      const target = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false });
      return { scene, eye: new THREE.CubeCamera(0.1, 2, target) };
    };
    this.passes = { ground: make('ground'), cover: make('cover'), shape: make('shape'), wind: make('wind') };
    const map = (name: FieldName): THREE.CubeTexture => this.passes[name].eye.renderTarget.texture;
    this.maps = { ground: map('ground'), cover: map('cover'), shape: map('shape'), wind: map('wind') };
  }

  /** The numbers have changed, so the maps have to be drawn again. */
  changed(...names: readonly FieldName[]): void {
    for (const name of names) {
      this.stale.add(name);
      this.geometry.getAttribute(name).needsUpdate = true;
    }
  }

  /** Draws the maps that are out of date. */
  refresh(renderer: THREE.WebGLRenderer): void {
    for (const name of this.stale) this.passes[name].eye.update(renderer, this.passes[name].scene);
    this.stale.clear();
  }
}
