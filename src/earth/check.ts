import type { Grid } from '../sim/grid.ts';
import type { Climate } from '../sim/simulate.ts';
import { potentialEvaporation } from '../sim/waterBalance.ts';
import { DRYLAND_BELOW, type Region } from './regions.ts';

export interface RegionResult {
  readonly region: Region;
  readonly cells: number;
  readonly rainfallMm: number;
  /** Rainfall as a share of what the air could evaporate. */
  readonly aridity: number;
  readonly simulated: 'wet' | 'dry';
  readonly hit: boolean;
}

/** The land cells whose centres lie in a region's box. */
export function cellsIn(grid: Grid, ocean: Uint8Array, { south, north, west, east }: Region): number[] {
  const cells: number[] = [];
  for (let i = 0; i < grid.cellCount; i++) {
    if (ocean[i]) continue;
    const lat = (grid.latitude[i]! * 180) / Math.PI;
    const lon = (Math.atan2(grid.centers[3 * i]!, grid.centers[3 * i + 2]!) * 180) / Math.PI;
    if (lat >= south && lat <= north && lon >= west && lon <= east) cells.push(i);
  }
  return cells;
}

/** Compares one region with the simulation, averaging over its land. */
export function checkRegion(grid: Grid, climate: Climate, region: Region): RegionResult {
  const cells = cellsIn(grid, climate.ocean, region);
  let area = 0, rain = 0, demand = 0;
  for (const i of cells) {
    area += grid.areaKm2[i]!;
    rain += climate.moisture.rainfallMm[i]! * grid.areaKm2[i]!;
    demand += potentialEvaporation(climate.temperatureC[i]!) * grid.areaKm2[i]!;
  }
  const aridity = rain / demand;
  const simulated = aridity < DRYLAND_BELOW ? 'dry' : 'wet';
  return { region, cells: cells.length, rainfallMm: rain / area, aridity, simulated, hit: simulated === region.expected };
}
