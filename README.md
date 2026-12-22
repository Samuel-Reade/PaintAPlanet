# Pocket Planet

Sculpt a small 3D world by hand and watch its climate respond. Raise a mountain
range and a desert forms behind it.

![A cartoon planet after one drag. A card on the new desert says: Dry because the mountains to the east catch the rain first](docs/milestone-4/card.png)

**Status: milestone 4 of 5, explain and share.** Any place can say why it looks the
way it does, the lab view opens up each step of the simulation, links rebuild a
world, and the climate has been checked against the real Earth. Still to come:
automatic detail for slow devices, an accessibility pass and a live address.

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
| Sculpt | drag the planet | drag with one finger | Space, with arrows to move |
| Turn | drag the background, or right-drag | two fingers, or drag the background | arrow keys |
| Zoom | wheel | pinch | `+` and `-` |
| Ask why | click | tap | Enter, for the place at the centre |

`1`, `2` and `3` pick Raise, Lower and Smooth. `[` and `]` change the brush size.
Ctrl or Cmd with `Z` undoes the last 100 changes.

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
settings and the brush strokes. There is no server, so nothing is uploaded. Strokes
at the default brush size take about 50 characters each.

- Links stop at 8 KB, which is about 170 of those strokes. A larger world is offered
  as a `.planet` file instead, with every edit in it.
- Links and files are treated as untrusted. Sizes, ranges, a checksum and the total
  brush work are checked before anything is built, and a bad one gets a plain
  message and a fresh planet.
- A world made in Chromium reopens with matching biomes in Chromium, Firefox and
  WebKit, the engine in Safari: 100.00% of cells on three worlds.
- Phones simulate a coarser grid, so a world shared from a laptop has the same land
  on a phone, but details of its climate can differ.

## Test it

| Command | What it checks | Time on an Apple M4 |
|---|---|---|
| `npm test` | climate, Earth and logic, without a browser | 2 to 4 minutes |
| `npm run test:browser` | mouse, touch, keyboard, cards, lab, sharing in three engines, and 1,000 random edits | about 3 minutes |
| `npm run test:speed` | brush delay, climate delay and frame rate; run it alone | 30 seconds |

The browser tests need `npx playwright install chromium firefox webkit` once.
`npm run report` writes the latest results to [docs/acceptance.md](docs/acceptance.md).

## How the climate works

Every step is a plain function over a grid of 40,962 near-equal cells, in
[src/sim](src/sim), with no browser or Three.js imports. All tunable numbers live
in [constants.ts](src/sim/constants.ts) with units.

1. **Elevation** from seeded noise plus strokes.
2. **Ocean**: low cells joined to a large body of water.
3. **Temperature** from latitude, height, warmth and distance to the sea.
4. **Wind** from latitude bands, steered around high ground. Spin sets its
   east-west direction.
5. **Moisture**: water evaporates, moves between cells with the wind, and rains
   out where air is full or rising. Rain shadows come from this step alone; there
   is no rule for them.
6. **Rivers and lakes**: hollows fill, water runs downhill, and basins that
   evaporate more than they receive shrink into closed lakes.
7. **Biomes** from temperature and rainfall.

## Does it work on Earth?

![The real Earth in the simulation: the Sahara is desert, but the Congo Basin is savanna](docs/milestone-4/earth.png)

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

Nothing is placed for looks. Everything on the planet is read from the simulation,
in [src/render](src/render).

| On screen | Where it comes from |
|---|---|
| Ground colour | the biome, or the chosen map |
| Trees, cacti and bushes | the biome of the cell they stand on |
| Snowy peaks | ground above 2,400 m |
| Rivers and lakes | the cells where the simulation has them |
| Clouds | places with more than 1,300 mm of rain a year, more of them where it is wetter; they drift with the wind |

One tree stands for a whole forest, and heights are exaggerated. Which cells of a
forest get a tree is a fixed random choice, so the same world always looks the same.

## How it stays quick

The ground under the brush changes at once, on the page's main thread. The climate
runs in a worker: a quick pass with coarser air while you drag, then the full pass
when you let go. Newer work replaces older work, and a late result is dropped, so
the climate on screen never belongs to an earlier world.

## Known limits

- The climate is an annual mean. There are no seasons, monsoons or ocean currents.
- Prevailing winds depend on latitude only, so subtropical east coasts are drier
  than Earth's.
- Rain shadows are stronger than most real ones, because nothing brings moisture
  in from other directions in a different season. The two misses on Earth come
  from the same gap.
- Cells are about 120 km apart. Narrower ranges and valleys do not register.
- Phones use 10,242 cells, about 240 km apart. Phone speed is not measured yet.

## Credits

Earth's terrain is averaged from ETOPO 2022, which NOAA released into the public
domain under CC0 1.0: NOAA National Centers for Environmental Information. 2022:
ETOPO 2022 15 Arc-Second Global Relief Model. https://doi.org/10.25921/fd45-gt74.
Accessed 21 December 2026. [earth-data.ts](scripts/earth-data.ts) rebuilds the file.

The planet is drawn with [Three.js](https://threejs.org).
