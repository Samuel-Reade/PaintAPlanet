import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { record } from '../support/record.ts';
import { openPlanet, readState, settled } from './planet.ts';

// A phone. Chromium only, because real multi-touch input needs its protocol.
test.use({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

/** The page promises not to sculpt when the second finger lands this soon. SECOND_FINGER_MS in gestures.ts. */
const PROMISED_GAP_MS = 400;

interface Finger {
  id: number;
  x: number;
  y: number;
}

class Hand {
  private readonly page: Page;
  private readonly client: CDPSession;
  private fingers: Finger[] = [];
  private unanswered: Promise<unknown>[] = [];
  /** Off: touches go out by the clock, as real ones do, even if the page is too busy to answer. */
  waits = true;

  private constructor(page: Page, client: CDPSession) {
    this.page = page;
    this.client = client;
  }

  static async over(page: Page): Promise<Hand> {
    return new Hand(page, await page.context().newCDPSession(page));
  }

  async land(id: number, x: number, y: number): Promise<void> {
    this.fingers.push({ id, x, y });
    await this.send('touchStart');
  }

  async slide(dx: number, dy: number, spread = 0, steps = 10): Promise<void> {
    for (let n = 0; n < steps; n++) {
      this.fingers.forEach((finger, index) => {
        finger.x += (dx + (index === 0 ? -spread : spread)) / steps;
        finger.y += dy / steps;
      });
      await this.send('touchMove');
      await this.page.waitForTimeout(12);
    }
  }

  async lift(id: number): Promise<void> {
    this.fingers = this.fingers.filter((finger) => finger.id !== id);
    await this.send('touchEnd');
  }

  private async send(type: 'touchStart' | 'touchMove' | 'touchEnd'): Promise<void> {
    this.unanswered.push(this.client.send('Input.dispatchTouchEvent', { type, touchPoints: this.fingers.map((f) => ({ ...f })) }));
    if (this.waits) await Promise.all(this.unanswered.splice(0));
  }
}

test('one finger sculpts, and a tap does not', async ({ page }) => {
  const errors = await openPlanet(page);
  const hand = await Hand.over(page);
  const before = await readState(page);
  await hand.land(1, 180, 200);
  await hand.lift(1);
  expect(await readState(page)).toEqual(before);
  await hand.land(1, 180, 160);
  await page.waitForTimeout(90);
  await hand.slide(10, 90);
  await hand.lift(1);
  const after = await readState(page);
  expect(after.strokes).toBe(1);
  expect(after.camera).toEqual(before.camera);
  expect(errors).toEqual([]);
});

test('a quick tap is still a tap when the page freezes for a moment', async ({ page }) => {
  await openPlanet(page);
  const hand = await Hand.over(page);
  const before = await readState(page);
  await page.evaluate(() => {
    setTimeout(() => {
      for (const end = performance.now() + 700; performance.now() < end;);
    }, 30);
  });
  await page.waitForTimeout(60);
  await hand.land(1, 180, 200);
  await hand.lift(1);
  await expect(page.locator('#place')).toBeVisible();
  expect(await readState(page)).toEqual(before);
});

test('two-finger turns never sculpt, however unevenly the fingers land', async ({ page }) => {
  await openPlanet(page);
  const hand = await Hand.over(page);
  await page.evaluate(() => {
    const landings: number[] = [];
    Object.assign(window, { landings });
    document.querySelector('#globe')!.addEventListener('pointerdown', (event) => landings.push(event.timeStamp), true);
  });
  const attempts = 40;
  const gaps: number[] = [];
  let turned = 0, accidents = 0, late = 0;
  let before = await readState(page);
  for (let n = 0; n < attempts;) {
    // The second finger lands 0 to 234 ms late, and the first may already be sliding.
    const delay = n * 6, slidesFirst = n % 2 === 1;
    const landed = performance.now();
    hand.waits = false;
    await hand.land(1, 150, 220);
    if (slidesFirst) await hand.slide(14, 6, 0, 2);
    await page.waitForTimeout(Math.max(0, delay - (performance.now() - landed)));
    await hand.land(2, 240, 230);
    hand.waits = true;
    await hand.slide(n % 4 < 2 ? 40 : -40, 10, n % 3 === 0 ? 12 : 0, 5);
    await hand.lift(1);
    await hand.slide(25, 25, 0, 2);
    await hand.lift(2);
    const last = before;
    before = await readState(page);
    const gap = await page.evaluate(() => {
      const [first, second] = (window as unknown as { landings: number[] }).landings.splice(0);
      return second! - first!;
    });
    // If the machine still delivers the second finger too late, the page rightly sees one finger
    // sculpting, and that turn says nothing about uneven landings. Do it again.
    if (gap > PROMISED_GAP_MS) {
      expect(++late, 'the machine is too slow to land two fingers together').toBeLessThanOrEqual(attempts);
      continue;
    }
    gaps.push(gap);
    if (before.ground !== last.ground || before.strokes > last.strokes) accidents++;
    if (before.camera.some((v, k) => v !== last.camera[k])) turned++;
    n++;
  }
  record('extra-touch', {
    test: 8.5,
    title: 'Touch: two-finger turns do not sculpt (beyond spec)',
    target: 'no accidental edits in 40 turns with fingers landing 0 to 234 ms apart',
    measured: `${accidents} accidental edits, ${turned} of ${attempts} turned the planet; the fingers really landed `
      + `${Math.min(...gaps).toFixed(0)} to ${Math.max(...gaps).toFixed(0)} ms apart, ${late} late turns repeated`,
    passed: accidents === 0 && turned === attempts,
  });
  expect(accidents).toBe(0);
  expect(turned).toBe(attempts);
});

test('one finger on the background turns, and pinching zooms', async ({ page }) => {
  await openPlanet(page);
  const hand = await Hand.over(page);
  const before = await readState(page);
  await hand.land(1, 20, 500);
  await hand.slide(60, 0);
  await hand.lift(1);
  const turned = await readState(page);
  expect(turned.camera).not.toEqual(before.camera);
  const distance = () => page.evaluate(() => (window.planet.globe.orbit as unknown as { distance: number }).distance);
  const far = await distance();
  await hand.land(1, 150, 230);
  await hand.land(2, 220, 230);
  await hand.slide(0, 0, 50);
  await hand.lift(1);
  await hand.lift(2);
  expect(await distance()).toBeLessThan(far);
  expect((await readState(page)).ground).toBe(before.ground);
  await settled(page);
});

test('a tap explains the place, one panel at a time', async ({ page }) => {
  const errors = await openPlanet(page);
  await page.touchscreen.tap(180, 215);
  const card = page.locator('#place');
  await expect(card).toBeVisible();
  await expect(page.locator('#place-why')).toHaveText(/^[A-Z].*\.$/);
  // The card docks between the planet and the tray, clear of the pin.
  const box = (await card.boundingBox())!, tray = (await page.locator('#brush').boundingBox())!;
  expect(box.y).toBeGreaterThan(230);
  expect(box.y + box.height).toBeLessThanOrEqual(tray.y);
  await page.locator('#world summary').tap();
  await expect(card).toBeHidden();
  await page.touchscreen.tap(60, 300);
  await expect(card).toBeVisible();
  await expect(page.locator('#world')).not.toHaveAttribute('open');

  await page.locator('#world summary').tap();
  await page.locator('#look').tap();
  await expect(card).toBeHidden();
  await page.locator('#steps summary').nth(4).tap();
  await expect(page.locator('#reading')).toHaveText(/^At the pin: [\d,]+ mm per year$/);
  await expect(page.locator('#steps details[open] p')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#legend')).toBeInViewport({ ratio: 1 });
  await page.locator('#close-lab').tap();
  await expect(card).toBeVisible();
  await page.locator('#close-place').tap();
  await expect(card).toBeHidden();
  expect(errors).toEqual([]);
});

test('every control fits a 360 px phone and is big enough to press', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openPlanet(page);
  const all = page.locator('button, #tools label, #biomes label, #layer label, .switch, input[type="range"], #share-link, #planet-name, summary');
  const check = async (): Promise<void> => {
    for (const control of await all.all()) {
      if (!await control.isVisible()) continue;
      await control.scrollIntoViewIfNeeded();
      const box = (await control.boundingBox())!;
      const name = await control.evaluate((e) => {
        e.setAttribute('data-checked', '');
        return e.id || e.textContent!.trim();
      });
      expect(box.x, name).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, name).toBeLessThanOrEqual(360);
      expect(box.height, name).toBeGreaterThanOrEqual(24);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  };
  await page.touchscreen.tap(180, 180);
  await check();
  await page.locator('#world summary').click();
  await page.locator('#share').click();
  // Only this view has clouds to switch.
  await page.locator('#layer label', { hasText: 'Natural' }).click();
  await check();
  await page.locator('#look').click();
  await check();
  // Nothing may escape the check by being hidden the whole time.
  expect(await all.evaluateAll((controls) => controls.filter((e) => !e.hasAttribute('data-checked')).map((e) => e.id || e.textContent)))
    .toEqual([]);
});
