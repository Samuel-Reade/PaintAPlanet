import { expect, test } from '@playwright/test';
import { createRandom } from '../../src/sim/noise.ts';
import { record } from '../support/record.ts';
import { openPlanet, settled } from './planet.ts';

/**
 * Test 10, in blocks that run at once. Edits go through the real controls with
 * no pause for the climate to catch up, which is what strains the worker.
 */
export function robustnessSuite(block: number, edits: number): void {
  test(`survives ${edits} random edits (block ${block})`, async ({ page }) => {
    const errors = await openPlanet(page);
    const random = createRandom(9000 + block);
    const between = (low: number, high: number): number => low + random() * (high - low);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    let badValues = 0, mismatches = 0, slowest = 0;

    const actions: Record<string, () => Promise<void>> = {
      stroke: async () => {
        // Any of the six tools, or one of the ten biomes.
        if (random() < 0.7) await page.keyboard.press(String(Math.floor(between(1, 7))));
        else await page.locator('#biomes label').nth(Math.floor(between(0, 10))).click();
        await page.locator('#size').fill(String(Math.floor(between(10, 61))));
        // A river only has a size.
        const strength = String(Math.floor(between(1, 11)));
        if (await page.locator('#strength').isEnabled()) await page.locator('#strength').fill(strength);
        await page.mouse.move(between(380, 900), between(80, 620));
        await page.mouse.down();
        for (let n = 0; n < 3; n++) await page.mouse.move(between(330, 950), between(60, 650), { steps: 3 });
        await page.mouse.up();
      },
      sea: () => page.locator('#sea').fill(String(50 * Math.round(between(-20, 20)))),
      warmth: () => page.locator('#warmth').fill(String(Math.round(between(-10, 10)))),
      // Only a living climate has wind to turn around.
      spin: async () => { if (await page.locator('#spin').isVisible()) await page.locator('#spin').click(); },
      living: () => page.locator('#living').click(),
      world: () => page.locator('#new-world').click(),
      blank: () => page.locator('#blank-world').click(),
      undo: () => page.keyboard.press('ControlOrMeta+z'),
      redo: () => page.keyboard.press('ControlOrMeta+Shift+z'),
      turn: async () => {
        await page.mouse.move(160, 500);
        await page.mouse.down();
        await page.mouse.move(between(60, 280), between(400, 600), { steps: 3 });
        await page.mouse.up();
      },
    };
    const deck = [
      ...Array<string>(10).fill('stroke'), 'sea', 'sea', 'warmth', 'spin', 'living', 'world', 'blank', 'undo', 'undo', 'undo', 'redo', 'redo',
    ];

    for (let n = 1; n <= edits; n++) {
      await actions[pick(deck)]!();
      if (n % 15 === 0) await actions.turn!();
      if (n % 25 !== 0) continue;
      const waitStart = Date.now();
      await settled(page);
      slowest = Math.max(slowest, Date.now() - waitStart);
      const check = await page.evaluate(() => {
        const { climate, session } = window.planet;
        const { heightM, temperatureC, wind, moisture, hydrology } = climate!;
        const { surfaceM, dischargeM3S } = hydrology;
        const fields = [
          session.elevationM, heightM, temperatureC, wind.velocity, moisture.rainfallMm, moisture.vapourMm, surfaceM, dischargeM3S,
        ];
        let bad = 0;
        for (const field of fields) for (const value of field) if (!Number.isFinite(value)) bad++;
        // The climate on display must belong to the newest world, not a stale one.
        const { seaLevelM } = session.settings;
        const stale = session.elevationM.some((e, i) => Math.fround(e - seaLevelM) !== heightM[i]);
        return { bad, stale };
      });
      badValues += check.bad;
      if (check.stale) mismatches++;
    }
    record(`10-robustness-${block}`, {
      test: 10,
      title: `Robustness, block ${block} of 4`,
      target: `${edits} random edits with no NaN values, crashes or stuck workers`,
      measured: `${badValues} bad values, ${errors.length} script errors, ${mismatches} stale climates in ${edits / 25} checks; `
        + `longest wait to settle ${slowest} ms with four pages running at once`,
      passed: badValues === 0 && errors.length === 0 && mismatches === 0,
    });
    expect(errors).toEqual([]);
    expect(badValues).toBe(0);
    expect(mismatches).toBe(0);
  });
}
