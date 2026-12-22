import { expect, test, type Page } from '@playwright/test';
import { record } from '../support/record.ts';
import { choose, CONTINENT, openPlanet, readState, settled } from './planet.ts';

/** Over the main continent, and over the dark background. */
const LAND = { x: 600, y: 230 };
const SPACE = { x: 160, y: 500 };

async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number, button: 'left' | 'right' = 'left'): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 12 });
  await page.mouse.up({ button });
}

test('dragging land sculpts it and leaves the view alone', async ({ page }) => {
  const errors = await openPlanet(page);
  const before = await readState(page);
  await drag(page, LAND, 10, 120);
  const after = await readState(page);
  expect(after.strokes).toBe(1);
  expect(after.ground).not.toBe(before.ground);
  expect(after.camera).toEqual(before.camera);
  await expect(page.locator('#undo')).toBeEnabled();
  expect(errors).toEqual([]);
});

test('dragging the background or right-dragging turns the planet without touching it', async ({ page }) => {
  await openPlanet(page);
  let before = await readState(page);
  for (const [from, button] of [[SPACE, 'left'], [LAND, 'right']] as const) {
    await drag(page, from, 90, 20, button);
    const after = await readState(page);
    expect(after.camera).not.toEqual(before.camera);
    expect(after.ground).toBe(before.ground);
    before = after;
  }
});

test('the planet turns slowly until someone touches it', async ({ page }) => {
  await page.goto(CONTINENT);
  await settled(page);
  const start = await readState(page);
  await page.waitForTimeout(500);
  const later = await readState(page);
  expect(later.camera).not.toEqual(start.camera);
  await page.mouse.move(SPACE.x, SPACE.y);
  await page.mouse.down();
  await page.mouse.up();
  const stopped = await readState(page);
  await page.waitForTimeout(500);
  expect(await readState(page)).toEqual(stopped);
});

test('visitors who ask for less motion get a still planet', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(CONTINENT);
  await settled(page);
  const start = await readState(page);
  await page.waitForTimeout(500);
  expect(await readState(page)).toEqual(start);
});

test('a click changes nothing', async ({ page }) => {
  await openPlanet(page);
  const before = await readState(page);
  await page.mouse.click(LAND.x, LAND.y);
  await page.mouse.click(LAND.x + 40, LAND.y + 60);
  expect(await readState(page)).toEqual(before);
});

test('undo and redo work from buttons and shortcuts', async ({ page }) => {
  await openPlanet(page);
  const start = await readState(page);
  await drag(page, LAND, 10, 120);
  await choose(page, 'lower');
  await drag(page, LAND, 80, 20);
  const end = await readState(page);
  await page.locator('#undo').click();
  await page.keyboard.press('ControlOrMeta+z');
  expect((await readState(page)).ground).toBe(start.ground);
  await expect(page.locator('#undo')).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await page.locator('#redo').click();
  expect((await readState(page)).ground).toBe(end.ground);
  await settled(page);
});

test('the keyboard can turn the planet and sculpt it', async ({ page }) => {
  await openPlanet(page);
  const before = await readState(page);
  await page.locator('#globe').focus();
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(400);
  await page.keyboard.up('ArrowUp');
  const turned = await readState(page);
  expect(turned.camera).not.toEqual(before.camera);
  expect(turned.ground).toBe(before.ground);
  await page.keyboard.down(' ');
  await page.keyboard.down('ArrowRight');
  await page.waitForTimeout(500);
  await page.keyboard.up('ArrowRight');
  await page.keyboard.up(' ');
  const sculpted = await readState(page);
  expect(sculpted.strokes).toBe(1);
  expect(sculpted.points).toBeGreaterThan(2);
  for (const [key, tool] of [['1', 'land'], ['2', 'water'], ['3', 'river'], ['4', 'raise'], ['5', 'lower'], ['6', 'smooth']] as const) {
    await page.keyboard.press(key);
    await expect(page.locator(`#tools input[value="${tool}"]`)).toBeChecked();
  }
});

test('sea level, warmth and spin change the climate, one undo step each', async ({ page }) => {
  await openPlanet(page);
  const land = () => page.evaluate(() => window.planet.climate!.ocean.reduce((n, o) => n + 1 - o, 0));
  const before = await land();
  await page.locator('#sea').fill('600');
  await settled(page);
  expect(await land()).toBeLessThan(before);
  await page.locator('#warmth').fill('6');
  await page.locator('#spin').click();
  await settled(page);
  const settings = await page.evaluate(() => window.planet.session.settings);
  expect(settings).toEqual({ seaLevelM: 600, warmthC: 6, spin: -1, living: true });
  for (let n = 0; n < 3; n++) await page.locator('#undo').click();
  await expect(page.locator('#undo')).toBeDisabled();
  await settled(page);
  expect(await land()).toBe(before);
});

test('one drag across the wind makes a desert behind the mountains', async ({ page }) => {
  await openPlanet(page);
  await choose(page, 'raise');
  // The land straight behind the ridge: between its two ends, 150 to 1,000 km downwind.
  await page.evaluate(() => {
    const { grid, globe, climate } = window.planet;
    const north = globe.pick(600, 200)!, middle = globe.pick(603, 280)!, south = globe.pick(606, 360)!;
    const behind: number[] = [];
    for (let i = 0; i < grid.cellCount; i++) {
      const x = grid.centers[3 * i]!, y = grid.centers[3 * i + 1]!, z = grid.centers[3 * i + 2]!;
      if (climate!.ocean[i] || y > north[1] || y < south[1]) continue;
      // Kilometres west of the ridge; the trade winds here blow from the east.
      const west = 6371 * Math.sqrt(1 - y * y) * Math.sin(Math.atan2(middle[0], middle[2]) - Math.atan2(x, z));
      if (z * middle[2] + x * middle[0] > 0 && west > 150 && west < 1000) behind.push(i);
    }
    Object.assign(window, { behind });
  });
  const measure = () => page.evaluate(() => {
    const { climate } = window.planet;
    const { behind } = window as unknown as { behind: number[] };
    const share = (test: (i: number) => boolean) => behind.filter(test).length / behind.length;
    return {
      cells: behind.length,
      desert: share((i) => climate!.biome[i] === 8),
      rainMm: behind.reduce((sum, i) => sum + climate!.moisture.rainfallMm[i]!, 0) / behind.length,
    };
  });
  const before = await measure();
  await drag(page, { x: 600, y: 170 }, 6, 220);
  await settled(page);
  const after = await measure();
  record('extra-first-drag', {
    test: 1.5,
    title: 'One drag across the wind, with the living climate (beyond spec)',
    target: 'rain behind the ridge at least halves and desert there grows by 30 points',
    measured: `rain ${before.rainMm.toFixed(0)} to ${after.rainMm.toFixed(0)} mm a year, `
      + `desert ${(100 * before.desert).toFixed(0)}% to ${(100 * after.desert).toFixed(0)}% of ${before.cells} cells`,
    passed: after.rainMm <= before.rainMm / 2 && after.desert > before.desert + 0.3,
  });
  expect(before.cells).toBeGreaterThan(50);
  expect(after.rainMm).toBeLessThanOrEqual(before.rainMm / 2);
  expect(after.desert).toBeGreaterThan(before.desert + 0.3);
});
