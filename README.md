# Pocket Planet

Sculpt a small 3D world by hand and watch its climate respond. Raise a mountain
range and a desert forms behind it.

![A cartoon planet after one drag: a new mountain range with clouds and rainforest on its windy side and desert behind it](docs/milestone-3/after.png)

**Status: milestone 3 of 5, the look.** The planet can be shaped by mouse, touch
or keyboard while its climate keeps up, and it has its finished cartoon art, trees
and clouds. Place cards, the lab view, sharing and the Earth check come later.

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

`1`, `2` and `3` pick Raise, Lower and Smooth. `[` and `]` change the brush size.
Ctrl or Cmd with `Z` undoes the last 100 changes.

## Test it

| Command | What it checks | Time on an Apple M4 |
|---|---|---|
| `npm test` | climate and logic, without a browser | about a minute |
| `npm run test:browser` | mouse, touch, keyboard and 1,000 random edits | about 80 seconds |
| `npm run test:speed` | brush delay, climate delay and frame rate; run it alone | 30 seconds |

The browser tests need `npx playwright install chromium` once. `npm run report`
writes the latest results to [docs/acceptance.md](docs/acceptance.md).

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
  in from other directions in a different season.
- Cells are about 120 km apart. Narrower ranges and valleys do not register.
- Phones use 10,242 cells, about 240 km apart. Phone speed is not measured yet.
