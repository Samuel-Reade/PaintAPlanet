import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { gzipSync } from 'node:zlib';
import AxeBuilder from '@axe-core/playwright';
import { chromium, expect, test, type Page } from '@playwright/test';
import { record } from '../support/record.ts';
import { holdDetail, openPlanet, readState, settled, showNatural } from './planet.ts';

const LAND = { x: 540, y: 260 };

async function drag(page: Page, x: number, y: number, dx: number, dy: number): Promise<void> {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 14 });
  await page.mouse.up();
}

test('the first load stays under 2 MB compressed', async ({ page }) => {
  const sizes = new Map<string, Promise<number>>();
  page.on('response', (response) => {
    sizes.set(new URL(response.url()).pathname, response.body().then((body) => gzipSync(body).length, () => 0));
  });
  await openPlanet(page);
  await page.waitForLoadState('networkidle');
  const total = (await Promise.all(sizes.values())).reduce((sum, size) => sum + size, 0);
  const files = [...sizes.keys()];
  record('extra-load', {
    test: 9.5,
    label: 'Load',
    title: 'First load',
    target: 'under 2 MB compressed, without the optional Earth data',
    measured: `${(total / 1024).toFixed(0)} KB in ${files.length} files`,
    passed: total < 2 * 1024 * 1024,
  });
  expect(files.some((file) => file.endsWith('.js'))).toBe(true);
  // Fetched only when they are needed.
  expect(files.filter((file) => /elevation|still|meter/.test(file))).toEqual([]);
  expect(total).toBeLessThan(2 * 1024 * 1024);
});

test('without WebGL there is a message and a picture instead of a blank page', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('#still-message')).toContainText('WebGL 2, which this browser does not offer');
  const picture = page.locator('#still img');
  await expect(picture).toBeVisible();
  await expect.poll(() => picture.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1200);
  await expect(page.locator('#brush')).toBeHidden();
  await expect(page.locator('#world')).toBeHidden();
  expect(errors).toEqual([]);
});

test('without JavaScript there is a message and a picture too', async ({ browser }) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  await page.goto('/');
  await expect(page.locator('noscript .still, .still:not([hidden])').first()).toContainText('needs JavaScript');
  await page.close();
});

/** Takes the graphics chip away from the page, or gives it back. */
const useChip = (page: Page) => (action: 'loseContext' | 'restoreContext'): Promise<void> => page.evaluate((call) => {
  const gl = document.querySelector<HTMLCanvasElement>('#globe')!.getContext('webgl2')!;
  const held = window as unknown as { chip?: WEBGL_lose_context };
  held.chip ??= gl.getExtension('WEBGL_lose_context')!;
  held.chip[call]();
}, action);

/** The middle of the planet as it is drawn right now, RGBA bytes. */
const pixels = (page: Page): Promise<number[]> => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('#globe')!, gl = canvas.getContext('webgl2')!;
  window.planet.globe.render(0);
  const out = new Uint8Array(4 * 200 * 200);
  gl.readPixels(canvas.width / 2 - 100, canvas.height / 2 - 100, 200, 200, gl.RGBA, gl.UNSIGNED_BYTE, out);
  return [...out];
});
/** Mean difference between two pictures, from 0 to 255. */
const difference = (a: number[], b: number[]): number => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) / a.length;

test('the natural view comes back too, with the same land', async ({ page }) => {
  // Without motion, two pictures of the same land are the same.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = await openPlanet(page), chip = useChip(page);
  await holdDetail(page);
  await showNatural(page);
  await page.waitForTimeout(1000);
  const before = await pixels(page);
  expect(new Set(before).size).toBeGreaterThan(100);
  await chip('loseContext');
  await page.waitForTimeout(300);
  await chip('restoreContext');
  await expect.poll(async () => difference(before, await pixels(page))).toBeLessThan(2);
  expect(errors.filter((error) => !/context/i.test(error))).toEqual([]);
});

test('clouds and waves move in the natural view, unless the visitor asks for less motion', async ({ browser, baseURL }) => {
  // The clock that moves clouds and waves. It is private, so only its name ties this to nature.ts.
  const clock = (page: Page): Promise<number> => page.evaluate(() => (
    (window.planet.globe as unknown as { nature: { uniforms: { clock: { value: number } } } }).nature.uniforms.clock.value
  ));
  const change = async (reducedMotion: 'reduce' | 'no-preference'): Promise<{ picture: number; seconds: number }> => {
    const page = await browser.newPage({ reducedMotion, baseURL: baseURL! });
    await openPlanet(page);
    await holdDetail(page);
    await showNatural(page);
    await page.waitForTimeout(1000);
    const start = await clock(page), before = await pixels(page);
    await page.waitForTimeout(1000);
    const picture = difference(before, await pixels(page)), seconds = await clock(page) - start;
    await page.close();
    return { picture, seconds };
  };
  const [still, lively] = await Promise.all([change('reduce'), change('no-preference')]);
  expect(still.seconds).toBe(0);
  // Not quite zero: GitHub's graphics chips can round a few pixels differently from one frame to the next.
  expect(still.picture).toBeLessThan(0.001);
  expect(lively.seconds).toBeGreaterThan(0);
  expect(lively.picture).toBeGreaterThan(0.05);
});

