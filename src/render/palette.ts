import { BIOME } from '../sim/biomes.ts';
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

const BIOME_STYLE: Readonly<Record<number, LegendEntry>> = {
  [BIOME.ocean]: { label: 'Ocean', color: [26, 120, 200] },
  [BIOME.seaIce]: { label: 'Sea ice', color: [178, 224, 244] },
  [BIOME.lake]: { label: 'Lake', color: [64, 184, 232] },
  [BIOME.ice]: { label: 'Ice', color: [250, 252, 255] },
  [BIOME.tundra]: { label: 'Tundra', color: [176, 168, 150] },
  [BIOME.borealForest]: { label: 'Boreal forest', color: [30, 88, 98] },
  [BIOME.temperateForest]: { label: 'Temperate forest', color: [84, 184, 74] },
  [BIOME.grassland]: { label: 'Grassland', color: [176, 226, 92] },
  [BIOME.desert]: { label: 'Desert', color: [255, 212, 122] },
  [BIOME.savanna]: { label: 'Savanna', color: [218, 158, 44] },
  [BIOME.rainforest]: { label: 'Rainforest', color: [14, 134, 66] },
};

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
 * The planet with its trees, peaks and clouds, and then the maps. Maps are bare
 * cells. Biomes have the same colours as the natural view, with nothing on them.
 */
export type Layer = 'natural' | 'biome' | 'height' | 'temperature' | 'wind' | 'rainfall' | 'rivers';

export interface LayerStyle {
  readonly label: string;
  readonly legend: readonly LegendEntry[];
  /** Set when the legend is a continuous scale rather than a list of kinds. */
  readonly unit?: string;
}

export const LAYERS: Readonly<Record<Layer, LayerStyle>> = {
  natural: { label: 'Natural', legend: Object.values(BIOME_STYLE) },
  biome: { label: 'Biomes', legend: Object.values(BIOME_STYLE) },
  height: { label: 'Elevation', legend: legendOf(HEIGHT), unit: 'metres above sea level' },
  temperature: { label: 'Temperature', legend: legendOf(TEMPERATURE), unit: '°C, average over the year' },
  wind: { label: 'Wind', legend: legendOf(WIND), unit: 'metres per second' },
  rainfall: { label: 'Rainfall', legend: legendOf(RAIN), unit: 'mm per year' },
  rivers: { label: 'River flow', legend: legendOf(FLOW, (power) => 10 ** power), unit: 'cubic metres per second' },
};

export function biomeStyle(biome: number): LegendEntry {
  return BIOME_STYLE[biome]!;
}

/** What a map shows at one cell, in words, so that reading it never depends on colour. */
export function readLayer(grid: Grid, climate: Climate, layer: Layer, cell: number, heightM: number): string {
  const amount = (value: number, digits = 0): string =>
    value.toLocaleString('en', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  switch (layer) {
    case 'natural':
    case 'biome': return BIOME_STYLE[climate.biome[cell]!]!.label;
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
 * which runs ahead of the climate while the visitor is sculpting. Before the
 * first climate arrives there is only sea and bare ground to show.
 */
export function paintCell(
  climate: Climate | undefined, layer: Layer, cell: number, heightM: number, out: Uint8Array, offset: number,
): void {
  const color = climate ? cellColor(climate, layer, cell, heightM) : heightM < 0 ? seaColor(heightM) : BARE_GROUND;
  out[offset] = color[0];
  out[offset + 1] = color[1];
  out[offset + 2] = color[2];
  out[offset + 3] = 255;
}

function cellColor(climate: Climate, layer: Layer, cell: number, heightM: number): Rgb {
  switch (layer) {
    case 'natural':
    case 'biome': {
      const biome = climate.biome[cell]!;
      if (climate.ocean[cell] && heightM >= 0) return BARE_GROUND;
      if (biome === BIOME.ocean) return seaColor(heightM);
      return BIOME_STYLE[biome]!.color;
    }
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
