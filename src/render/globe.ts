import * as THREE from 'three';
import { BIOME } from '../sim/biomes.ts';
import { findReaches, type Reach } from '../sim/course.ts';
import { isSeaPaint, UNPAINTED, type Drawing } from '../sim/drawing.ts';
import { nearestCell, RING, ringSize, type Grid } from '../sim/grid.ts';
import { LAKE } from '../sim/hydrology.ts';
import type { Climate } from '../sim/simulate.ts';
import { CellTextures, drapeOutline, drapeRibbon, drapeTerrain } from './cellTextures.ts';
import { DETAILS, type Detail } from './detail.ts';
import { Orbit } from './orbit.ts';
import { Nature } from './nature.ts';
import { OPENING_LAYER, paintCell, type Layer } from './palette.ts';
import { surfGeometry, windGeometry } from './ribbons.ts';
import { drapeRiver, drawnGeometry, riverGeometry } from './rivers.ts';
import { sky } from './sky.ts';

/** Heights are drawn this many times taller than true scale. */
const EXAGGERATION = 125;
const RADIUS_M = 6_371_000;
/** Time for the ground to cover 63% of the way to its new height, seconds. */
const RISE_SECONDS = 0.07;
const FADE_SECONDS = 0.35;
/** Colour changes arrive many times a second while sculpting. */
const LIVE_FADE_SECONDS = 0.12;
const VIEW_ANGLE = 32;
const CURSOR_POINTS = 72;
/** Extra pixels cost much and show little beyond this many per CSS pixel. */
const MOST_PIXELS = 2;
/** Coarser than this, outlines break up. */
const FEWEST_PIXELS = 0.6;
/** Matches --night in style.css. */
const SKY = 0x232a55;
/** Behind the natural view, where the air has to glow against the dark. */
const DEEP_SKY = 0x0a0e22;
const INK = 0x141833;
/** How solid wind arrows are. On the natural view the clouds show the wind too. */
const ARROWS = { onMaps: 0.6, onNature: 0.26 } as const;

export interface GlobeOptions {
  /** Fade colours, but move and grow nothing, for visitors who ask for less motion. */
  readonly reducedMotion: boolean;
}

/**
 * The planet, drawn in one of two ways. Maps are a cartoon globe: one flat colour
 * per cell in banded light, inside an ink outline. The natural view is in nature.ts.
 */
export class Globe {
  readonly orbit: Orbit;
  private readonly grid: Grid;
  private readonly canvas: HTMLCanvasElement;
  private readonly options: GlobeOptions;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(VIEW_ANGLE, 1, 0.1, 20);
  private readonly textures: CellTextures;
  /** Rivers the simulation finds, and rivers drawn by hand. */
  private readonly rivers: RiverMeshes;
  private readonly drawnRivers: RiverMeshes;
  private readonly flowClock = { value: 0 };
  private readonly surf: THREE.Mesh;
  private readonly wind: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  /** Everything that only the maps show. */
  private readonly cartoon = new THREE.Group();
  /** Made when the natural view is first opened. */
  private nature: Nature | undefined;
  /** Whether the graphics chip has taken in the natural view, which can take most of a second. */
  private natureReady = false;
  private cloudsWanted = true;
  private readonly cursor: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  /** A wider dark ring under the brush outline, so it shows on any colour. */
  private readonly cursorInk: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  /** Height above sea level of every cell, m, including unfinished strokes. */
  private readonly heightM: Float32Array;
  /** What the visitor drew on every cell, including unfinished strokes. */
  private readonly paintOn: Uint8Array;
  /** Where each cell's drawn height is heading, in planet radii. */
  private readonly targetLift: Float32Array;
  private hasTerrain = false;
  private rising = false;
  private fadeSeconds = FADE_SECONDS;
  private climate: Climate | undefined;
  /** Rivers the visitor drew, including one in progress. */
  private drawing: Drawing | undefined;
  private reaches: readonly Reach[] = [];
  private layer = OPENING_LAYER;
  private windWanted = true;
  /** Pixels at the bottom of the canvas that the brush tray covers. */
  private covered = 0;

