import { BIOME, type Biome } from '../sim/biomes.ts';
import { isLandPaint, isSeaPaint, UNPAINTED } from '../sim/drawing.ts';
import { windFrom } from '../sim/explain.ts';
import type { Grid } from '../sim/grid.ts';
import type { Climate } from '../sim/simulate.ts';

export type Rgb = readonly [number, number, number];

export interface LegendEntry {
  readonly label: string;
  readonly color: Rgb;
  /** The colour just under this value, where the scale jumps instead of blending. */
  readonly below?: Rgb;
}

export interface BiomeEntry extends LegendEntry {
  readonly biome: Biome;
}

const BIOME_STYLE = {
  [BIOME.ocean]: { biome: BIOME.ocean, label: 'Ocean', color: [26, 120, 200] },
  [BIOME.seaIce]: { biome: BIOME.seaIce, label: 'Sea ice', color: [178, 224, 244] },
  [BIOME.lake]: { biome: BIOME.lake, label: 'Lake', color: [64, 184, 232] },
  [BIOME.ice]: { biome: BIOME.ice, label: 'Ice', color: [250, 252, 255] },
  [BIOME.tundra]: { biome: BIOME.tundra, label: 'Tundra', color: [176, 168, 150] },
  [BIOME.borealForest]: { biome: BIOME.borealForest, label: 'Boreal forest', color: [30, 88, 98] },
  [BIOME.temperateForest]: { biome: BIOME.temperateForest, label: 'Temperate forest', color: [84, 184, 74] },
  [BIOME.grassland]: { biome: BIOME.grassland, label: 'Grassland', color: [176, 226, 92] },
  [BIOME.desert]: { biome: BIOME.desert, label: 'Desert', color: [255, 212, 122] },
  [BIOME.savanna]: { biome: BIOME.savanna, label: 'Savanna', color: [218, 158, 44] },
  [BIOME.rainforest]: { biome: BIOME.rainforest, label: 'Rainforest', color: [14, 134, 66] },
} as const satisfies Readonly<Record<Biome, BiomeEntry>>;

/** Every biome with its name and colour, in the order of the key. */
export const BIOMES: readonly BiomeEntry[] = Object.values(BIOME_STYLE);

type Stop = readonly [value: number, color: Rgb];

const RAIN: readonly Stop[] = [
  [0, [190, 104, 44]], [250, [246, 192, 100]], [600, [250, 240, 178]],
  [1000, [124, 218, 160]], [2000, [30, 150, 196]], [4000, [36, 58, 150]],
];
const TEMPERATURE: readonly Stop[] = [
  [-30, [236, 242, 252]], [-10, [124, 176, 240]], [0, [66, 160, 186]],
  [10, [214, 222, 116]], [20, [252, 164, 62]], [30, [212, 62, 40]],
];
const HEIGHT: readonly Stop[] = [
  [-4500, [20, 58, 130]], [-1, [92, 184, 226]], [0, [84, 170, 84]],
  [500, [196, 212, 96]], [1500, [226, 154, 70]], [3000, [160, 98, 74]], [5000, [250, 250, 250]],
];

const WIND: readonly Stop[] = [
  [0, [240, 236, 246]], [2, [206, 196, 232]], [4, [166, 148, 216]], [6, [128, 98, 194]], [8, [92, 54, 160]], [10, [56, 24, 112]],
];
/** Flow grows a hundred-fold along a river, so this scale counts powers of ten. */
const FLOW: readonly Stop[] = [
  [0, [246, 230, 190]], [1, [226, 220, 176]], [2, [160, 210, 190]], [3, [84, 180, 212]], [4, [30, 112, 190]], [5, [22, 42, 118]],
];

/**
 * The maps are bare cells. The natural view shows the biomes as they might look
 * from space, and is drawn by nature.ts.
 */
export type Layer = 'biome' | 'height' | 'temperature' | 'wind' | 'rainfall' | 'rivers' | 'natural';

/** The view the page opens with, and goes back to when the lab closes. */
export const OPENING_LAYER: Layer = 'biome';

export interface LayerStyle {
  readonly label: string;
  readonly legend: readonly LegendEntry[];
  /** Set when the legend is a continuous scale rather than a list of kinds. */
  readonly unit?: string;
}

export const LAYERS: Readonly<Record<Layer, LayerStyle>> = {
  biome: { label: 'Biomes', legend: BIOMES },
  height: { label: 'Elevation', legend: legendOf(HEIGHT), unit: 'metres above sea level' },
  temperature: { label: 'Temperature', legend: legendOf(TEMPERATURE), unit: '°C, average over the year' },
  wind: { label: 'Wind', legend: legendOf(WIND), unit: 'metres per second' },
  rainfall: { label: 'Rainfall', legend: legendOf(RAIN), unit: 'mm per year' },
  rivers: { label: 'River flow', legend: legendOf(FLOW, (power) => 10 ** power), unit: 'cubic metres per second' },
  natural: { label: 'Natural', legend: BIOMES },
};

export function biomeStyle(biome: number): BiomeEntry {
  return BIOME_STYLE[biome as Biome];
}

