import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { GRID_LEVEL } from '../../src/sim/constants.ts';
import { getGrid } from '../../src/sim/grid.ts';
import { encodeDirection } from '../../src/sim/direction.ts';
import { simulateWorld, type Climate } from '../../src/sim/simulate.ts';
import type { World } from '../../src/sim/world.ts';

/** Encoded points from one latitude and longitude to another, in degrees. */
function arc(lat0: number, lat1: number, lon0: number, lon1: number): number[] {
  return Array.from({ length: 21 }, (_, n) => {
    const lat = ((lat0 + ((lat1 - lat0) * n) / 20) * Math.PI) / 180;
    const lon = ((lon0 + ((lon1 - lon0) * n) / 20) * Math.PI) / 180;
    return encodeDirection(Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon));
  }).flat();
}

export const EDITED_WORLD: World = {
  seed: 20260,
  settings: { seaLevelM: 120, warmthC: 1.5, spin: -1, living: true },
  strokes: [
    { tool: 'raise', radius: 21, strength: 6, points: arc(38, 24, -20, 20) },
    { tool: 'lower', radius: 14, strength: 8, points: arc(-12, 12, 10, 30) },
    { tool: 'smooth', radius: 30, strength: 5, points: arc(30, 30, -10, 10) },
  ],
};

export function simulateFull(world: World): Climate {
  return simulateWorld(getGrid(GRID_LEVEL.full), world);
}

/** Hash of every output field, so a single differing bit is caught. */
export function digest(climate: Climate): string {
  const hash = createHash('sha256');
  const { wind, moisture, hydrology } = climate;
  for (const field of [
    climate.heightM, climate.ocean, climate.temperatureC, climate.biome,
    wind.velocity, wind.slope,
    moisture.rainfallMm, moisture.vapourMm, moisture.upliftMmS,
    hydrology.surfaceM, hydrology.downstream, hydrology.dischargeM3S, hydrology.lake, hydrology.river,
  ]) hash.update(new Uint8Array(field.buffer, field.byteOffset, field.byteLength));
  hash.update(JSON.stringify(moisture.budget));
  return hash.digest('hex');
}

// Run directly, this prints the digest from a process with no shared state.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(digest(simulateFull(EDITED_WORLD)));
}