test('the picture comes back after the graphics chip was taken away', async ({ page }) => {
  await openPlanet(page);
  const chip = useChip(page);
  /** How many different colours the middle of the planet shows. */
  const colours = () => page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#globe')!, gl = canvas.getContext('webgl2')!;
    window.planet.globe.render(0);
    const pixels = new Uint8Array(4 * 100 * 100);
    gl.readPixels(canvas.width / 2 - 50, canvas.height / 2 - 50, 100, 100, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return new Set(new Uint32Array(pixels.buffer)).size;
  });
  expect(await colours()).toBeGreaterThan(5);
  await chip('loseContext');
  await page.waitForTimeout(300);
  await chip('restoreContext');
  await expect.poll(colours).toBeGreaterThan(5);
  await expect(page.locator('#still')).toBeHidden();
  await drag(page, LAND.x, LAND.y, 20, 90);
  expect((await readState(page)).strokes).toBe(1);

  await chip('loseContext');
  await expect(page.locator('#still-message')).toHaveText('The graphics chip stopped drawing. Reload the page to go on.', { timeout: 10_000 });
});

test('nothing is drawn while the page is hidden', async ({ page }) => {
  await openPlanet(page);
  await page.evaluate(() => {
    const { globe } = window.planet, render = globe.render.bind(globe);
    Object.assign(window, { drawn: 0 });
    globe.render = (seconds) => {
      (window as unknown as { drawn: number }).drawn++;
      render(seconds);
    };
  });
  const drawnIn = async (ms: number): Promise<number> => {
    await page.evaluate(() => { (window as unknown as { drawn: number }).drawn = 0; });
    await page.waitForTimeout(ms);
    return page.evaluate(() => (window as unknown as { drawn: number }).drawn);
  };
  const hide = (hidden: boolean) => page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { value, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  expect(await drawnIn(400)).toBeGreaterThan(0);
  await hide(true);
  expect(await drawnIn(600)).toBe(0);
  await hide(false);
  expect(await drawnIn(400)).toBeGreaterThan(0);
  await drag(page, LAND.x, LAND.y, 20, 90);
  expect((await readState(page)).strokes).toBe(1);
});

test('without a graphics chip the planet is drawn more simply, and still works', async ({ baseURL }) => {
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, baseURL: baseURL! });
    const errors = await openPlanet(page);
    expect(await page.evaluate(() => window.planet.grid.cellCount)).toBe(10_242);
    expect(await page.evaluate(() => window.planet.governor.level)).toBe(2);
    await drag(page, 600, 170, 10, 200);
    await settled(page);
    expect((await readState(page)).strokes).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('visitors who ask for less motion get fades, not movement', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openPlanet(page);
  const result = await page.evaluate(async () => {
    const { globe } = window.planet;
    const { textures, targetLift } = globe as unknown as {
      textures: { lift: Float32Array; uniforms: { fade: { value: number } } }; targetLift: Float32Array;
    };
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const camera = globe.orbit.center;
    document.querySelector<HTMLButtonElement>('#new-world')!.click();
    await nextFrame();
    // The ground is where it belongs at once, and the view has cut to the new land without gliding.
    const unfinished = targetLift.filter((goal, i) => Math.abs(goal - textures.lift[i]!) > 1e-6).length;
    const arrived = globe.orbit.center;
    await new Promise((resolve) => setTimeout(resolve, 400));
    const later = globe.orbit.center;
    // Colours still fade when the climate changes.
    const fades: number[] = [];
    document.querySelector<HTMLButtonElement>('#spin')!.click();
    for (let n = 0; n < 240; n++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      fades.push(textures.uniforms.fade.value);
    }
    return { unfinished, moved: camera.some((v, k) => v !== arrived[k]), glided: later.some((v, k) => v !== arrived[k]), between: fades.filter((f) => f > 0 && f < 1).length };
  });
  expect(result).toMatchObject({ unfinished: 0, moved: true, glided: false });
  expect(result.between).toBeGreaterThan(0);
});

