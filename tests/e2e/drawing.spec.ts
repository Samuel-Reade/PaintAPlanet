import { expect, test, type Page } from '@playwright/test';
import { BIOME } from '../../src/sim/biomes.ts';
import { BLANK, choose, openPlanet, readState, settled } from './planet.ts';

type Spot = readonly [x: number, y: number];

async function drag(page: Page, stops: readonly Spot[], holdMs = 0): Promise<void> {
  await page.mouse.move(...stops[0]!);
  await page.mouse.down();
  for (const stop of stops.slice(1)) await page.mouse.move(...stop, { steps: 12 });
  if (holdMs > 0) await page.waitForTimeout(holdMs);
  await page.mouse.up();
  await settled(page);
}

/** What lies under a place on the screen. */
const under = (page: Page, [x, y]: Spot) => page.evaluate(([px, py]) => {
  const { globe, grid, climate } = window.planet;
  const [a, b, c] = globe.pick(px!, py!)!;
  let cell = 0, closest = -2;
  for (let i = 0; i < grid.cellCount; i++) {
    const dot = a * grid.centers[3 * i]! + b * grid.centers[3 * i + 1]! + c * grid.centers[3 * i + 2]!;
    if (dot > closest) [cell, closest] = [i, dot];
  }
  let riverKm = Infinity;
  climate!.hydrology.river.forEach((isRiver, i) => {
    if (!isRiver) return;
    const dot = a * grid.centers[3 * i]! + b * grid.centers[3 * i + 1]! + c * grid.centers[3 * i + 2]!;
    riverKm = Math.min(riverKm, 6371 * Math.acos(Math.min(1, dot)));
  });
  return { biome: climate!.biome[cell]!, height: climate!.heightM[cell]!, riverKm };
}, [x, y]);

const landCells = (page: Page): Promise<number> => page.evaluate(() => window.planet.climate!.ocean.filter((sea) => sea === 0).length);
const MIDDLE: Spot = [640, 320];
/** A landmass across the middle of the planet. */
async function drawIsland(page: Page): Promise<void> {
  await page.locator('#size').fill('55');
  await drag(page, [[560, 280], [720, 280], [720, 370], [560, 370], [560, 320], [720, 320]]);
  await page.locator('#size').fill('21');
}

test('the planet opens as nothing but sea, and the first drag draws land', async ({ page }) => {
  const errors = await openPlanet(page, BLANK);
  expect(await landCells(page)).toBe(0);
  await expect(page.locator('#hint')).toHaveText('Drag on the water to draw land.');
  await expect(page.locator('#tools input[value="land"]')).toBeChecked();
  await expect(page.locator('#undo')).toBeDisabled();
  await drag(page, [[560, 300], [720, 340]]);
  expect(await landCells(page)).toBeGreaterThan(100);
  expect((await under(page, MIDDLE)).height).toBeGreaterThan(0);
  await expect(page.locator('#hint')).toContainText('pick a biome');
  await page.locator('#undo').click();
  await settled(page);
  expect(await landCells(page)).toBe(0);
  expect(errors).toEqual([]);
});

test('a biome is chosen in the tray or in the key, and the brush draws it', async ({ page }) => {
  await openPlanet(page, BLANK);
  await drawIsland(page);
  const inKey = (name: string) => page.locator('#legend button', { hasText: name });
  await page.locator('#biomes label', { hasText: 'Desert' }).click();
  await expect(inKey('Desert')).toHaveAttribute('aria-pressed', 'true');
  await drag(page, [[600, 320], [650, 320]]);
  expect((await under(page, MIDDLE)).biome).toBe(BIOME.desert);

  await inKey('Tundra').click();
  await expect(inKey('Desert')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator(`#biomes input[data-biome="${BIOME.tundra}"]`)).toBeChecked();
  await drag(page, [[620, 320], [660, 320]]);
  expect((await under(page, MIDDLE)).biome).toBe(BIOME.tundra);
  await expect(page.locator('#reading')).toHaveText(/^Under the brush: Tundra, [\d,]+ m$/);

  // The sea in the key is the water tool, and back.
  await inKey('Ocean').click();
  await expect(page.locator('#tools input[value="water"]')).toBeChecked();
  await drag(page, [[620, 320], [660, 320]]);
  expect((await under(page, MIDDLE)).biome).toBe(BIOME.ocean);
  await choose(page, 'land');
  await expect(inKey('Ocean')).toHaveAttribute('aria-pressed', 'false');
});

test('the biomes can be chosen from the keyboard, without losing one of them', async ({ page }) => {
  await openPlanet(page, BLANK);
  await page.locator('#tools input[value="land"]').focus();
  const seen = new Set<string>();
  for (let n = 0; n < 16; n++) {
    await page.keyboard.press('ArrowRight');
    seen.add(await page.evaluate(() => (document.activeElement as HTMLInputElement).dataset.biome ?? (document.activeElement as HTMLInputElement).value));
  }
  expect(seen.size).toBe(16);
});

