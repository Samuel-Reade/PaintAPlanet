import { expect, test, type Page } from '@playwright/test';
import { choose, frameDrawn, openPlanet, readState, settled } from './planet.ts';

const LAND = { x: 540, y: 260 };

/** What the simulation says about the cell under a screen position. */
const simulated = (page: Page, at: { x: number; y: number }) => page.evaluate(({ x, y }) => {
  const { globe, grid, climate } = window.planet;
  const [px, py, pz] = globe.pick(x, y)!;
  let cell = 0, closest = -2;
  for (let i = 0; i < grid.cellCount; i++) {
    const dot = px * grid.centers[3 * i]! + py * grid.centers[3 * i + 1]! + pz * grid.centers[3 * i + 2]!;
    if (dot > closest) [cell, closest] = [i, dot];
  }
  const whole = (value: number): string => Math.round(value).toLocaleString('en');
  return {
    height: `${whole(climate!.heightM[cell]!)} m`,
    temperature: `${climate!.temperatureC[cell]!.toFixed(1)} °C`,
    rain: `${whole(climate!.moisture.rainfallMm[cell]!)} mm`,
  };
}, at);

const card = (page: Page) => page.locator('#place');

test('a click explains the place, with the simulation\'s own numbers', async ({ page }) => {
  const errors = await openPlanet(page);
  const before = await readState(page);
  await page.mouse.click(LAND.x, LAND.y);
  const truth = await simulated(page, LAND);
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator('dd')).toHaveText([truth.height, truth.temperature, `${truth.rain} a year`]);
  await expect(page.locator('#place-title')).not.toBeEmpty();
  await expect(page.locator('#place-why')).toHaveText(/^[A-Z].*\.$/);
  expect(await readState(page)).toEqual(before);
  // The pin marks the spot that was clicked, and the card does not cover it.
  await frameDrawn(page);
  const pin = (await page.locator('#pin').boundingBox())!, box = (await card(page).boundingBox())!;
  expect(Math.abs(pin.x + pin.width / 2 - LAND.x)).toBeLessThan(3);
  expect(Math.abs(pin.y + pin.height / 2 - LAND.y)).toBeLessThan(3);
  expect(box.x > LAND.x || box.x + box.width < LAND.x).toBe(true);
  await page.locator('#close-place').click();
  await expect(card(page)).toBeHidden();
  await expect(page.locator('#pin')).toBeHidden();
  expect(errors).toEqual([]);
});

test('raising mountains upwind changes what the card says', async ({ page }) => {
  await openPlanet(page);
  await page.mouse.click(LAND.x, LAND.y);
  const rain = card(page).locator('dd').nth(2);
  const wet = await rain.textContent();
  await choose(page, 'raise');
  await page.mouse.move(620, 170);
  await page.mouse.down();
  await page.mouse.move(626, 390, { steps: 22 });
  await page.mouse.up();
  await settled(page);
  await expect(rain).not.toHaveText(wet!);
  const truth = await simulated(page, LAND);
  await expect(rain).toHaveText(`${truth.rain} a year`);
  await expect(page.locator('#place-why')).toHaveText(
    new RegExp(`^Dry because the mountains to the (north|south)?east catch the rain first: up to [\\d,]+ mm a year falls there, and ${truth.rain} here\\.$`),
  );
});

test('the pin stays on its place when the planet turns, and hides behind it', async ({ page }) => {
  await openPlanet(page);
  await page.mouse.click(LAND.x, LAND.y);
  const title = await page.locator('#place-title').textContent();
  const pinX = async (): Promise<number> => (await page.locator('#pin').boundingBox())!.x;
  // The pin reaches its place when the next frame is drawn.
  await frameDrawn(page);
  const before = await pinX();
  await page.evaluate(() => window.planet.globe.orbit.turnBy(0.2, 0));
  await expect.poll(pinX).toBeLessThan(before - 20);
  await expect(page.locator('#place-title')).toHaveText(title!);
  await page.evaluate(() => window.planet.globe.orbit.turnBy(2.6, 0));
  await expect(page.locator('#pin')).toHaveClass(/behind/);
});

test('the keyboard can ask about a place and dismiss the answer', async ({ page }) => {
  await openPlanet(page);
  await page.locator('#globe').focus();
  await page.keyboard.press('Enter');
  await expect(card(page)).toBeVisible();
  await expect(page.locator('#place-why')).toHaveText(/\.$/);
  await expect(page.locator('#globe')).toBeFocused();
  expect((await readState(page)).strokes).toBe(0);
  await page.keyboard.press('Escape');
  await expect(card(page)).toBeHidden();
});

