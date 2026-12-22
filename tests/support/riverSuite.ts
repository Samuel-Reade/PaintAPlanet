import { expect, test } from 'vitest';
import { BIOME } from '../../src/sim/biomes.ts';
import { GRID_LEVEL } from '../../src/sim/constants.ts';
import { getGrid } from '../../src/sim/grid.ts';
import { LAKE } from '../../src/sim/hydrology.ts';
import { simulateWorld, type Climate } from '../../src/sim/simulate.ts';
import { DEFAULT_SETTINGS } from '../../src/sim/world.ts';
import { record, seeds } from './record.ts';

export interface DrainageFaults {
  /** Cells whose outlet stands higher on the filled surface. */
  uphill: number;
  /** River cells whose path revisits itself. */
  loops: number;
  /** River cells whose path dries up before it meets an ocean or a lake. */
  stranded: number;
  /** River cells that hand their water to a cell not drawn as water. */
  vanishing: number;
}

export function findDrainageFaults(climate: Climate): DrainageFaults {
  const { ocean, hydrology, biome } = climate;
  const { downstream, surfaceM, river, lake } = hydrology;
  const faults: DrainageFaults = { uphill: 0, loops: 0, stranded: 0, vanishing: 0 };
  for (let i = 0; i < ocean.length; i++) {
    if (ocean[i]) continue;
    const next = downstream[i]!;
    // Checked on every land cell, not only on rivers.
    if (next >= 0 && surfaceM[next]! > surfaceM[i]!) faults.uphill++;
    if (!river[i]) continue;
    if (next >= 0 && !ocean[next] && !river[next] && lake[next] === LAKE.none && biome[next] !== BIOME.ice) {
      faults.vanishing++;
    }
    // Follow the water to the very end to rule out loops. A lake on the way
    // counts as an arrival: evaporation can leave too little overflow for a
    // river, and that trickle may later dry up on its own.
    let cell = i;
    let hops = 0;
    let arrived = false;
    while (downstream[cell]! >= 0 && hops <= ocean.length) {
      cell = downstream[cell]!;
      hops++;
      if (ocean[cell] || lake[cell] === LAKE.open || lake[cell] === LAKE.closed) arrived = true;
    }
    if (hops > ocean.length) faults.loops++;
    else if (!arrived) faults.stranded++;
  }
  return faults;
}

/** Test 3, split into independent blocks of seeds so they can run at once. */
export function riverSuite(from: number, to: number): void {
  test(`rivers in seeds ${from} to ${to} run downhill to an ocean or lake`, () => {
    const grid = getGrid(GRID_LEVEL.full);
    const total: DrainageFaults = { uphill: 0, loops: 0, stranded: 0, vanishing: 0 };
    let rivers = 0, fewest = Infinity;
    for (const seed of seeds(from, to)) {
      const climate = simulateWorld(grid, { seed, settings: DEFAULT_SETTINGS, strokes: [] });
      const faults = findDrainageFaults(climate);
      total.uphill += faults.uphill;
      total.loops += faults.loops;
      total.stranded += faults.stranded;
      total.vanishing += faults.vanishing;
      const count = climate.hydrology.river.reduce((sum, r) => sum + r, 0);
      rivers += count;
      fewest = Math.min(fewest, count);
    }
    record(`3-rivers-${String(from).padStart(3, '0')}`, {
      test: 3,
      title: `Rivers, seeds ${from} to ${to}`,
      target: 'no loops, no uphill flow, every river reaches an ocean or lake',
      measured: `${rivers} river cells checked (at least ${fewest} per seed); ${total.loops} loops, `
        + `${total.uphill} uphill, ${total.stranded} stranded, ${total.vanishing} vanishing`,
      passed: total.loops + total.uphill + total.stranded + total.vanishing === 0 && fewest > 0,
    });
    expect(total).toEqual({ uphill: 0, loops: 0, stranded: 0, vanishing: 0 });
    expect(fewest).toBeGreaterThan(0);
  });
}
