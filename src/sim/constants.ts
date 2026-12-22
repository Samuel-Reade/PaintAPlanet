/**
 * Every tunable number in the simulation, with units.
 *
 * Values marked (obs) are rounded from real-world observations. Values marked
 * (tuned) were chosen so that a generated planet lands in a believable range;
 * they apply everywhere on the globe and never refer to a place or a biome.
 */

/** Mean planet radius, km (obs: Earth). */
export const PLANET_RADIUS_KM = 6371;

/** Subdivision levels of the geodesic grid. Cells = 10 * 4^level + 2. */
export const GRID_LEVEL = {
  /** 40,962 cells, about 120 km apart. */
  full: 6,
  /** 10,242 cells, about 240 km apart. */
  coarse: 5,
} as const;

export const TERRAIN = {
  /** Share of a new planet that is land at sea level 0 (tuned). */
  landFraction: 0.36,
  /** Continent noise: features per planet radius, unitless (tuned). */
  continentFrequency: 1.15,
  /** How far continent outlines are bent by a second noise, in radii (tuned). */
  warpStrength: 0.35,
  warpFrequency: 1.6,
  /**
   * Height of interior plains, m (tuned). Kept low so that sea air reaches
   * inland and visitors have open country to sculpt.
   */
  lowlandHeightM: 300,
  /** Extra height at the crest of a generated mountain belt, m (tuned). */
  mountainHeightM: 3200,
  mountainFrequency: 2.1,
  /** Fine relief that gives rivers something to follow, m (tuned). */
  reliefHeightM: 160,
  reliefFrequency: 7,
  /** Typical abyssal depth, m (obs: about 4,000 to 5,000). */
  oceanDepthM: 4500,
  /** Depth of a planet without land, m, and how far it varies. Never within reach of the sea level slider. */
  emptySeaDepthM: 3500,
  emptySeaReliefM: 900,
} as const;

/** How the visitor's brush moves ground. */
export const BRUSH = {
  /** Strokes store their radius in whole steps of this size, km. */
  radiusStepKm: 20,
  minRadius: 5,
  maxRadius: 60,
  maxStrength: 10,
  /** Height one dab adds at its centre, m per unit of strength (tuned). */
  metresPerStrength: 75,
  /**
   * Distance between dabs along a drag, as a share of the radius. Overlapping
   * dabs add up, so one pass at middle strength raises a crest near 3,200 m.
   */
  spacing: 0.125,
  /** Raising works this much faster on the deep sea floor (tuned). */
  seaFloorBoost: 2,
  /** Ground stops rising here, m (obs: near Earth's highest peak). */
  ceilingM: 9000,
  /** Ground stops sinking here, m. */
  floorM: -6500,
  /** Lowering is gentler on plains, so that a valley is not an abyss (tuned). */
  lowlandCut: 0.22,
  /** Height at which lowering reaches full speed, m. */
  fullCutM: 4000,
  /** Blur per dab at middle strength, as a share of the radius (tuned). */
  smoothing: 0.12,
  /** Peaks and passes: raised ground varies by about this share (tuned). */
  ruggedness: 0.45,
  /** Peaks per planet radius. */
  ruggedFrequency: 11,

  /**
   * Height that drawing land or a biome adds per dab at its centre, m per unit
   * of strength (tuned). One pass leaves low country, about 200 m at middle
   * strength, so that painting land does not turn it into mountains.
   */
  drawMetresPerStrength: 5,
  /** Holding the brush still works this much faster: about 500 m a second (tuned). */
  lingerBoost: 4,
  /** New land comes out of the sea at about this height, m (tuned). */
  landfallM: 40,
  /** New water is at least this deep, m (tuned). */
  shallowM: 150,
  /** Drawing water digs this much faster than drawing land builds (tuned). */
  deepening: 2.5,
  /** Lakes sink no lower than this above the sea, m. */
  lowestLakeM: 2,
  /** Shallows around new land: their width, km, and their depth at the outer edge, m (tuned). */
  shelfKm: 360,
  shelfDepthM: 2400,
} as const;

/** Rivers drawn by hand. */
export const RIVER = {
  /** Each cell of the bed lies at least this much below the one before, m (tuned). */
  fallM: 2,
  /** Beds stay above the sea by this much, m. */
  lowestBedM: 1,
  /** Valley sides rise no faster than this, m per km, or a river would vanish in a gorge (tuned). */
  valleyRise: 12,
  /**
   * Water in a drawn river, m³/s, times its strength squared (tuned). So the
   * widest carries 250,000 (obs: the Amazon carries about 209,000).
   */
  drawnM3S: 2500,
  /** Distance between the places that make up a drawn river, km. */
  stepKm: 20,
  /** Passes that even out the shaking of a hand. They cut corners by about 40 km at most (tuned). */
  smoothing: 14,
} as const;

export const OCEAN = {
  /**
   * A body of water below sea level counts as ocean if it is the largest one,
   * or covers at least this share of the planet. The second clause keeps a
   * land bridge from turning half an ocean into an inland basin.
   */
  minSeaFraction: 0.0025,
} as const;

/**
 * Annual-mean temperature at sea level: a + b*sin²(lat) + c*sin⁴(lat), °C.
 * The sea profile is flatter because water stores and moves heat (obs: fitted
 * by eye to zonal means).
 */
