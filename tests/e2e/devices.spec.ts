import { devices, expect, test, type BrowserContextOptions, type Page } from '@playwright/test';
import { launch, type Engine } from './engines.ts';
import { frameDrawn, openPlanet, readState, settled } from './planet.ts';

/** The panels and the hint that cover each other, or stick out of the screen. */
const clashes = (page: Page): Promise<string[]> => page.evaluate(() => {
  const boxes = ['#hint', '#brush', '#world', '#lab', '#place'].flatMap((id) => {
    const element = document.querySelector<HTMLElement>(id)!, { left, top, right, bottom } = element.getBoundingClientRect();
    return element.checkVisibility({ visibilityProperty: true }) && right > left && !element.classList.contains('gone') ? [{ id, left, top, right, bottom }] : [];
  });
  const found = boxes.filter((b) => b.left < 0 || b.top < 0 || b.right > innerWidth || b.bottom > innerHeight).map((b) => `${b.id} sticks out`);
  boxes.forEach((a, n) => {
    for (const b of boxes.slice(n + 1)) {
      if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) found.push(`${a.id} and ${b.id} overlap`);
    }
  });
  return found;
});

for (const [name, width, height, hasTouch] of [
  ['a phone on its side', 760, 360, true], ['an upright tablet', 820, 1180, true], ['a small laptop', 1100, 700, false], ['a large desktop', 2560, 1440, false],
] as const) {
  test(`the panels leave each other room on ${name}`, async ({ browser, baseURL }) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch, baseURL: baseURL! });
    const errors = await openPlanet(page);
    expect(await clashes(page), 'at the start').toEqual([]);
    await page.mouse.click(width / 2, height * 0.4);
    await expect(page.locator('#place')).toBeVisible();
    await frameDrawn(page);
    expect(await clashes(page), 'with a place card').toEqual([]);
    const world = page.locator('#world');
    if (await world.getAttribute('open') === null) await page.locator('#world summary').click();
    await page.locator('#look').click();
    await page.locator('#steps summary').nth(4).click();
    await expect(page.locator('#legend')).toBeInViewport({ ratio: 1 });
    await page.locator('#close-place').click();
    expect(await clashes(page), 'with the lab').toEqual([]);
    await page.locator('#earth').scrollIntoViewIfNeeded();
    await expect(page.locator('#earth')).toBeInViewport({ ratio: 1 });
    expect(errors).toEqual([]);
    await page.close();
  });
}

const { defaultBrowserType: _, ...iPhone } = devices['iPhone 14'];
const { defaultBrowserType: __, ...iPad } = devices['iPad (gen 7)'];
for (const [name, engine, options] of [
  ['Firefox', 'Firefox', { viewport: { width: 1280, height: 800 } }],
  ['Safari’s engine', 'WebKit', { viewport: { width: 1280, height: 800 } }],
  ['Safari’s engine on an iPhone screen', 'WebKit', iPhone],
  ['Safari’s engine on an iPad screen', 'WebKit', iPad],
] satisfies [string, Engine, BrowserContextOptions][]) {
  test(`sculpting, asking and the lab work in ${name}`, async ({ baseURL }) => {
    const browser = await launch(engine);
    try {
      const page = await browser.newPage({ ...options, baseURL: baseURL! });
      const errors = await openPlanet(page);
      const { width, height } = page.viewportSize()!;
      const before = await readState(page), x = width / 2, y = height * 0.25;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 6, y + height * 0.15, { steps: 14 });
      await page.mouse.up();
      await settled(page);
      const after = await readState(page);
      expect(after.strokes).toBe(1);
      expect(after.ground).not.toBe(before.ground);

      await page.mouse.click(x, y + 20);
      await expect(page.locator('#place-why')).toHaveText(/^[A-Z].*\.$/);
      if (await page.locator('#world').getAttribute('open') === null) await page.locator('#world summary').click();
      await page.locator('#look').click();
      await page.locator('#steps summary').nth(4).click();
      await expect(page.locator('#reading')).toHaveText(/^At the pin: [\d,]+ mm per year$/);
      await page.locator('#close-lab').click();
      await page.keyboard.press('ControlOrMeta+z');
      expect((await readState(page)).ground).toBe(before.ground);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
}
