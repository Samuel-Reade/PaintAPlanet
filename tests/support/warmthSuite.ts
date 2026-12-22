import { expect, test } from 'vitest';
import { BIOME } from '../../src/sim/biomes.ts';
import { GRID_LEVEL } from '../../src/sim/constants.ts';
import { getGrid } from '../../src/sim/grid.ts';
import { simulateClimate } from '../../src/sim/simulate.ts';
import { buildElevation } from '../../src/sim/terrain.ts';
import { DEFAULT_SETTINGS } from '../../src/sim/world.ts';
import { record, seeds } from './record.ts';

const WARMTH_C = [-10, -5, 0, 5, 10] as const;

/** Test 5. Ice is land ice plus sea ice, by area. */
export function warmthSuite(from: number, to: number): void {
  test(`warming never adds ice in seeds ${from} to ${to}`, () => {
    const grid = getGrid(GRID_LEVEL.full);
    let increases = 0;
    const share = WARMTH_C.map(() => 0);
    for (const seed of seeds(from, to)) {
      const elevation = buildElevation(grid, { seed, strokes: [] });
      let previous = Infinity;
      WARMTH_C.forEach((warmthC, step) => {
        const { biome } = simulateClimate(grid, elevation, { ...DEFAULT_SETTINGS, warmthC });
        let ice = 0;
        for (let i = 0; i < grid.cellCount; i++) {
          if (biome[i] === BIOME.ice || biome[i] === BIOME.seaIce) ice += grid.areaKm2[i]!;
        }
        if (ice > previous) increases++;
        previous = ice;
        share[step]! += ice / grid.totalAreaKm2 / (to - from + 1);
      });
    }
    record(`5-warmth-${String(from).padStart(2, '0')}`, {
      test: 5,
      title: `Warmth, seeds ${from} to ${to}`,
      target: 'total ice never increases as warmth rises',
      measured: `${increases} increases in ${(WARMTH_C.length - 1) * (to - from + 1)} warming steps; mean ice cover `
        + WARMTH_C.map((w, k) => `${(100 * share[k]!).toFixed(1)}% at ${w > 0 ? '+' : ''}${w} °C`).join(', '),
      passed: increases === 0,
    });
    expect(increases).toBe(0);
    // Ice must actually respond, or the test above would prove nothing.
    expect(share[0]!).toBeGreaterThan(share[WARMTH_C.length - 1]!);
  });
}