export const TEMPERATURE = {
  sea: { a: 27, b: -23, c: -13 },
  land: { a: 28, b: -22, c: -26 },
  /** Cooling with height, °C per km. */
  lapseRateCPerKm: 6.5,
  /** Distance over which the sea moderates land temperature, km (tuned). */
  coastalInfluenceKm: 400,
  /** Sea freezes below this annual mean, °C (obs: seawater freezes at -1.8). */
  seaIceC: -1.8,
} as const;

/**
 * Prevailing surface wind by latitude, m/s (obs: rounded zonal means). The
 * poleward part is about half its seasonal peak, because the belts shift north
 * and south through the year and this model only knows the annual mean.
 * eastward: positive blows toward the east on a planet spinning like Earth.
 * poleward: positive blows toward the nearer pole.
 */
export const WIND_BANDS = [
  { latDeg: 0, eastward: -4, poleward: 0 },
  { latDeg: 15, eastward: -6.5, poleward: -0.9 },
  { latDeg: 30, eastward: 0, poleward: 0 },
  { latDeg: 45, eastward: 7, poleward: 0.7 },
  { latDeg: 62, eastward: 1, poleward: 0 },
  { latDeg: 76, eastward: -3, poleward: -0.5 },
  { latDeg: 90, eastward: 0, poleward: 0 },
] as const;

export const WIND = {
  /** Terrain is blurred over this distance before it steers the wind, km. */
  terrainSmoothingKm: 150,
  /** Largest share of the uphill wind turned aside along a slope (tuned). */
  maxDeflection: 0.55,
  /** Slope at which deflection reaches 63% of its maximum, m per km (tuned). */
  deflectionSlope: 6,
} as const;

export const MOISTURE = {
  /** Water an air column can hold at 0 °C, mm (obs: about 10). */
  capacityAt0C: 11,
  /** Growth of that capacity, per °C (obs: Clausius-Clapeyron, 6 to 7%). */
  capacityPerC: 0.062,
  /** Evaporation from open sea into dry air, as a share of capacity per day. */
  evaporationPerDay: 0.5,
  /** Wind speed at which that rate applies, m/s. */
  evaporationWindRef: 6,
  /** Share of evaporation that continues in still air (tuned). */
  stillAirEvaporation: 0.4,
  /** Time for saturated air to rain out without any lifting, days (tuned). */
  rainoutDays: 9,
  /** Time for water above capacity to fall, days (tuned). */
  excessRainoutDays: 0.6,
  /** Height over which water vapour thins by 63%, m (obs: about 2,200). */
  vapourScaleHeightM: 2200,
  /** Share of lifted water that falls as rain (obs: 0.3 to 1). */
  upliftEfficiency: 0.4,
  /** Depth of the moist layer lifted when winds converge, m (obs: about 2 km). */
  moistLayerM: 2000,
  /** Sinking air at this speed cuts rainfall by 63%, mm/s (tuned). */
  sinkingMmS: 4,
  /** Rainfall share that survives even strong sinking (tuned). */
  sinkingFloor: 0.2,
  /** Storm mixing of moisture between columns, km² per day (obs: order 1e6 m²/s). */
  mixingKm2PerDay: 100_000,
  /**
   * Simulated time from a dry atmosphere to steady rainfall, days. At 35 days
   * land rainfall is within about 0.4% of a 200-day run.
   */
  spinUpDays: 35,
  /** Largest share of a cell's water that may leave in one step; must stay below 1. */
  courant: 0.95,
} as const;

/**
 * Rain on a planet whose climate does not respond, by latitude, mm per year
 * (obs: rounded means over land). Patches of wetter and drier country lie on
 * top, always in the same places.
 */
export const STEADY = {
  rain: [
    { latDeg: 0, mm: 2300 }, { latDeg: 9, mm: 1900 }, { latDeg: 18, mm: 750 }, { latDeg: 26, mm: 190 },
    { latDeg: 33, mm: 330 }, { latDeg: 41, mm: 640 }, { latDeg: 50, mm: 820 }, { latDeg: 60, mm: 600 },
    { latDeg: 75, mm: 280 }, { latDeg: 90, mm: 150 },
  ],
  /** How much wetter or drier a patch can be, as a share (tuned), and patches per planet radius. */
  patchiness: 0.55,
  patchFrequency: 3.2,
  /** The dry belt and the wet belt around the equator, for explaining a place, degrees. */
  dryBeltDeg: [16, 36],
  wetBeltDeg: 16,
  /** Share of the land profile in temperature, where distance to the sea is left out. */
  landShare: 0.5,
} as const;

export const HYDROLOGY = {
  /**
   * Potential evaporation, mm per year per °C above freezing
   * (obs: Holdridge biotemperature relation).
   */
  potentialEvaporationPerC: 58.93,
  /** Temperature at which that relation saturates, °C. */
  maxBiotemperatureC: 30,
  /** Rivers are drawn above this discharge, m³/s (tuned). */
  riverThresholdM3S: 2500,
  /** Filled hollows shallower than this are treated as wet ground, m (tuned). */
  minLakeDepthM: 25,
  /** Passes used to settle which basins stay closed. */
  maxClosedBasinPasses: 6,
} as const;

/** Biome boundaries. Dryness is rainfall / potential evaporation (obs: UNEP). */
export const BIOME_LIMITS = {
  /** Annual means, °C. */
  iceBelowC: -10,
  tundraBelowC: -2.5,
  borealBelowC: 4.5,
  tropicalAboveC: 20,
  /** Unitless rainfall / potential evaporation. */
  desertBelow: 0.2,
  grasslandBelow: 0.55,
  savannaBelow: 0.95,
} as const;

export const DAYS_PER_YEAR = 365.25;
