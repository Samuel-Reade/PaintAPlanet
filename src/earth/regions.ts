/**
 * Twelve well-known regions and whether each is wet or dry on the real Earth.
 *
 * Written down on 21 December 2026, before the elevation data was downloaded and
 * before the simulation had ever run on Earth. Do not adjust a box or an
 * expectation to improve the score; a miss belongs in the README.
 */
export interface Region {
  readonly name: string;
  readonly expected: 'wet' | 'dry';
  /** Degrees; south and west are negative. */
  readonly south: number;
  readonly north: number;
  readonly west: number;
  readonly east: number;
  /** Rough observed rainfall, mm a year, for comparison only. */
  readonly observedMm: number;
}

/**
 * The United Nations line between dryland and humid land: yearly rainfall as a
 * share of what the air could evaporate (the aridity index). Below is dry.
 */
export const DRYLAND_BELOW = 0.65;

/** What counts as success, out of twelve. A coin would get about six. */
export const EARTH_TARGET = 9;

export const REGIONS: readonly Region[] = [
  { name: 'Sahara', expected: 'dry', south: 18, north: 28, west: -10, east: 30, observedMm: 50 },
  { name: 'Atacama', expected: 'dry', south: -27, north: -18, west: -71.5, east: -68.5, observedMm: 30 },
  { name: 'Arabian Desert', expected: 'dry', south: 18, north: 30, west: 40, east: 55, observedMm: 100 },
  { name: 'Central Australia', expected: 'dry', south: -30, north: -21, west: 120, east: 140, observedMm: 250 },
  { name: 'Gobi', expected: 'dry', south: 40, north: 45, west: 95, east: 110, observedMm: 150 },
  { name: 'Patagonian steppe', expected: 'dry', south: -50, north: -40, west: -70.5, east: -66, observedMm: 200 },
  { name: 'Amazon', expected: 'wet', south: -8, north: 2, west: -72, east: -52, observedMm: 2300 },
  { name: 'Congo Basin', expected: 'wet', south: -4, north: 4, west: 15, east: 28, observedMm: 1700 },
  { name: 'Pacific Northwest', expected: 'wet', south: 44, north: 50, west: -124.5, east: -121.5, observedMm: 2000 },
  { name: 'Borneo', expected: 'wet', south: -4, north: 6, west: 109, east: 119, observedMm: 3000 },
  { name: 'Northwest Europe', expected: 'wet', south: 46, north: 56, west: -6, east: 10, observedMm: 850 },
  { name: 'Bangladesh and northeast India', expected: 'wet', south: 22, north: 27, west: 88, east: 95, observedMm: 2300 },
];
