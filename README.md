# Pocket Planet

![On a planet of open sea, a drag draws an island. A desert and grassland are painted on, a mountain range is raised, and two rivers are drawn from it down to the coast](docs/demo.gif)

**Live site:** [paintaplanet.com](https://paintaplanet.com)

Draw a small 3D world by hand. It starts as open sea: draw land and water, pick a
biome and paint it on, raise mountains, and run rivers down to the coast.

Then switch on **Living climate**, and wind and rain take over wherever you did not
paint. Raise a mountain range and a desert forms behind it. Nobody painted that
desert, and no rule asks for it: the air lost its water climbing the mountains.

Everything runs in your browser. There is no server, account or tracking.

This is a simplified, believable climate. It is not a scientific forecast.

## Run it

```sh
npm install
npm run dev
```

Node 22.18 or newer.

## Shape it

| | Mouse | Touch | Keyboard |
|---|---|---|---|
| Draw | drag the planet | drag with one finger | Space, with arrows to move |
| Turn | drag the background, or right-drag | two fingers, or drag the background | arrow keys |
| Zoom | wheel | pinch | `+` and `-` |
| Ask why | click | tap | Enter, for the place at the centre |

| Tool | Key | What a drag does |
|---|---|---|
| Land | `1` | brings land out of the sea, then raises it |
| Water | `2` | cuts sea into land, then deepens it |
| River | `3` | draws a river, right under the pointer |
| Raise, Lower, Smooth | `4` `5` `6` | shape the ground without changing what covers it |
| A biome | | paints that biome, and raises the land under it |

**Pick a biome** in the tray, or click it in the key to the map. What you paint stays
as you painted it, whatever the climate does. Drawing plain Land over it hands the
ground back to the climate.

**The longer you stay, the more the ground moves.** Holding still at the default
strength adds about 500 m a second, and rubbing one spot does the same. Strength
sets the speed.

**A river is the line you draw.** Size sets how wide it is and how much water it
carries. It may end on land, cross itself, or run in a circle. It flows the way you
drag, or down to the sea if you start there. The ground under it is cut to run
downhill, which opens a valley through any mountains in its way. Land or water drawn
over a river wipes it out. Lakes and rivers need land to lie in.

`[` and `]` change the brush size. Ctrl or Cmd with `Z` undoes the last 100 changes.
In the World panel, **Blank ocean** starts over with open sea and **New land** with
random continents.

## Why far places can change colour

With **Living climate** on, wind carries water around the whole planet. A mountain
range catches rain that used to fall somewhere else, so an edit can change biomes a
long way off. That is the point of the simulation, but it is not what you want while
drawing a map.

So the page opens with it off. Rain then depends on latitude, with fixed drier and
wetter patches, and rivers and lakes are only where you draw them. An edit changes the
land it touches. In a test on three planets, a new mountain range changed no biome at
all more than 3,000 km away.

Switch it on and rain runs off the land, so rivers and lakes form by themselves. The
rivers you drew stay where they are, and others flow into them.

## Ask it why

Click a place without dragging and a card gives its height, temperature, rainfall
and biome, with one sentence on the cause. The sentence comes from the simulation:
[explain.ts](src/sim/explain.ts) follows the wind back from that spot to the sea
and looks at what the air crossed. When a card blames mountains, it can be tested
by taking them away. On six planets not used to set the limits, cutting all land to
700 m brought at least 1.3 times the rain to 84% of those places, and to 19% of the
dry places that blame something else.

**Look inside** opens the lab: the eight steps of the simulation, each with its map
of elevation, temperature, wind, rainfall or river flow. Every map has a scale with
units and also gives the value at the pointer or the pin in words.

## Share it

**Share** copies a link that holds the whole recipe: a format version, the seed, the
settings and the brush strokes. There is no server, so nothing is uploaded. Links from
the first release still open, and make the same ground.

- Links stop at 8 KB, enough for 100 to 200 ordinary strokes. A larger world is offered
  as a `.planet` file instead, with every edit in it.
- Links and files are treated as untrusted. Sizes, ranges, a checksum and the total
  brush work are checked before anything is built, and a bad one gets a plain
  message and a fresh planet.
- A world made in Chromium reopens with matching biomes in Chromium, Firefox and
  WebKit, the engine in Safari: 100.00% of cells on four worlds.
- Phones simulate a coarser grid, so a world shared from a laptop has the same land
  on a phone, but details of its climate can differ.

## How the climate works

Every step is a plain function over a grid of 40,962 near-equal cells, in
[src/sim](src/sim), with no browser or Three.js imports. All tunable numbers live
in [constants.ts](src/sim/constants.ts) with units.

```mermaid
flowchart LR
  you([Your brush, sea level, warmth, spin]) --> elevation[1. Elevation]
  elevation --> ocean[2. Ocean]
  ocean --> temperature[3. Temperature]
  elevation --> wind[4. Wind]
  temperature --> moisture[5. Moisture and rain]
  wind --> moisture
  moisture --> rivers[6. Rivers and lakes]
  moisture --> biomes[7. Biomes]
  temperature --> biomes
  rivers --> picture([The planet you see])
  biomes --> picture
```

1. **Elevation**: open sea, or continents from seeded noise, plus strokes.
2. **Ocean**: low cells joined to a large body of water, or drawn as water.
3. **Temperature** from latitude, height, warmth and distance to the sea.
4. **Wind** from latitude bands, steered around high ground. Spin sets its
   east-west direction.
5. **Moisture**: water evaporates, moves between cells with the wind, and rains
   out where air is full or rising. Rain shadows come from this step alone; there
   is no rule for them. With **Living climate** off, this step is replaced by a fixed
   map of rain by latitude, and step 4 has no effect.
6. **Rivers and lakes**: hollows fill, water runs downhill, and basins that
   evaporate more than they receive shrink into closed lakes. With **Living climate**
   off, there is only the water you drew.
7. **Biomes** from temperature and rainfall, except where you painted one.

## Does it work on Earth?

![The real Earth in the simulation: the Sahara is desert, but the Congo Basin is savanna](docs/earth.jpg)

The same simulation, with nothing adjusted, runs on Earth's real terrain. Twelve
well-known regions, their boundaries and the expected results were written down in
[regions.ts](src/earth/regions.ts) before the terrain was downloaded. The target was
9 of 12. **The first run got 10 of 12**, and the simulation has not been changed since.

A region counts as dry when its rain is less than 0.65 of what the air could take
back, the United Nations' line for drylands. "Observed" is a rough real figure, for
comparison only.

| Region | Expected | Simulated | Rain, mm a year | Observed | Result |
|---|---|---|---|---|---|
| Sahara | dry | dry | 130 | 50 | Hit |
| Atacama | dry | dry | 12 | 30 | Hit |
| Arabian Desert | dry | dry | 489 | 100 | Hit |
| Central Australia | dry | dry | 229 | 250 | Hit |
| Gobi | dry | dry | 79 | 150 | Hit |
| Patagonian steppe | dry | dry | 94 | 200 | Hit |
| Amazon | wet | wet | 1,668 | 2,300 | Hit |
| Pacific Northwest | wet | wet | 3,775 | 2,000 | Hit |
| Borneo | wet | wet | 1,341 | 3,000 | Hit |
| Northwest Europe | wet | wet | 1,217 | 850 | Hit |
| Congo Basin | wet | dry | 855 | 1,700 | **Miss** |
| Bangladesh and northeast India | wet | dry | 104 | 2,300 | **Miss** |

**Why the misses.** After scoring, the terrain was changed to find the cause; those
runs do not count.

- **Congo Basin.** The simulated wind always blows from the east, and the East
  African highlands take its rain first. With those highlands cut to 300 m the basin
  comes out wet. The real basin also gets moist air from the Atlantic, which this
  model lacks.
- **Bangladesh and northeast India.** The real rain comes with the summer monsoon,
  when the wind turns around. The model has one average wind all year. Removing the
  Himalaya does not help, so the missing seasons are the likely reason.

**What the score does and does not show.** It says little about mountains. With all
land above 300 m cut flat, the score is 11 of 12, one better. With the planet's spin
reversed, it drops to 5. So what the check mostly tests is the wind bands and the
distance from the sea. Rain amounts are also often far off: Arabia gets about five
times too much and Borneo less than half. Wet or dry is as far as this result goes.

To see it, open **Look inside** and press **Load the real Earth**. You can sculpt it.

## What the picture shows

The page opens on the biomes map. All six maps show bare hexagons, one colour per
cell. The **Natural** view shows the same planet as it might look from space. Both
are drawn by [src/render](src/render), and read everything from the simulation and
your drawing.

| In the natural view | Where it comes from |
|---|---|
| Ground, forests and savanna trees | the biome, blended from cell to cell |
| Mountains | the height of the ground; bare rock where it is steep |
| Snow | ice and tundra, and ground from about 2,300 m up, more of it the higher it gets |
| Sea and ice | the depth of the water, and the cells that are frozen |
| Rivers and lakes | the lines and lakes you drew, and with Living climate on, the cells where the simulation has them; rivers get wider with the water they carry |
| Clouds and their shadows | places with more than 250 mm of rain a year, more of them where it is wetter; they drift with the wind |

Cells are about 120 km apart, so anything finer is made up: single treetops, the
ridges on a mountain, the wiggles of a coast, waves. That texture is fixed, so the
same world always looks the same. Heights are exaggerated.

## How it stays quick

The ground under the brush changes at once, on the page's main thread. The climate
runs in a worker: a quick pass with coarser air while you drag, then the full pass
when you let go. The quick pass starts from the last full result and adds only what
your edit changed, or the whole planet would shift colour at every drag. Newer work replaces older work, and a late result is dropped, so
the climate on screen never belongs to an earlier world.

When frames run slow, the page draws fewer pixels, and brings them back when there
is room. The climate itself stays the same. Nothing runs while the tab is hidden.

## For everyone

- Every control works from the keyboard, with a visible focus ring. An automated
  scan checks the page against the WCAG 2.2 AA rules it can test.
- Every map has a scale with units and gives the value under the pointer in words,
  so colour is never the only way to read it.
- With reduced motion switched on, the planet does not turn by itself and changes
  fade instead of growing.
- It fits screens from 360 px wide to large desktops.
- Without WebGL 2 there is a message and a picture instead of a blank page.
- Sound is optional and off at first: a light wind, and a rumble under the brush.

## Test results

The targets were set before the code was written. Every measurement is in
[docs/acceptance.md](docs/acceptance.md).

| Check | Target | Result |
|---|---|---|
| Rain shadow | a new ridge at least halves the rain behind it on 9 of 10 seeds | 40 of 40 runs |
| Reversed spin | the wet and dry sides swap | 40 of 40 runs |
| Rivers | no loops, no uphill flow, none that end nowhere | 0 faults on 100 planets |
| Water budget | evaporation equals rain plus water in the air within 0.1% | within a trillionth of a percent |
| Warmth | ice never grows as the planet warms | 0 of 80 steps |
| Same input, same planet | identical results on one machine and browser | identical |
| Shared worlds | at least 99% matching biomes in Chromium, Firefox and WebKit | 100% |
| Speed, laptop | brush under 100 ms, climate under 2 s | worst in one run: brush 56 ms, climate 455 ms |
| Smoothness, laptop | about 60 frames a second at full detail | 60, also while sculpting |
| Speed and smoothness, phone | climate under 5 s, at least 30 frames a second | **not measured yet** |
| Robustness | 1,000 random edits without a crash or bad value | 0 faults |
| First load | under 2 MB compressed | 187 KB |
| Earth check | 9 of 12 known regions | 10 of 12 |

| Command | What it checks | Time on an Apple M4 |
|---|---|---|
| `npm test` | climate, Earth and logic, without a browser | 2 to 4 minutes |
| `npm run test:browser` | controls, cards, lab, sharing, accessibility and screen sizes in Chromium, main paths in Firefox and WebKit, and 1,000 random edits | about 3 minutes |
| `npm run test:speed` | brush delay, climate delay and frame rate; run it alone | 30 seconds |

The browser tests need `npx playwright install chromium firefox webkit` once.
`npm run report` writes the latest results to that file.
The first two also run on every push, in [tests.yml](.github/workflows/tests.yml).

### Measure a phone

Phone speed has to be measured by hand. With the phone and computer on the same
network:

```sh
npm run phone
```

Open the "Network" address it prints on the phone and add `?meter` to the end. A
small panel shows the frame rate, the brush delay and the climate delay. The targets
are 30 frames a second while turning, and 5 seconds for the climate.

## Known limits

- The climate is an annual mean. There are no seasons, monsoons or ocean currents.
- Prevailing winds depend on latitude only, so subtropical east coasts are drier
  than Earth's.
- Rain shadows are stronger than most real ones, because nothing brings moisture
  in from other directions in a different season. The two misses on Earth come
  from the same gap.
- Cells are about 120 km apart. Narrower ranges and valleys do not register.
- Phones use 10,242 cells, about 240 km apart. Phone speed is not measured yet.
- Without a graphics chip the planet still works, but draws only a few frames a
  second.
- The accessibility scan finds only what a program can check. Nobody has tested the
  page with a screen reader yet.

## Put it online

`npm run build` writes a static site to `dist`. Any static host can serve it.

On Cloudflare, either connect the repository to Pages with the build command
`npm run build` and the output folder `dist`, or run `npx wrangler deploy`, which
reads [wrangler.jsonc](wrangler.jsonc). [public/_headers](public/_headers) sets the
security headers and long caching for both.

## Licence and credits

The code is under the [MIT licence](LICENSE).

- **Earth's terrain** is averaged from ETOPO 2022, which NOAA released into the
  public domain under CC0 1.0: NOAA National Centers for Environmental Information.
  2022: ETOPO 2022 15 Arc-Second Global Relief Model.
  https://doi.org/10.25921/fd45-gt74. Accessed 21 December 2026.
  [earth-data.ts](scripts/earth-data.ts) rebuilds the file.
- **[Three.js](https://threejs.org)** draws the planet, under the MIT licence. Its
  notice ships with the site in [licenses.txt](public/licenses.txt).
- Icons, pictures and sounds are made by this project. There are no web fonts.
