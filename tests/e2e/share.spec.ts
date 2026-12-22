import { expect, test, type Page } from '@playwright/test';
import { FORMAT_VERSION } from '../../src/share/codec.ts';
import { withChecksum } from '../support/checksum.ts';
import { record } from '../support/record.ts';
import { ENGINES, launch, type Engine } from './engines.ts';
import { BLANK, choose, openPlanet, readState, settled } from './planet.ts';

const LAND = { x: 600, y: 170 };

async function drag(page: Page, x: number, y: number, dx: number, dy: number): Promise<void> {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 14 });
  await page.mouse.up();
}

async function shareLink(page: Page): Promise<string> {
  await page.locator('#share').click();
  await expect(page.locator('#share-link')).toBeVisible();
  return page.locator('#share-link').inputValue();
}

const biomes = (page: Page): Promise<number[]> => page.evaluate(() => Array.from(window.planet.climate!.biome));

/** A hash of every number the simulation produced, so one differing bit shows. */
const digest = (page: Page): Promise<string> => page.evaluate(async () => {
  const { heightM, ocean, temperatureC, biome, wind, moisture, hydrology } = window.planet.climate!;
  const fields = [
    heightM, ocean, temperatureC, biome, wind.velocity, wind.slope, moisture.rainfallMm, moisture.vapourMm, moisture.upliftMmS,
    hydrology.surfaceM, hydrology.downstream, hydrology.dischargeM3S, hydrology.lake, hydrology.river,
  ];
  const bytes = await new Blob(fields.map((f) => new Uint8Array(f.buffer, f.byteOffset, f.byteLength) as BlobPart)).arrayBuffer();
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
});

interface Shared {
  readonly name: string;
  readonly link: string;
  readonly biome: number[];
  readonly digest: string;
}

/** Makes four worlds with the real controls: a gentle edit, a wild one, Earth, and one drawn from open sea. */
async function makeWorlds(page: Page): Promise<Shared[]> {
  const worlds: Shared[] = [];
  const keep = async (name: string): Promise<void> => {
    await settled(page);
    worlds.push({ name, link: await shareLink(page), biome: await biomes(page), digest: await digest(page) });
  };
  await openPlanet(page);
  await choose(page, 'raise');
  await drag(page, LAND.x, LAND.y, 6, 220);
  await keep('one ridge');

  await page.locator('#new-world').click();
  await page.locator('#sea').fill('250');
  await page.locator('#warmth').fill('-3');
  await page.locator('#spin').click();
  await page.waitForTimeout(1200);
  await page.locator('#size').fill('34');
  for (const [tool, x, y, dx, dy] of [
    ['raise', 520, 200, 200, 120], ['lower', 700, 380, -160, 60], ['raise', 480, 420, 260, -40], ['smooth', 560, 260, 140, 90],
  ] as const) {
    await choose(page, tool);
    await drag(page, x, y, dx, dy);
  }
  await keep('many edits');

  await page.locator('#look').click();
  await page.locator('#earth').click();
  await expect.poll(() => page.evaluate(() => window.planet.session.world.seed)).toBe(0);
  await page.locator('#close-lab').click();
  await settled(page);
  await page.waitForTimeout(1500);
  await drag(page, 600, 300, 60, 30);
  await keep('edited Earth');

  await openPlanet(page, BLANK);
  await page.locator('#size').fill('45');
  await drag(page, 540, 260, 180, 130);
  await page.locator('#size').fill('20');
  for (const [biome, x, y, dx, dy] of [['Desert', 560, 270, 60, 40], ['Rainforest', 640, 330, 50, 40], ['Lake', 600, 320, 8, 6]] as const) {
    await page.locator('#biomes label', { hasText: biome }).click();
    await drag(page, x, y, dx, dy);
  }
  await choose(page, 'river');
  await drag(page, 650, 330, 130, -60);
  await choose(page, 'water');
  await drag(page, 700, 460, -20, -60);
  await keep('drawn from open sea');
  return worlds;
}

