import * as THREE from 'three';
import { RING, ringSize, type Grid } from '../sim/grid.ts';
import { LAKE } from '../sim/hydrology.ts';
import type { Climate } from '../sim/simulate.ts';

/** Arrow cells: the first 642 cells of any grid are the evenly spread level 3. */
const ARROW_CELLS = 642;
const SURF_WIDTH = 0.0055;

/** A cross-section of a ribbon: a place, plus the cells that set its height. */
interface Station {
  readonly place: THREE.Vector3;
  readonly cells: readonly [number, number, number, number];
  readonly weights: readonly [number, number, number, number];
}

/** Rivers as strips that follow the terrain, wider where they carry more. */
export function riverGeometry(grid: Grid, climate: Climate): THREE.BufferGeometry {
  const { river, downstream, dischargeM3S, lake } = climate.hydrology;
  const builder = new RibbonBuilder();
  for (let i = 0; i < grid.cellCount; i++) {
    const next = downstream[i]!;
    if (!river[i] || next < 0) continue;
    const width = 0.0022 + 0.00005 * Math.sqrt(dischargeM3S[i]!);
    const border = borderStation(grid, i, next);
    builder.strip(centerStation(grid, i), border, width);
    // Rivers stop at the shore instead of running to the middle of the water.
    if (!climate.ocean[next] && lake[next] === LAKE.none) builder.strip(border, centerStation(grid, next), width);
  }
  return builder.build();
}

function centerStation(grid: Grid, cell: number): Station {
  return {
    place: new THREE.Vector3().fromArray(grid.centers, 3 * cell),
    cells: [cell, cell, cell, cell], weights: [1, 0, 0, 0],
  };
}

/** Halfway along the border of two cells, whose height also involves the cells at each end. */
function borderStation(grid: Grid, a: number, b: number): Station {
  const sides = ringSize(grid.neighbors, a);
  let slot = 0;
  while (grid.neighbors[RING * a + slot] !== b) slot++;
  const before = grid.neighbors[RING * a + ((slot + sides - 1) % sides)]!;
  const after = grid.neighbors[RING * a + ((slot + 1) % sides)]!;
  const place = new THREE.Vector3().fromArray(grid.centers, 3 * a)
    .add(new THREE.Vector3().fromArray(grid.centers, 3 * b)).normalize();
  return { place, cells: [a, b, before, after], weights: [1 / 3, 1 / 3, 1 / 6, 1 / 6] };
}

/**
 * A pale line of surf wherever land meets the sea. Thousands of borders change
 * while sculpting, so this fills its arrays directly.
 */
export function surfGeometry(grid: Grid, climate: Climate): THREE.BufferGeometry {
  const { neighbors, cellCorners, corners, cornerCells } = grid;
  const { ocean } = climate;
  const borders: number[] = [];
  for (let i = 0; i < grid.cellCount; i++) {
    if (ocean[i]) continue;
    const sides = ringSize(neighbors, i);
    for (let k = 0; k < sides; k++) {
      if (!ocean[neighbors[RING * i + k]!]) continue;
      borders.push(cellCorners[RING * i + ((k + sides - 1) % sides)]!, cellCorners[RING * i + k]!);
    }
  }
  const vertices = 2 * borders.length;
  const position = new Float32Array(3 * vertices), cells = new Float32Array(4 * vertices);
  const weights = new Float32Array(4 * vertices), index = new Uint32Array(3 * borders.length);
  let v = 0;
  for (let n = 0; n < borders.length; n += 2) {
    const p = 3 * borders[n]!, q = 3 * borders[n + 1]!;
    const px = corners[p]!, py = corners[p + 1]!, pz = corners[p + 2]!;
    const dx = corners[q]! - px, dy = corners[q + 1]! - py, dz = corners[q + 2]! - pz;
    const sx = dy * pz - dz * py, sy = dz * px - dx * pz, sz = dx * py - dy * px;
    const half = SURF_WIDTH / 2 / Math.hypot(sx, sy, sz);
    index.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], 3 * n);
    for (const corner of [p, q]) {
      for (const side of [half, -half]) {
        position[3 * v] = corners[corner]! + side * sx;
        position[3 * v + 1] = corners[corner + 1]! + side * sy;
        position[3 * v + 2] = corners[corner + 2]! + side * sz;
        // A corner sits at the average height of the three cells that meet there.
        for (let k = 0; k < 3; k++) {
          cells[4 * v + k] = cornerCells[corner + k]!;
          weights[4 * v + k] = 1 / 3;
        }
        v++;
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('cells', new THREE.BufferAttribute(cells, 4));
  geometry.setAttribute('weights', new THREE.BufferAttribute(weights, 4));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

/** Prevailing wind as small arrows floating above the ground. */
export function windGeometry(grid: Grid, climate: Climate): THREE.BufferGeometry {
  const builder = new RibbonBuilder();
  const wind = new THREE.Vector3();
  for (let i = 0; i < ARROW_CELLS; i++) {
    wind.fromArray(climate.wind.velocity, 3 * i);
    if (wind.length() < 2) continue;
    wind.multiplyScalar(0.012);
    const { place, cells, weights } = centerStation(grid, i);
    const along = (share: number): Station => ({ place: place.clone().addScaledVector(wind, share), cells, weights });
    const neck = 0.5 - 0.028 / wind.length();
    builder.strip(along(-0.5), along(neck), 0.0055);
    builder.strip(along(neck), along(0.5), 0.024, 0);
  }
  return builder.build();
}

class RibbonBuilder {
  private readonly points: number[] = [];
  private readonly cells: number[] = [];
  private readonly weights: number[] = [];

  strip(from: Station, to: Station, startWidth: number, endWidth = startWidth): void {
    const side = new THREE.Vector3().subVectors(to.place, from.place).cross(from.place).normalize();
    const corner = (station: Station, offset: number): void => {
      const p = station.place.clone().addScaledVector(side, offset);
      this.points.push(p.x, p.y, p.z);
      this.cells.push(...station.cells);
      this.weights.push(...station.weights);
    };
    corner(from, startWidth / 2);
    corner(from, -startWidth / 2);
    corner(to, endWidth / 2);
    corner(from, -startWidth / 2);
    corner(to, -endWidth / 2);
    corner(to, endWidth / 2);
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.points, 3));
    geometry.setAttribute('cells', new THREE.Float32BufferAttribute(this.cells, 4));
    geometry.setAttribute('weights', new THREE.Float32BufferAttribute(this.weights, 4));
    return geometry;
  }
}