test('no accessibility rule is broken in any state of the page', async ({ page }) => {
  await openPlanet(page);
  const check = async (state: string): Promise<void> => {
    // Colours halfway through a transition are not the ones people read.
    await page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
    });
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
    expect(violations.map(({ id, nodes }) => `${state}: ${id} at ${nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  };
  await check('start');
  await page.mouse.click(LAND.x, LAND.y);
  await page.locator('#share').click();
  await expect(page.locator('#share-link')).toBeVisible();
  await check('card and share box');
  await page.locator('#look').click();
  for (const step of [0, 3, 4, 6]) {
    await page.locator('#steps summary').nth(step).click();
    await check(`lab step ${step + 1}`);
  }
  await page.locator('#close-lab').click();
  await page.setViewportSize({ width: 360, height: 640 });
  await check('phone');
  await page.locator('#look').evaluate((button) => (button as HTMLButtonElement).click());
  await check('phone lab');
});

test('every control can be reached and seen with the keyboard alone', async ({ page }) => {
  await openPlanet(page);
  // The view with the most controls: only it has clouds to switch.
  await page.locator('#layer label', { hasText: 'Natural' }).click();
  await page.locator('#globe').focus();
  await page.keyboard.press('Enter');
  await page.locator('#share').press('Enter');
  await expect(page.locator('#share-link')).toBeVisible();
  await page.locator('#look').press('Enter');
  const seen = new Set<string>(), unmarked: string[] = [];
  for (let n = 0; n < 80; n++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const at = document.activeElement as HTMLElement;
      if (at === document.body) return undefined;
      const marked = (element: Element | null): boolean => element !== null && getComputedStyle(element).outlineStyle !== 'none' && parseFloat(getComputedStyle(element).outlineWidth) >= 2;
      return { name: at.id || (at as HTMLInputElement).name || at.textContent!.trim(), isMarked: marked(at) || marked(at.closest('label')) };
    });
    // After the last control, focus leaves the page for one stop and comes back at the top.
    if (!stop) continue;
    seen.add(stop.name);
    if (!stop.isMarked) unmarked.push(stop.name);
  }
  expect(unmarked).toEqual([]);
  expect([...seen].sort()).toEqual([
    'globe', 'tool', 'size', 'strength', 'World', 'planet-name', 'sea', 'warmth', 'spin', 'living', 'blank-world', 'new-world', 'share', 'look', 'share-link', 'save-file', 'open-file',
    'layer', 'clouds', 'wind', 'sound', 'github', 'close-lab', '1. Elevation', '2. Ocean', '3. Temperature', '4. Wind', '5. Moisture and rain',
    '6. Rivers and lakes', '7. Biomes', '8. Growth', 'earth', 'close-place',
    // The key to the biomes, where each one can be picked.
    'Ocean', 'Sea ice', 'Lake', 'Ice', 'Tundra', 'Boreal forest', 'Temperate forest', 'Grassland', 'Desert', 'Savanna', 'Rainforest',
  ].sort());
});

test('sound is off until asked for, stays quiet, and follows the brush', async ({ page }) => {
  await page.addInitScript(() => {
    const Original = window.AudioContext;
    Object.assign(window, { contexts: [] as AudioContext[] });
    window.AudioContext = class extends Original {
      constructor() {
        super();
        (window as unknown as { contexts: AudioContext[] }).contexts.push(this);
      }
    };
  });
  const errors = await openPlanet(page);
  const states = () => page.evaluate(() => (window as unknown as { contexts: AudioContext[] }).contexts.map((context) => context.state));
  await drag(page, LAND.x, LAND.y, 20, 90);
  expect(await states()).toEqual([]);
  await page.locator('#sound').click();
  await expect.poll(states).toEqual(['running']);
  await drag(page, LAND.x, LAND.y, 40, 90);
  await page.locator('#sound').click();
  await expect(page.locator('#sound')).not.toBeChecked();
  await expect.poll(states).toEqual(['suspended']);
  await page.locator('#sound').click();
  await expect.poll(states).toEqual(['running']);
  expect(errors).toEqual([]);
});

test('the sound is a quiet wind, and a clear rumble that never clips', async ({ page }) => {
  // Plays the real sound code into a recording, much faster than real time.
  const source = stripTypeScriptTypes(readFileSync(new URL('../../src/ui/sound.ts', import.meta.url), 'utf8'));
  await page.addScriptTag({ type: 'module', content: `${source}\nwindow.Sound = Sound;` });
  await page.waitForFunction(() => 'Sound' in window);
  const levels = await page.evaluate(async () => {
    const { Sound } = window as unknown as { Sound: new () => { on: boolean; build: (context: BaseAudioContext) => void; rumble: () => void } };
    const context = new OfflineAudioContext(1, 40 * 44_100, 44_100), sound = new Sound();
    sound.build(context);
    sound.on = true;
    // The brush moves the ground 30 times a second, from 30 to 33 seconds.
    for (let n = 0; n < 90; n++) {
      void context.suspend(30 + n / 30).then(() => {
        sound.rumble();
        return context.resume();
      });
    }
    const samples = (await context.startRendering()).getChannelData(0);
    const decibels = (from: number, to: number) => {
      const part = samples.subarray(from * 44_100, to * 44_100);
      return 10 * Math.log10(part.reduce((sum, v) => sum + v * v, 0) / part.length);
    };
    return { wind: decibels(2, 30), rumble: decibels(31, 33), after: decibels(36, 40), peak: samples.reduce((most, v) => Math.max(most, Math.abs(v)), 0) };
  });
  console.log(`sound: wind ${levels.wind.toFixed(1)} dB, rumble ${levels.rumble.toFixed(1)} dB, after ${levels.after.toFixed(1)} dB, peak ${levels.peak.toFixed(2)}`);
  expect(levels.wind).toBeLessThan(-30);
  expect(levels.rumble).toBeGreaterThan(levels.wind + 6);
  expect(levels.after).toBeLessThan(-30);
  expect(levels.peak).toBeLessThan(0.7);
});