/** What a map shows at one cell, in words, so that reading it never depends on colour. */
export function readLayer(grid: Grid, climate: Climate, layer: Layer, cell: number, heightM: number): string {
  const amount = (value: number, digits = 0): string =>
    value.toLocaleString('en', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  switch (layer) {
    case 'natural':
    case 'biome': return biomeStyle(climate.biome[cell]!).label;
    case 'height': return `${amount(heightM)} m`;
    case 'temperature': return `${amount(climate.temperatureC[cell]!, 1)} °C`;
    case 'wind': return `${amount(windSpeed(climate, cell), 1)} m/s from the ${windFrom(grid, climate, cell)}`;
    case 'rainfall': return `${amount(climate.moisture.rainfallMm[cell]!)} mm per year`;
    case 'rivers': return climate.ocean[cell] ? 'Sea' : `${amount(climate.hydrology.dischargeM3S[cell]!)} m³/s`;
  }
}

function windSpeed(climate: Climate, cell: number): number {
  const { velocity } = climate.wind;
  return Math.hypot(velocity[3 * cell]!, velocity[3 * cell + 1]!, velocity[3 * cell + 2]!);
}

/** Two stops one unit apart are a jump, such as the shore, and share one entry. */
function legendOf(stops: readonly Stop[], amount?: (value: number) => number): LegendEntry[] {
  const entries: LegendEntry[] = [];
  stops.forEach(([value, color], i) => {
    const next = stops[i + 1], previous = stops[i - 1];
    if (!amount && next && next[0] - value <= 1) return;
    const shown = amount ? amount(value) : value;
    // Labels share one narrow row, so the longest numbers are shortened.
    const label = shown >= 10_000 ? `${shown / 1000}k` : shown.toLocaleString('en');
    entries.push(!amount && previous && value - previous[0] <= 1 ? { label, color, below: previous[1] } : { label, color });
  });
  return entries;
}

/** The sea on the river map, where it is only the place rivers end. */
const QUIET_SEA: Rgb = [196, 204, 214];
const SHALLOW_SEA: Rgb = [82, 200, 222];
/** Depth at which the sea reaches its full colour, m. */
const DEEP_SEA_M = 3500;
/** Land so new that the climate has not caught up with it yet. */
const BARE_GROUND: Rgb = [216, 178, 124];

/**
 * Writes one cell's colour as RGBA bytes. `heightM` is the height on display,
 * which runs ahead of the climate while the visitor is sculpting, and so does
 * `paint`, what they drew there. Before the first climate arrives there is only
 * sea and bare ground to show.
 */
export function paintCell(
  climate: Climate | undefined, layer: Layer, cell: number, heightM: number, out: Uint8Array, offset: number,
  paint: number = UNPAINTED,
): void {
  const color = layer === 'biome' || layer === 'natural' ? coverColor(coverAt(climate, cell, heightM, paint), heightM)
    : climate ? scaleColor(climate, layer, cell, heightM) : heightM < 0 ? seaColor(heightM) : BARE_GROUND;
  out[offset] = color[0];
  out[offset + 1] = color[1];
  out[offset + 2] = color[2];
  out[offset + 3] = 255;
}

/** Land the climate has not reached yet, so nothing grows on it. */
export const BARE = -1;

/**
 * The biome on display at a cell, or BARE. What the visitor drew shows at once,
 * and the climate has no say in it.
 */
export function coverAt(climate: Climate | undefined, cell: number, heightM: number, paint: number = UNPAINTED): number {
  if (heightM < 0 ? isSeaPaint(paint) : isLandPaint(paint) || paint === BIOME.lake) return paint;
  if (!climate) return heightM < 0 ? BIOME.ocean : BARE;
  return climate.ocean[cell] && heightM >= 0 ? BARE : climate.biome[cell]!;
}

function coverColor(cover: number, heightM: number): Rgb {
  return cover === BARE ? BARE_GROUND : cover === BIOME.ocean ? seaColor(heightM) : biomeStyle(cover).color;
}

function scaleColor(climate: Climate, layer: Exclude<Layer, 'biome' | 'natural'>, cell: number, heightM: number): Rgb {
  switch (layer) {
    case 'rainfall': return ramp(RAIN, climate.moisture.rainfallMm[cell]!);
    case 'temperature': return ramp(TEMPERATURE, climate.temperatureC[cell]!);
    case 'height': return ramp(HEIGHT, heightM);
    case 'wind': return ramp(WIND, windSpeed(climate, cell));
    case 'rivers': return climate.ocean[cell]
      ? QUIET_SEA
      : ramp(FLOW, Math.log10(Math.max(1, climate.hydrology.dischargeM3S[cell]!)));
  }
}

function seaColor(heightM: number): Rgb {
  return blend(SHALLOW_SEA, BIOME_STYLE[BIOME.ocean]!.color, Math.sqrt(-heightM / DEEP_SEA_M));
}

function ramp(stops: readonly Stop[], value: number): Rgb {
  let upper = 1;
  while (upper < stops.length - 1 && value > stops[upper]![0]) upper++;
  const [v0, c0] = stops[upper - 1]!, [v1, c1] = stops[upper]!;
  return blend(c0, c1, (value - v0) / (v1 - v0));
}

function blend(a: Rgb, b: Rgb, share: number): Rgb {
  const t = Math.max(0, Math.min(1, share));
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