for (const engine of Object.keys(ENGINES) as Engine[]) {
  test(`shared worlds reopen the same in ${engine}`, async ({ page, baseURL }) => {
    const worlds = await makeWorlds(page);
    const browser = await launch(engine);
    const errors: string[] = [];
    const results: { name: string; same: number; identical: boolean }[] = [];
    try {
      for (const { name, link, biome, digest: original } of worlds) {
        const guest = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        guest.on('pageerror', (error) => errors.push(error.message));
        await guest.goto(link);
        // Earth's terrain arrives after the page does.
        await expect.poll(() => guest.evaluate(() => window.planet?.session.world.strokes.length), { timeout: 20_000 }).toBeGreaterThan(0);
        await settled(guest);
        const reopened = await biomes(guest);
        expect(reopened).toHaveLength(biome.length);
        const same = reopened.filter((b, i) => b === biome[i]).length / biome.length;
        results.push({ name, same, identical: await digest(guest) === original });
        await guest.close();
      }
    } finally {
      await browser.close();
    }
    const worst = Math.min(...results.map((r) => r.same));
    record(`7-share-${engine.toLowerCase()}`, {
      test: 7,
      title: `Shared worlds in ${engine} ${browser.version()}`,
      target: 'at least 99% matching biomes in a world made in Chromium',
      measured: `${results.map((r) => `${r.name} ${(100 * r.same).toFixed(2)}%${r.identical ? ' (every number identical)' : ''}`).join(', ')}; `
        + `links of ${worlds.map((w) => w.link.length - baseURL!.length).join(', ')} characters`,
      passed: worst >= 0.99,
    });
    if (engine === 'Chromium') {
      record('6-determinism-browser', {
        test: 6,
        title: 'Determinism in the browser',
        target: 'identical results on the same machine and browser',
        measured: `${results.filter((r) => r.identical).length} of ${results.length} worlds identical in every output field when reopened in a second browser process`,
        passed: results.every((r) => r.identical),
      });
      expect(results.every((r) => r.identical)).toBe(true);
    }
    expect(errors).toEqual([]);
    expect(worst).toBeGreaterThanOrEqual(0.99);
  });
}

test('the share button copies the link it shows', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const errors = await openPlanet(page);
  const link = await shareLink(page);
  await expect(page.locator('#share-status')).toHaveText('Link copied. It rebuilds this world.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  // An edit makes the link on display out of date, so it goes away.
  await drag(page, LAND.x, LAND.y, 10, 90);
  await expect(page.locator('#share-box')).toBeHidden();
  expect(errors).toEqual([]);
});

test('a planet takes its name along in links and files', async ({ page, browser }) => {
  const errors = await openPlanet(page);
  const name = page.locator('#planet-name');
  await page.locator('#share').click();
  await name.click();
  // Digits and brackets are also shortcuts for the brush.
  await page.keyboard.type('Zorb [3]');
  await expect(page.locator('#share-box')).toBeHidden();
  await expect(page.locator('#tools [value="land"]')).toBeChecked();
  // Straight to the button, without Enter.
  const link = await shareLink(page);
  await expect(page).toHaveTitle('Zorb [3] · Paint A Planet');
  const download = page.waitForEvent('download');
  await page.locator('#save-file').click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('paint-a-planet-Zorb-3.planet');

  const guest = await (await browser.newContext()).newPage();
  await openPlanet(guest, link);
  await expect(guest.locator('#planet-name')).toHaveValue('Zorb [3]');
  await expect(guest.locator('#hint')).toHaveText('Welcome to Zorb [3].');
  await expect(guest).toHaveTitle('Zorb [3] · Paint A Planet');
  // Another planet starts without a name, and undo brings the old one back.
  await guest.locator('#new-world').click();
  await expect(guest.locator('#planet-name')).toHaveValue('');
  await expect(guest).toHaveTitle('Paint A Planet');
  await guest.locator('#undo').click();
  await expect(guest.locator('#planet-name')).toHaveValue('Zorb [3]');
  await guest.context().close();

  await name.fill('Other');
  await name.press('Enter');
  await expect(name).not.toBeFocused();
  await page.locator('#undo').click();
  await expect(name).toHaveValue('Zorb [3]');
  await page.locator('#new-world').click();
  await page.locator('#file').setInputFiles(await saved.path());
  await expect(name).toHaveValue('Zorb [3]');
  // A drag that takes the focus from the field keeps both the name and the stroke.
  await name.fill('Last');
  await drag(page, LAND.x, LAND.y, 10, 90);
  await expect(page).toHaveTitle('Last · Paint A Planet');
  expect((await readState(page)).strokes).toBe(1);
  expect(errors).toEqual([]);
});

test('without clipboard access the link is there to copy by hand', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('no')) } });
  });
  await openPlanet(page);
  await page.locator('#share').click();
  await expect(page.locator('#share-status')).toHaveText('Copy this link to share the world.');
  await expect(page.locator('#share-link')).toBeFocused();
});