  constructor(canvas: HTMLCanvasElement, grid: Grid, options: GlobeOptions) {
    this.canvas = canvas;
    this.grid = grid;
    this.options = options;
    this.heightM = new Float32Array(grid.cellCount);
    this.paintOn = new Uint8Array(grid.cellCount).fill(UNPAINTED);
    this.targetLift = new Float32Array(grid.cellCount);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.scene.background = new THREE.Color(SKY);
    this.orbit = new Orbit(this.camera);
    this.orbit.coasts = !options.reducedMotion;

    this.scene.add(this.camera);

    this.textures = new CellTextures(grid);
    const ground = new THREE.MeshBasicMaterial();
    const ink = new THREE.MeshBasicMaterial({ color: INK, side: THREE.BackSide, depthWrite: false });
    const water = new THREE.MeshBasicMaterial({ color: 0x40b8e8, side: THREE.DoubleSide });
    const bank = new THREE.MeshBasicMaterial({ color: 0x1d5f9c, side: THREE.DoubleSide });
    const air = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: ARROWS.onMaps, side: THREE.DoubleSide });
    drapeTerrain(ground, this.textures);
    drapeOutline(ink, this.textures, 0.011);
    drapeRiver(water, this.textures, 'water', this.flowClock);
    drapeRiver(bank, this.textures, 'bank', this.flowClock);
    const foam = new THREE.MeshBasicMaterial({ color: 0xe4fbff, side: THREE.DoubleSide });
    drapeRibbon(foam, this.textures, 0.0014);
    drapeRibbon(air, this.textures, 0.055, true);
    this.surf = new THREE.Mesh(new THREE.BufferGeometry(), foam);
    const riverMeshes = (): RiverMeshes => ({
      water: new THREE.Mesh(new THREE.BufferGeometry(), water), banks: new THREE.Mesh(new THREE.BufferGeometry(), bank),
    });
    this.rivers = riverMeshes();
    this.drawnRivers = riverMeshes();
    this.wind = new THREE.Mesh(new THREE.BufferGeometry(), air);
    const ring = (order: number): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> => {
      const mesh = new THREE.Mesh(
        new THREE.BufferGeometry(),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.95, depthTest: false, side: THREE.DoubleSide }),
      );
      mesh.visible = false;
      mesh.renderOrder = order;
      return mesh;
    };
    this.cursorInk = ring(1);
    this.cursorInk.material.color.set(INK);
    this.cursor = ring(2);
    const terrain = terrainGeometry(grid);
    const outline = new THREE.Mesh(terrain, ink);
    // Drawn first and then painted over, so it only shows around the planet.
    outline.renderOrder = -1;
    const { stars, rings } = sky();
    this.cartoon.add(
      ...rings, outline, new THREE.Mesh(terrain, ground), this.surf,
      this.rivers.banks, this.drawnRivers.banks, this.rivers.water, this.drawnRivers.water,
    );
    this.scene.add(stars, this.cartoon, this.wind, this.cursorInk, this.cursor);
    // The shaders move vertices, so bounds worked out from geometry are wrong.
    this.scene.traverse((object) => { object.frustumCulled = false; });
    canvas.addEventListener('webglcontextrestored', () => this.nature?.restore());

    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.detail = DETAILS[0]!;
  }

  /** How finely to draw. The ground and its climate do not depend on it. */
  set detail({ sharpness }: Detail) {
    const pixels = Math.min(MOST_PIXELS, window.devicePixelRatio) * sharpness;
    this.renderer.setPixelRatio(Math.max(FEWEST_PIXELS, pixels));
  }

  /** Whether the planet is drawn as it might look from space, not as a map. */
  get isNatural(): boolean {
    return this.layer === 'natural' && this.natureReady;
  }

  /** Height of the part of the canvas the planet is centred in, CSS pixels. */
  get viewHeight(): number {
    return Math.max(1, this.canvas.clientHeight - this.covered);
  }

  set coveredPixels(pixels: number) {
    this.covered = pixels;
    this.resize();
  }

  set cloudsVisible(visible: boolean) {
    this.cloudsWanted = visible;
    if (this.nature) this.nature.cloudsVisible = visible;
  }

  set windVisible(visible: boolean) {
    this.windWanted = visible;
    this.wind.visible = visible || this.layer === 'wind';
  }

  /** Shows new ground straight away, keeping the last known climate. */
  setTerrain(elevationM: Float32Array, seaLevelM: number, drawing: Drawing): void {
    const { climate, textures } = this, { paint } = drawing;
    const hadRivers = this.reaches.length > 0;
    let repaint = false;
    for (let i = 0; i < this.grid.cellCount; i++) {
      const height = Math.fround(elevationM[i]! - seaLevelM), isPainted = paint[i] !== this.paintOn[i];
      if (height === this.heightM[i] && !isPainted && this.hasTerrain) continue;
      this.heightM[i] = height;
      this.paintOn[i] = paint[i]!;
      this.targetLift[i] = this.liftOf(i);
      if (climate && !climate.ocean[i] && !isPainted && height >= 0 && this.layer !== 'height') continue;
      // Sea tint shows depth, drawn land its biome, and other fresh land shows as bare ground.
      this.paint(i, textures.fromColor);
      this.paint(i, textures.toColor);
      repaint = true;
    }
    if (!this.hasTerrain) textures.lift.set(this.targetLift);
    this.hasTerrain = true;
    this.rising = true;
    if (repaint) textures.colorsChanged();
    this.drawing = drawing;
    this.showNature();
    // A river has to follow the pointer like ink, so it does not wait for the climate.
    if (hadRivers || drawing.rivers.length > 0) this.traceRivers();
  }

  /** Shows a new climate for the ground already on display. */
  setClimate(climate: Climate, live: boolean): void {
    this.climate = climate;
    for (let i = 0; i < this.grid.cellCount; i++) this.targetLift[i] = this.liftOf(i);
    this.rising = true;
    this.fadeSeconds = live ? LIVE_FADE_SECONDS : FADE_SECONDS;
    this.repaint();
    this.traceRivers();
    layRivers(this.rivers, riverGeometry(this.grid, climate, this.reaches));
    this.shareRivers();
    replaceGeometry(this.surf, surfGeometry(this.grid, climate));
    replaceGeometry(this.wind, windGeometry(this.grid, climate));
    this.showNature();
  }

  setLayer(layer: Layer): void {
    this.layer = layer;
    if (layer === 'natural' && !this.nature) this.prepareNature();
    this.dress();
    this.windVisible = this.windWanted;
    this.repaint();
  }

  /**
   * The unit vector under a screen position, or null over the background. With a
   * ceiling, in planet radii, it looks through any ground that rises above it.
   */
  pick(clientX: number, clientY: number, ceiling = Infinity): [number, number, number] | null {
    const box = this.canvas.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2,
    );
    const caster = new THREE.Raycaster();
    caster.setFromCamera(pointer, this.camera);
    const sphere = new THREE.Sphere(new THREE.Vector3(), 1);
    const hit = new THREE.Vector3();
    if (!caster.ray.intersectSphere(sphere, hit)) return null;
    // Raised ground meets the ray earlier. A few rounds settle on it.
    let cell = 0;
    for (let round = 0; round < 4; round++) {
      hit.normalize();
      cell = nearestCell(this.grid, hit.x, hit.y, hit.z, cell);
      sphere.radius = Math.max(0.9, 1 + Math.min(ceiling, this.textures.lift[cell]!));
      if (!caster.ray.intersectSphere(sphere, hit)) break;
    }
    hit.normalize();
    return [hit.x, hit.y, hit.z];
  }

  /** How high the ground at a place is drawn once it has stopped moving, planet radii. */
  liftAt(at: readonly [number, number, number]): number {
    return this.targetLift[nearestCell(this.grid, ...at)]!;
  }

  /** Where a place appears on screen, CSS pixels, and whether it faces the camera. */
  locate(at: readonly [number, number, number]): { x: number; y: number; visible: boolean } {
    const { camera, canvas } = this;
    const cell = nearestCell(this.grid, ...at);
    const spot = new THREE.Vector3(...at).multiplyScalar(1 + this.textures.lift[cell]!);
    // Ground is in sight if it lies on the camera's side of the horizon.
    const visible = spot.dot(camera.position) > 1;
    camera.updateMatrixWorld();
    spot.project(camera);
    const { clientWidth, clientHeight } = canvas;
    return { x: ((spot.x + 1) / 2) * clientWidth, y: ((1 - spot.y) / 2) * clientHeight, visible };
  }

  /** Draws the brush outline around a place, or hides it. */
  setCursor(at: readonly [number, number, number] | null, radiusKm = 0, color = 0xffffff): void {
    this.cursor.visible = this.cursorInk.visible = at !== null;
    this.nature?.partClouds(at);
    if (!at) return;
    this.cursor.material.color.set(color);
    const reach = (radiusKm * 1000) / RADIUS_M;
    replaceGeometry(this.cursor, this.ringGeometry(at, reach, 0.004));
    replaceGeometry(this.cursorInk, this.ringGeometry(at, reach, 0.0085));
  }

  /** Advances animation and draws one frame. */
  render(seconds: number): void {
    this.orbit.update(seconds);
    this.rise(seconds);
    if (!this.options.reducedMotion) this.flowClock.value += seconds;
    const { fade } = this.textures.uniforms;
    if (fade.value < 1) {
      fade.value = Math.min(1, fade.value + seconds / this.fadeSeconds);
    }
    if (this.isNatural) this.nature?.prepare(this.renderer, this.camera, seconds);
    this.renderer.render(this.scene, this.camera);
  }

  /** The biomes map stays on screen until everything is ready. */
  private prepareNature(): void {
    const nature = this.nature = new Nature(this.grid, this.options.reducedMotion);
    nature.cloudsVisible = this.cloudsWanted;
    this.shareRivers();
    void this.renderer.compileAsync(nature.group, this.camera, this.scene).then(() => {
      this.scene.add(nature.group);
      this.natureReady = true;
      this.dress();
    });
  }

  /** Shows the map or the natural view, whichever is chosen. */
  private dress(): void {
    const { isNatural } = this;
    if (this.nature) this.nature.group.visible = isNatural;
    this.cartoon.visible = !isNatural;
    this.wind.material.opacity = isNatural ? ARROWS.onNature : ARROWS.onMaps;
    (this.scene.background as THREE.Color).set(isNatural ? DEEP_SKY : SKY);
    this.showNature();
    // Heights may have moved while the map was on display.
    if (isNatural) this.nature?.raise(this.textures.lift);
  }

  /** Brings the natural view up to date, if it is on display. */
  private showNature(): void {
    if (this.isNatural) this.nature?.update(this.climate, this.heightM, this.paintOn);
  }

  private shareRivers(): void {
    if (!this.nature) return;
    const [found, drawn] = this.nature.rivers;
    found.geometry = this.rivers.water.geometry;
    drawn.geometry = this.drawnRivers.water.geometry;
  }

  private rise(seconds: number): void {
    if (!this.rising) return;
    const { lift } = this.textures;
    const share = this.options.reducedMotion ? 1 : 1 - Math.exp(-seconds / RISE_SECONDS);
    let furthest = 0;
    for (let i = 0; i < this.targetLift.length; i++) {
      const gap = this.targetLift[i]! - lift[i]!;
      if (gap === 0) continue;
      furthest = Math.max(furthest, Math.abs(gap));
      lift[i] = lift[i]! + gap * share;
    }
    if (furthest < 1e-5) {
      lift.set(this.targetLift);
      this.rising = false;
    }
    this.textures.liftChanged();
    if (this.isNatural) this.nature?.raise(lift);
  }

  /** Drawn height: the water surface where there is water, else the ground. */
  private liftOf(cell: number): number {
    const { climate } = this;
    let height = this.heightM[cell]!;
    if (!climate || climate.ocean[cell] || isSeaPaint(this.paintOn[cell]!)) {
      height = Math.max(0, height);
    } else if (this.paintOn[cell] === BIOME.lake) {
      // Flat, however bumpy the ground was. A lake just drawn has no level yet.
      if (climate.biome[cell] === BIOME.lake) height = climate.hydrology.surfaceM[cell]!;
    } else {
      const { lake, surfaceM } = climate.hydrology;
      if (lake[cell] === LAKE.open || lake[cell] === LAKE.closed) height = Math.max(height, surfaceM[cell]!);
    }
    return (height / RADIUS_M) * EXAGGERATION;
  }

  /** Finds the parts of the drawn rivers that show, and draws them. */
  private traceRivers(): void {
    const { grid, climate, drawing, heightM, paintOn } = this;
    if (!climate) return;
    // Low ground is dry where a living climate finds no way in for the sea.
    const isWater = (cell: number): boolean =>
      paintOn[cell] === BIOME.lake || (heightM[cell]! < 0 && (!climate.living || climate.ocean[cell] === 1));
    this.reaches = drawing ? findReaches(grid, drawing, isWater) : [];
    layRivers(this.drawnRivers, drawnGeometry(grid, climate, this.reaches));
    this.shareRivers();
  }

  private repaint(): void {
    const { textures } = this;
    textures.restartFade();
    for (let i = 0; i < this.grid.cellCount; i++) this.paint(i, textures.toColor);
    textures.colorsChanged();
  }

  private paint(cell: number, out: Uint8Array): void {
    paintCell(this.climate, this.layer, cell, this.heightM[cell]!, out, 4 * cell, this.paintOn[cell]);
  }

  private ringGeometry(at: readonly [number, number, number], reach: number, thickness: number): THREE.BufferGeometry {
    const center = new THREE.Vector3(...at);
    const side = new THREE.Vector3(0, 1, 0).cross(center);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    const up = new THREE.Vector3().crossVectors(center, side);
    const width = thickness * (this.camera.position.length() - 1) / 3.3;
    const points: number[] = [];
    const p = new THREE.Vector3();
    let cell = nearestCell(this.grid, ...at);
    for (let n = 0; n <= CURSOR_POINTS; n++) {
      const angle = (n / CURSOR_POINTS) * 2 * Math.PI;
      for (const r of [reach - width, reach + width]) {
        p.copy(center).multiplyScalar(Math.cos(r))
          .addScaledVector(side, Math.sin(r) * Math.cos(angle))
          .addScaledVector(up, Math.sin(r) * Math.sin(angle));
        cell = nearestCell(this.grid, p.x, p.y, p.z, cell);
        p.multiplyScalar(1.002 + this.textures.lift[cell]!);
        points.push(p.x, p.y, p.z);
      }
    }
    const index: number[] = [];
    for (let n = 0; n < CURSOR_POINTS; n++) index.push(2 * n, 2 * n + 1, 2 * n + 2, 2 * n + 1, 2 * n + 3, 2 * n + 2);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    geometry.setIndex(index);
    return geometry;
  }

  private resize(): void {
    const { clientWidth, clientHeight } = this.canvas;
    if (clientWidth === 0 || clientHeight === 0) return;
    this.renderer.setSize(clientWidth, clientHeight, false);
    const { camera, viewHeight } = this;
    // Widen the view on tall screens so the whole planet still fits.
    camera.fov = VIEW_ANGLE * Math.min(1.9, Math.max(1, viewHeight / clientWidth));
    camera.aspect = clientWidth / viewHeight;
    // Centre the planet above the tray, but draw the sky behind it too.
    camera.setViewOffset(clientWidth, viewHeight, 0, 0, clientWidth, clientHeight);
  }
}

