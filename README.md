# Paint A Planet

![Land, a desert, grassland, mountains and two rivers being drawn on a planet of open sea](docs/demo.gif)

**Play with it: [paintaplanet.com](https://paintaplanet.com)**

You get a small planet covered in sea. Draw some land, paint on forests and deserts,
push up mountains and run rivers down to the coast.

Then switch on **Living climate** and let the weather take over. Put a mountain range
in the way of the wind and a desert forms behind it. There's no rule that says so: the
air simply drops its rain on the way up and has none left for the other side.

It all runs in your browser. No account, no server. The site
counts visits, without cookies.

## Controls

| | Mouse | Touch | Keyboard |
|---|---|---|---|
| Draw | drag the planet | one finger | hold Space, move with arrows |
| Turn | drag the background | two fingers | arrow keys |
| Zoom | wheel | pinch | `+` `-` |
| Ask why it's like this here | click | tap | Enter |

Keys `1` to `6` pick a tool, `[` and `]` change the brush size, and Ctrl or Cmd with
`Z` undoes. Hold the brush still to keep raising the ground.

A few things worth trying:

- **Click anywhere** to see why that spot is wet, dry, hot or cold.
- **Natural**, under Map, shows your planet as it might look from space.
- **Share** gives you a link with the whole world packed inside it, and its name if you gave it one.
- **Look inside** shows each step of the climate, and can load the real Earth.

## How it works

The planet is a grid of about 41,000 cells. Each time you change something, it works
out the temperature, the wind, where the rain falls, where rivers run and what grows.
The code for that is in [src/sim](src/sim), and the drawing is in
[src/render](src/render) with [Three.js](https://threejs.org).

## Is it any good at Earth?

![The real Earth in the simulation](docs/earth.jpg)

Better than expected. I picked twelve well-known regions and wrote down whether each
should be wet or dry before running it on Earth's real terrain. It got 10 of 12. It
misses the Congo Basin and Bangladesh, which both come out too dry.

So when you load the real Earth, you don't get that raw result. You get Earth as it has
been measured: its temperature, rain, plant life, lakes and river courses. From there the
simulation works out what changes when you edit it. Flatten the Andes or warm the planet
and the difference is added to the real climate.

Don't read too much into the score. It only checks wet or dry, and the actual rain amounts
are often well off. There are no seasons, monsoons or ocean currents, and anything
narrower than about 120 km doesn't register. It's a toy with believable weather, not
a forecast.

I also haven't measured its speed on a phone or tried it with a screen reader yet.

## Run it yourself

You need Node 22.18 or newer.

```sh
npm install
npm run dev
```

| Command | What it does |
|---|---|
| `npm test` | tests the climate and the logic |
| `npm run test:browser` | tests the page in real browsers; first run `npx playwright install chromium firefox webkit` |
| `npm run test:speed` | measures speed; run it on its own |
| `npm run phone` | serves it to a phone on your network; add `?meter` to the address to see the speed |
| `npm run build` | builds the site into `dist` |
| `npx wrangler deploy` | publishes `dist` to Cloudflare |

The latest measurements are in [docs/acceptance.md](docs/acceptance.md).

## Credits

The code is under the [MIT licence](LICENSE). Three.js is too, and its notice is in
[licenses.txt](public/licenses.txt).

The real Earth is put together from:

- **Terrain:** NOAA's ETOPO 2022 (CC0 1.0). NOAA National Centers for Environmental
  Information. 2022: ETOPO 2022 15 Arc-Second Global Relief Model.
  https://doi.org/10.25921/fd45-gt74. Accessed 21 December 2026.
- **Plant life:** RESOLVE Ecoregions 2017 (CC BY 4.0), simplified to this planet's biomes.
  Dinerstein et al. 2017, https://doi.org/10.1093/biosci/bix014
- **Lakes and rivers:** Natural Earth (public domain).
- **Rain and temperature on land:** Willmott and Matsuura, University of Delaware.
- **Rain at sea, sea temperature and sea ice, polar air:** GPCP, NOAA OISST v2 and the
  NCEP/NCAR Reanalysis. These and the Delaware data were provided by NOAA PSL, Boulder,
  Colorado, USA, from https://psl.noaa.gov.

It shows what would grow there naturally, so farmland appears as the forest or grassland
it replaced. [scripts/earth-data.ts](scripts/earth-data.ts) builds it.