test('a world too large for a link becomes a file, with every edit in it', async ({ page, browser }) => {
  await openPlanet(page);
  // Hours of sculpting, made quickly: 600 wandering strokes through the same session the mouse uses.
  await page.evaluate(() => {
    const { session } = window.planet;
    let seed = 1;
    const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let n = 0; n < 600; n++) {
      session.beginStroke({ tool: (['raise', 'lower', 'smooth'] as const)[n % 3]!, radius: 10 + (n % 8), strength: 1 + (n % 10) });
      let lat = random() * 2 - 1, lon = random() * 6.28;
      for (let k = 0; k < 14; k++) {
        lat += (random() - 0.5) * 0.12;
        lon += (random() - 0.5) * 0.12;
        session.moveBrush(Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon));
      }
      session.endStroke();
    }
  });
  const before = await readState(page);
  expect(before.strokes).toBe(600);
  await page.locator('#share').click();
  await expect(page.locator('#share-status')).toHaveText('This world has too many edits for a link. Save it as a file instead. Nothing is left out.');
  await expect(page.locator('#share-link')).toBeHidden();
  const download = page.waitForEvent('download');
  await page.locator('#save-file').click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('paint-a-planet-53.planet');

  const guest = await (await browser.newContext()).newPage();
  await openPlanet(guest);
  await guest.locator('#share').click();
  await guest.locator('#file').setInputFiles(await saved.path());
  await expect.poll(async () => (await readState(guest)).strokes, { timeout: 30_000 }).toBe(600);
  const after = await readState(guest);
  expect(after.points).toBe(before.points);
  expect(after.ground).toBe(before.ground);
  await settled(guest);
  await guest.context().close();
});

test('bad links and files get a friendly message and a working planet', async ({ page }) => {
  const errors = await openPlanet(page, BLANK);
  const good = new URL(await shareLink(page)).hash;
  const fresh = await readState(page);
  const middle = Math.floor(good.length / 2);
  const newer = withChecksum(Uint8Array.from([FORMAT_VERSION + 1, ...Buffer.from(good.slice(7), 'base64url').subarray(1, -2)]));
  for (const [name, fragment, message] of [
    ['cut short', good.slice(0, -4), 'damaged or incomplete'],
    ['one letter changed', good.slice(0, middle) + (good[middle] === 'A' ? 'B' : 'A') + good.slice(middle + 1), 'damaged or incomplete'],
    ['empty', '#world=', 'damaged or incomplete'],
    ['not a link at all', '#world=<script>alert(1)</script>', 'damaged or incomplete'],
    ['far too long', `#world=${'A'.repeat(20_000)}`, 'too long'],
    ['made by a newer version', `#world=${Buffer.from(newer).toString('base64url')}`, 'newer version of Paint A Planet'],
  ] as const) {
    await page.goto('about:blank');
    await page.goto(`/${fragment}`);
    await settled(page);
    await expect(page.locator('#hint'), name).toContainText('Here is a fresh planet instead.');
    await expect(page.locator('#hint'), name).toContainText(message);
    expect((await readState(page)).ground, name).toBe(fresh.ground);
  }
  for (const [name, content, message] of [
    ['notes.planet', 'hello', 'damaged or incomplete'], ['huge.planet', 'x'.repeat(1_100_000), 'too large'], ['empty.planet', '', 'damaged or incomplete'],
  ] as const) {
    await page.locator('#hint').evaluate((hint) => { hint.textContent = ''; });
    await page.locator('#file').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) });
    await expect(page.locator('#hint'), name).toContainText(message);
    expect((await readState(page)).ground, name).toBe(fresh.ground);
  }
  // The planet still takes edits afterwards.
  await page.evaluate(() => window.planet.faceMainland());
  await drag(page, LAND.x, LAND.y, 10, 90);
  expect((await readState(page)).strokes).toBe(1);
  expect(errors).toEqual([]);
});

test('a link pasted into an open planet replaces the world, and undo brings the old one back', async ({ page }) => {
  await openPlanet(page);
  const plain = await readState(page);
  await drag(page, LAND.x, LAND.y, 6, 200);
  const edited = await readState(page);
  const fragment = new URL(await shareLink(page)).hash;
  await page.locator('#undo').click();
  expect((await readState(page)).ground).toBe(plain.ground);
  await page.evaluate((hash) => { location.hash = hash; }, fragment);
  await expect.poll(async () => (await readState(page)).ground).toBe(edited.ground);
  await page.locator('#undo').click();
  expect((await readState(page)).ground).toBe(plain.ground);
  await settled(page);
});

test('if Earth cannot be downloaded the visitor is told, and keeps their world', async ({ page }) => {
  await page.route('**/*.bin', (route) => route.abort());
  await openPlanet(page);
  const before = await readState(page);
  await page.locator('#look').click();
  await page.locator('#earth').click();
  await expect(page.locator('#hint')).toHaveText('That world could not be loaded. Check your connection and try again.');
  expect((await readState(page)).ground).toBe(before.ground);
  await page.unroute('**/*.bin');
  await page.locator('#earth').click();
  await expect.poll(() => page.evaluate(() => window.planet.session.world.seed)).toBe(0);
  await settled(page);
});