/** Water, and the same ribbons below it, darker and a little wider. */
interface RiverMeshes {
  readonly water: THREE.Mesh;
  readonly banks: THREE.Mesh;
}

function layRivers({ water, banks }: RiverMeshes, geometry: THREE.BufferGeometry): void {
  replaceGeometry(water, geometry);
  banks.geometry = geometry;
}

function replaceGeometry(mesh: THREE.Mesh, geometry: THREE.BufferGeometry): void {
  mesh.geometry.dispose();
  mesh.geometry = geometry;
}

/** Seven vertices per cell, so every cell can have its own flat colour. */
function terrainGeometry(grid: Grid): THREE.BufferGeometry {
  const perCell = RING + 1;
  const position = new Float32Array(3 * perCell * grid.cellCount);
  const cells = new Float32Array(3 * perCell * grid.cellCount);
  const index: number[] = [];
  for (let i = 0; i < grid.cellCount; i++) {
    const first = perCell * i;
    const sides = ringSize(grid.neighbors, i);
    position.set(grid.centers.subarray(3 * i, 3 * i + 3), 3 * first);
    cells.set([i, i, i], 3 * first);
    for (let k = 0; k < sides; k++) {
      const vertex = first + 1 + k;
      const corner = grid.cellCorners[RING * i + k]!;
      const others = grid.cornerCells.subarray(3 * corner, 3 * corner + 3).filter((cell) => cell !== i);
      position.set(grid.corners.subarray(3 * corner, 3 * corner + 3), 3 * vertex);
      cells.set([i, others[0]!, others[1]!], 3 * vertex);
      index.push(first, vertex, first + 1 + ((k + 1) % sides));
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('cells', new THREE.BufferAttribute(cells, 3));
  geometry.setIndex(index);
  return geometry;
}