test('the longer the brush stays, the higher the ground', async ({ page }) => {
  await openPlanet(page, BLANK);
  await drawIsland(page);
  await page.locator('#biomes label', { hasText: 'Grassland' }).click();
  const heights: number[] = [];
  for (const hold of [0, 1200, 2400]) {
    await drag(page, [[620, 320], [640, 320]], hold);
    heights.push((await under(page, MIDDLE)).height);
    await page.locator('#undo').click();
    await settled(page);
  }
  expect(heights[1]).toBeGreaterThan(heights[0]! + 200);
  expect(heights[2]).toBeGreaterThan(heights[1]! + 200);
  // Rubbing one spot works like holding still.
  await page.mouse.move(620, 320);
  await page.mouse.down();
  await page.mouse.move(640, 320, { steps: 12 });
  for (let n = 0; n < 60; n++) {
    await page.mouse.move(640 + (n % 2), 320);
    await page.waitForTimeout(20);
  }
  await page.mouse.up();
  await settled(page);
  expect((await under(page, MIDDLE)).height).toBeGreaterThan(heights[0]! + 200);
});

test('nothing changes colour away from the brush, during a drag or after it', async ({ page }) => {
  await openPlanet(page, BLANK);
  await drawIsland(page);
  await choose(page, 'raise');
  const changed = () => page.evaluate(() => {
    const { climate, grid, globe } = window.planet;
    const held = window as unknown as { before?: Uint8Array };
    if (!held.before) {
      held.before = climate!.biome.slice();
      return { near: 0, far: 0 };
    }
    const [x, y, z] = globe.pick(720, 330)!;
    let near = 0, far = 0;
    climate!.biome.forEach((biome, i) => {
      if (biome === held.before![i]) return;
      const dot = x * grid.centers[3 * i]! + y * grid.centers[3 * i + 1]! + z * grid.centers[3 * i + 2]!;
      if (6371 * Math.acos(Math.min(1, dot)) < 900) near++;
      else far++;
    });
    return { near, far };
  });
  await changed();
  await page.mouse.move(720, 320);
  await page.mouse.down();
  await page.mouse.move(722, 340, { steps: 10 });
  await page.waitForTimeout(1800);
  const during = await changed();
  await page.mouse.up();
  await settled(page);
  const after = await changed();
  expect(during.near).toBeGreaterThan(0);
  expect(after.near).toBeGreaterThan(0);
  expect([during.far, after.far]).toEqual([0, 0]);
});

test('a river runs where it is drawn, and lakes and rivers ask for land first', async ({ page }) => {
  await openPlanet(page, BLANK);
  await choose(page, 'river');
  await expect(page.locator('#size')).toBeDisabled();
  await drag(page, [[600, 300], [680, 340]]);
  await expect(page.locator('#hint')).toContainText('Rivers need land.');
  await page.locator('#biomes label', { hasText: 'Lake' }).click();
  await expect(page.locator('#size')).toBeEnabled();
  await drag(page, [[600, 300], [680, 340]]);
  await expect(page.locator('#hint')).toContainText('Lakes need land');
  expect((await readState(page)).strokes).toBe(0);
  await choose(page, 'land');
  await drawIsland(page);
  await choose(page, 'river');
  await drag(page, [MIDDLE, [660, 340], [700, 330], [800, 330]]);
  // Cells are 120 km apart, and a river runs through their middles.
  for (const spot of [MIDDLE, [660, 340], [700, 330]] as const) expect((await under(page, spot)).riverKm).toBeLessThan(120);
});

test('the living climate is a switch, and one undo step', async ({ page }) => {
  await openPlanet(page, BLANK);
  const wind = page.locator('#wind'), spin = page.locator('#spin');
  await expect(page.locator('#living')).not.toBeChecked();
  await expect(spin).toBeHidden();
  await expect(wind).toBeHidden();
  await page.locator('#new-world').click();
  await settled(page);
  const steady = await page.evaluate(() => Array.from(window.planet.climate!.biome));
  await page.locator('#living').click();
  await settled(page);
  expect(await page.evaluate(() => window.planet.session.settings.living)).toBe(true);
  expect(await page.evaluate(() => Array.from(window.planet.climate!.biome))).not.toEqual(steady);
  await expect(spin).toBeVisible();
  await expect(wind).toBeVisible();
  await page.locator('#undo').click();
  await settled(page);
  await expect(page.locator('#living')).not.toBeChecked();
  expect(await page.evaluate(() => Array.from(window.planet.climate!.biome))).toEqual(steady);
  await page.locator('#blank-world').click();
  await settled(page);
  expect(await landCells(page)).toBe(0);
});
