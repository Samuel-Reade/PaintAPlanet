import { expect, test, type Page } from '@playwright/test';
import { record } from '../support/record.ts';
import { choose, openPlanet, settled } from './planet.ts';

const percentile = (values: number[], share: number): number =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))]!;

/** Speed is measured with trees, peaks and clouds, because that view takes the most work. */
const naturalView = (page: Page): Promise<void> => page.locator('#layer label', { hasText: 'Natural' }).click();

test('brush responds within 100 ms and the climate settles within 2 s', async ({ page }) => {
  await openPlanet(page);
  await naturalView(page);
  await choose(page, 'raise');
  // Times each pointer move until the frame showing its effect has been drawn.
  await page.evaluate(() => {
    const { globe } = window.planet;
    const times = { response: [] as number[], settle: [] as number[] };
    let input: number | undefined, terrainReady = false, released: number | undefined;
    const canvas = document.querySelector('#globe')!;
    canvas.addEventListener('pointermove', (event) => {
      if ((event as PointerEvent).buttons === 1) input ??= event.timeStamp;
    }, true);
    canvas.addEventListener('pointerup', (event) => { released = event.timeStamp; }, true);
    const setTerrain = globe.setTerrain.bind(globe), render = globe.render.bind(globe);
    globe.setTerrain = (...args) => {
      setTerrain(...args);
      terrainReady = true;
    };
    globe.render = (seconds) => {
      render(seconds);
      if (!terrainReady || input === undefined) return;
      // Reading a pixel waits until the graphics chip has really finished.
      const gl = (canvas as HTMLCanvasElement).getContext('webgl2')!;
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      times.response.push(performance.now() - input);
      input = undefined;
      terrainReady = false;
    };
    new MutationObserver(() => {
      if (document.documentElement.dataset.climate !== 'settled' || released === undefined) return;
      times.settle.push(performance.now() - released);
      released = undefined;
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-climate'] });
    Object.assign(window, { times });
  });

  for (let n = 0; n < 10; n++) {
    await page.locator('#size').fill(String(15 + 5 * n));
    await page.mouse.move(450 + 25 * n, 150);
    await page.mouse.down();
    for (let step = 1; step <= 30; step++) {
      await page.mouse.move(450 + 25 * n + 2 * step, 150 + 9 * step);
      await page.waitForTimeout(10);
    }
    await page.mouse.up();
    await settled(page);
  }
  const { response, settle } = await page.evaluate(() => (window as unknown as { times: { response: number[]; settle: number[] } }).times);
  const worstResponse = Math.max(...response), worstSettle = Math.max(...settle);
  record('8-speed', {
    test: 8,
    title: 'Speed on the laptop',
    target: 'brush response under 100 ms; full climate within 2 s of release',
    measured: `brush median ${percentile(response, 0.5).toFixed(0)} ms, worst ${worstResponse.toFixed(0)} ms over ${response.length} moves; `
      + `climate median ${percentile(settle, 0.5).toFixed(0)} ms, worst ${worstSettle.toFixed(0)} ms over ${settle.length} strokes `
      + '(phone still to be measured by hand)',
    passed: worstResponse < 100 && worstSettle < 2000,
  });
  expect(response.length).toBeGreaterThan(100);
  expect(settle).toHaveLength(10);
  expect(worstResponse).toBeLessThan(100);
  expect(worstSettle).toBeLessThan(2000);
});

test('frame rate while idle, turning and sculpting', async ({ page }) => {
  await openPlanet(page);
  await naturalView(page);
  await choose(page, 'raise');
  await page.waitForTimeout(500);
  // The page may lower its own detail to keep up. That would hide a slow result, so it counts as a failure here.
  await page.evaluate(() => {
    const { governor } = window.planet;
    let level = governor.level;
    Object.assign(window, { leastDetail: level });
    Object.defineProperty(governor, 'level', {
      get: () => level,
      set: (next: number) => {
        level = next;
        Object.assign(window, { leastDetail: Math.max(next, (window as unknown as { leastDetail: number }).leastDetail) });
      },
    });
  });
  const framesDuring = async (action: () => Promise<void>): Promise<number[]> => {
    await page.evaluate(() => {
      const gaps: number[] = [];
      let last = 0;
      const tick = (now: number): void => {
        if (last) gaps.push(now - last);
        last = now;
        if (!(window as unknown as { stopFrames?: boolean }).stopFrames) requestAnimationFrame(tick);
      };
      Object.assign(window, { gaps, stopFrames: false });
      requestAnimationFrame(tick);
    });
    await action();
    return page.evaluate(() => {
      Object.assign(window, { stopFrames: true });
      return (window as unknown as { gaps: number[] }).gaps;
    });
  };
  const sweep = async (x: number, y: number, dx: number): Promise<void> => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let n = 0; n < 150; n++) {
      await page.mouse.move(x + dx * Math.sin(n / 12), y + 60 * Math.cos(n / 12));
      await page.waitForTimeout(12);
    }
    await page.mouse.up();
  };
  const results = {
    idle: await framesDuring(() => page.waitForTimeout(2000)),
    turning: await framesDuring(() => sweep(160, 400, 120)),
    sculpting: await framesDuring(() => sweep(620, 300, 100)),
  };
  const summary = Object.entries(results).map(([name, gaps]) =>
    `${name} ${(1000 / percentile(gaps, 0.5)).toFixed(0)} fps (slowest 5% of frames ${(1000 / percentile(gaps, 0.95)).toFixed(0)} fps)`);
  const leastDetail = await page.evaluate(() => (window as unknown as { leastDetail: number }).leastDetail);
  record('9-smoothness', {
    test: 9,
    title: 'Smoothness on the laptop',
    target: 'median near 60 fps while idle and turning, at full detail',
    measured: `${summary.join(', ')}, ${leastDetail === 0 ? 'full detail throughout' : `detail lowered to level ${leastDetail + 1} of 3`} (phone still to be measured by hand)`,
    passed: percentile(results.idle, 0.5) < 18 && percentile(results.turning, 0.5) < 18 && leastDetail === 0,
  });
  expect(percentile(results.turning, 0.5)).toBeLessThan(18);
  expect(leastDetail).toBe(0);
});
