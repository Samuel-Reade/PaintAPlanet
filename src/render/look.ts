import { BIOME } from '../sim/biomes.ts';
import { UNPAINTED } from '../sim/drawing.ts';
import { RING, ringSize, type Grid } from '../sim/grid.ts';
import { LAKE } from '../sim/hydrology.ts';
import type { Climate } from '../sim/simulate.ts';
import { BARE, coverAt, type Rgb } from './palette.ts';

/** How a biome looks from above: its ground, and the share of it under trees and under snow. */
interface Growth {
  readonly ground: Rgb;
  readonly trees: number;
  readonly snow: number;
}

const growth = (ground: Rgb, trees = 0, snow = 0): Growth => ({ ground: ground.map(linear) as unknown as Rgb, trees, snow });

const GROWTH: Readonly<Record<number, Growth>> = {
  [BARE]: growth([186, 154, 108]),
  [BIOME.ice]: growth([226, 236, 246], 0, 1),
  [BIOME.tundra]: growth([136, 128, 98], 0, 0.3),
  [BIOME.borealForest]: growth([48, 84, 66], 0.92, 0.08),
  [BIOME.temperateForest]: growth([78, 128, 52], 0.86),
  [BIOME.grassland]: growth([142, 170, 78], 0.05),
  [BIOME.desert]: growth([222, 182, 118]),
  [BIOME.savanna]: growth([182, 158, 82], 0.2),
  [BIOME.rainforest]: growth([28, 98, 44], 1),
};

/** Trees thin out between these heights, and snow covers the ground between those, m. */
const TREE_LINE_M = [1900, 3000] as const;
const SNOW_LINE_M = [2300, 4300] as const;
/** On the real Earth, dry heights such as Tibet stay bare: rain and snow for no cover and for full cover, mm a year. */
const SNOWFALL_MM = [250, 1100] as const;
/** Even the highest mountains keep some bare rock. */
const HIGH_SNOW = 0.72;
/** Clouds need more than the first rainfall and are thickest at the second, mm a year. */
const CLOUD_RAIN_MM = [250, 2800] as const;
/** Depth at which the sea is darkest, m. */
const DEEP_SEA_M = 3500;
/** How much of its shore a cell takes from the cells around it, which rounds off the corners of the coast. */
const SHORE_BLEND = 0.35;

/**
 * What the natural view needs to know about every cell, four numbers each. Values
 * between cells are blended, so whatever only makes sense on land is multiplied
 * by the share of land and divided again in the shader. Otherwise the colour of
 * the sea would wash up the beach.
 */
export interface Look {
  /** Colour of the ground, linear, and the share of land. */
  readonly ground: Float32Array;
  /** Trees and snow on land, ice on water, and cloud. */
  readonly cover: Float32Array;
  /** Drawn height, planet radii; the shore, from -1 in the water to 1 on land; depth of the sea, 0 to 1; fresh water. */
  readonly shape: Float32Array;
}

export function emptyLook(cellCount: number): Look {
  const four = (): Float32Array => new Float32Array(4 * cellCount);
  return { ground: four(), cover: four(), shape: four() };
}

/** Works out every cell. Height is left alone, because it moves on its own. */
export function readLook(grid: Grid, climate: Climate | undefined, heightM: Float32Array, paint: Uint8Array, out: Look): void {
  const { ground, cover, shape } = out;
  let hasIce = false;
  for (let i = 0; i < grid.cellCount; i++) {
    const height = heightM[i]!, shown = coverAt(climate, i, height, paint[i]);
    const isLake = shown === BIOME.lake || (climate !== undefined && height >= 0 && isFlooded(climate, i, paint[i]!));
    const isSea = !isLake && height < 0 && (shown === BIOME.ocean || shown === BIOME.seaIce || !climate || climate.ocean[i] === 1);
    const land = isLake || isSea ? 0 : 1, { ground: color, trees, snow } = GROWTH[shown] ?? GROWTH[BARE]!;
    for (let c = 0; c < 3; c++) ground[4 * i + c] = land * color[c]!;
    ground[4 * i + 3] = land;
    const snowfall = climate?.measured ? rise(SNOWFALL_MM, climate.moisture.rainfallMm[i]!) : 1;
    cover[4 * i] = land * trees * (1 - rise(TREE_LINE_M, height));
    cover[4 * i + 1] = land * Math.max(snow, HIGH_SNOW * rise(SNOW_LINE_M, height) * snowfall);
    const isFrozen = land === 0 && (shown === BIOME.seaIce || shown === BIOME.ice);
    hasIce ||= isFrozen;
    cover[4 * i + 2] = Number(isFrozen);
    cover[4 * i + 3] = climate ? rise(CLOUD_RAIN_MM, climate.moisture.rainfallMm[i]!) : 0;
    shape[4 * i + 2] = isSea ? Math.sqrt(Math.min(1, -height / DEEP_SEA_M)) : 0;
    shape[4 * i + 3] = isLake ? 1 : 0;
  }
  for (let i = 0; i < grid.cellCount; i++) {
    const sides = ringSize(grid.neighbors, i);
    let around = 0;
    for (let k = 0; k < sides; k++) around += ground[4 * grid.neighbors[RING * i + k]! + 3]!;
    const land = ground[4 * i + 3]! * (1 - SHORE_BLEND) + (around / sides) * SHORE_BLEND;
    shape[4 * i + 1] = 2 * land - 1;
  }
  if (hasIce) thinIceEdge(grid, out);
}

/** Lets sea ice give way over a few cells, which leaves room for loose floes. */
function thinIceEdge({ cellCount, neighbors }: Grid, { ground, cover }: Look): void {
  for (let pass = 0; pass < 2; pass++) {
    const before = Float32Array.from({ length: cellCount }, (_, i) => cover[4 * i + 2]!);
    for (let i = 0; i < cellCount; i++) {
      if (ground[4 * i + 3] === 1) continue;
      let sum = 2 * before[i]!, count = 2;
      for (let k = RING * i; k < RING * i + RING; k++) {
        const j = neighbors[k]!;
        if (j < 0 || ground[4 * j + 3] === 1) continue;
        sum += before[j]!;
        count++;
      }
      cover[4 * i + 2] = sum / count;
    }
  }
}

/** Whether a lake stands here. Paint that asks for land has already dried it up. */
function isFlooded({ hydrology }: Climate, cell: number, paint: number): boolean {
  const lake = hydrology.lake[cell]!;
  return (paint === UNPAINTED || paint === BIOME.lake) && (lake === LAKE.open || lake === LAKE.closed);
}

function rise([from, to]: readonly [number, number], value: number): number {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

function linear(part: number): number {
  const c = part / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