test('the lab shows a map, a scale with its unit, and a reading in words for each step', async ({ page }) => {
  const errors = await openPlanet(page);
  await page.mouse.click(LAND.x, LAND.y);
  await page.locator('#look').click();
  const lab = page.locator('#lab');
  await expect(lab).toBeVisible();
  await expect(lab).toContainText('This is a simplified, believable climate, not a scientific forecast.');
  await expect(lab.locator('#steps summary')).toHaveCount(8);
  await page.mouse.move(20, 780);
  for (const [step, layer, unit, reading] of [
    ['1. Elevation', 'height', 'metres above sea level', /^At the pin: -?[\d,]+ m$/],
    ['3. Temperature', 'temperature', '°C, average over the year', /^At the pin: -?[\d.]+ °C$/],
    ['4. Wind', 'wind', 'metres per second', /^At the pin: [\d.]+ m\/s from the (north|south|east|west)+$/],
    ['5. Moisture and rain', 'rainfall', 'mm per year', /^At the pin: [\d,]+ mm per year$/],
    ['6. Rivers and lakes', 'rivers', 'cubic metres per second', /^At the pin: [\d,]+ m³\/s$/],
  ] as const) {
    await lab.locator('summary', { hasText: step }).click();
    await expect(lab.locator('details[open]')).toHaveCount(1);
    await expect(lab.locator('details[open] p')).toBeVisible();
    await expect(page.locator(`#layer input[value="${layer}"]`)).toBeChecked();
    await expect(lab.locator('#legend')).toHaveAttribute('data-unit', unit);
    expect(await lab.locator('#legend li').count()).toBeGreaterThanOrEqual(5);
    await expect(lab.locator('#reading')).toHaveText(reading);
  }
  await page.locator('#close-lab').click();
  await expect(lab).toBeHidden();
  await expect(page.locator('#look')).toBeFocused();
  await expect(page.locator('#layer input[value="biome"]')).toBeChecked();
  await expect(page.locator('#world #legend')).toBeVisible();
  expect(errors).toEqual([]);
});

test('the page shows bare cells, and only the natural view adds trees, peaks and clouds', async ({ page }) => {
  await openPlanet(page);
  const hasScenery = () => page.evaluate(() => (window.planet.globe as unknown as { scenery: { group: { visible: boolean } } }).scenery.group.visible);
  const show = (layer: string) => page.locator('#layer label', { has: page.locator(`[value="${layer}"]`) }).click();
  await expect(page.locator('#layer input[value="biome"]')).toBeChecked();
  await expect(page.locator('#legend')).toContainText('Rainforest');
  expect(await hasScenery()).toBe(false);
  await expect(page.locator('#clouds')).toBeHidden();
  await show('natural');
  expect(await hasScenery()).toBe(true);
  await expect(page.locator('#clouds')).toBeVisible();
  for (const layer of ['height', 'temperature', 'wind', 'rainfall', 'rivers', 'biome']) {
    await show(layer);
    expect(await hasScenery(), layer).toBe(false);
  }
  // Neither a new climate nor the lab may bring the trees back.
  await page.locator('#new-world').click();
  await settled(page);
  expect(await hasScenery()).toBe(false);
  await page.locator('#look').click();
  for (const step of await page.locator('#steps summary').all()) {
    await step.click();
    expect(await hasScenery(), (await step.textContent())!).toBe(false);
  }
  await page.locator('#close-lab').click();
  expect(await hasScenery()).toBe(false);
});

test('the lab and its maps work from the keyboard alone', async ({ page }) => {
  await openPlanet(page);
  await page.locator('#look').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#lab')).toBeVisible();
  await page.locator('#steps summary').nth(3).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#layer input[value="wind"]')).toBeChecked();
  await page.locator('#layer input[value="wind"]').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#layer input[value="rainfall"]')).toBeChecked();
  // With no pointer on the planet, the reading is for the place under the keyboard's brush.
  await page.locator('#globe').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#reading')).toHaveText(/^Under the brush: [\d,]+ mm per year$/);
  await page.locator('#close-lab').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#lab')).toBeHidden();
});

test('the Earth button loads real terrain, and it looks like Earth', async ({ page }) => {
  const errors = await openPlanet(page);
  await page.locator('#look').click();
  await page.locator('#earth').click();
  await expect.poll(() => page.evaluate(() => window.planet.session.world.seed)).toBe(0);
  await settled(page);
  const isLand = (lat: number, lon: number): Promise<boolean> => page.evaluate(([a, o]) => {
    const { grid, climate } = window.planet;
    const at = [Math.cos(a!) * Math.sin(o!), Math.sin(a!), Math.cos(a!) * Math.cos(o!)] as const;
    let cell = 0, closest = -2;
    for (let i = 0; i < grid.cellCount; i++) {
      const dot = at[0] * grid.centers[3 * i]! + at[1] * grid.centers[3 * i + 1]! + at[2] * grid.centers[3 * i + 2]!;
      if (dot > closest) [cell, closest] = [i, dot];
    }
    return climate!.ocean[cell] === 0;
  }, [(lat * Math.PI) / 180, (lon * Math.PI) / 180]);
  // Chad, Kansas, central Australia, Siberia; then mid-Atlantic, mid-Pacific, Indian Ocean.
  for (const [lat, lon] of [[15, 19], [39, -98], [-25, 134], [62, 100]] as const) expect(await isLand(lat, lon)).toBe(true);
  for (const [lat, lon] of [[30, -45], [0, -150], [-30, 80]] as const) expect(await isLand(lat, lon)).toBe(false);
  await page.locator('#undo').click();
  expect(await page.evaluate(() => window.planet.session.world.seed)).toBe(53);
  expect(errors).toEqual([]);
});
