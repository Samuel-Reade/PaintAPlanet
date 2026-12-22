import { describe, expect, test } from 'vitest';
import { LAYERS, paintCell, readLayer, type Layer } from '../../src/render/palette.ts';
import { getGrid } from '../../src/sim/grid.ts';
import { testContinent } from '../../src/sim/scenarios.ts';
import { simulateClimate, type Climate } from '../../src/sim/simulate.ts';
import { DEFAULT_SETTINGS } from '../../src/sim/world.ts';

const grid = getGrid(4);
const elevation = testContinent(grid, 3, 15);
const climate = simulateClimate(grid, elevation, DEFAULT_SETTINGS);
const scales = (Object.keys(LAYERS) as Layer[]).filter((layer) => layer !== 'natural' && layer !== 'biome');

/** A one-cell climate where the map in question shows the given value. */
function showing(layer: Layer, value: number): { climate: Climate; heightM: number } {
  const one = {
    ocean: [0], temperatureC: [value], wind: { velocity: [value, 0, 0] },
    moisture: { rainfallMm: [value] }, hydrology: { dischargeM3S: [value] },
  };
  return { climate: one as unknown as Climate, heightM: layer === 'height' ? value : 0 };
}

test('every map but the biomes has a scale with a unit', () => {
  expect(scales).toEqual(['height', 'temperature', 'wind', 'rainfall', 'rivers']);
  for (const layer of scales) {
    const { unit, legend } = LAYERS[layer];
    expect(unit, layer).toBeTruthy();
    expect(new Set(legend.map((entry) => entry.label)).size).toBe(legend.length);
    // Six labels share a 250 px row.
    for (const { label } of legend) expect(label.length, `${layer} ${label}`).toBeLessThanOrEqual(6);
  }
});

test('the planet is painted in the colours its legend promises', () => {
  for (const layer of scales) {
    for (const { label, color } of LAYERS[layer].legend) {
      const value = Number(label.replace(/,/g, '').replace('k', '000').replace('−', '-'));
      expect(value, label).not.toBeNaN();
      const pixel = new Uint8Array(4);
      const { climate, heightM } = showing(layer, value);
      paintCell(climate, layer, 0, heightM, pixel, 0);
      expect([...pixel], `${layer} at ${label}`).toEqual([...color, 255]);
    }
  }
});

describe('reading a map in words', () => {
  const cellAt = (latitude: number, wanted: (i: number) => boolean): number => {
    let best = -1, distance = Infinity;
    for (let i = 0; i < grid.cellCount; i++) {
      const off = Math.abs((grid.latitude[i]! * 180) / Math.PI - latitude);
      if (wanted(i) && off < distance) [best, distance] = [i, off];
    }
    return best;
  };
  const isSea = (i: number): boolean => climate.ocean[i] === 1;

  test('each map gives the number behind the colour, with its unit', () => {
    const land = cellAt(15, (i) => !isSea(i));
    const read = (layer: Layer): string => readLayer(grid, climate, layer, land, climate.heightM[land]!);
    const number = (value: number, digits = 0): string => value.toLocaleString('en', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    expect(read('height')).toBe(`${number(climate.heightM[land]!)} m`);
    expect(read('temperature')).toBe(`${number(climate.temperatureC[land]!, 1)} °C`);
    expect(read('rainfall')).toBe(`${number(climate.moisture.rainfallMm[land]!)} mm per year`);
    expect(read('rivers')).toBe(`${number(climate.hydrology.dischargeM3S[land]!)} m³/s`);
    expect(LAYERS.biome.legend.map((entry) => entry.label)).toContain(read('biome'));
    expect(readLayer(grid, climate, 'rivers', cellAt(0, isSea), -100)).toBe('Sea');
  });

  test('winds are named after where they come from', () => {
    const trades = cellAt(-15, isSea), westerlies = cellAt(-45, isSea);
    const wind = (from: Climate, cell: number): string => readLayer(grid, from, 'wind', cell, 0);
    expect(wind(climate, trades)).toMatch(/^\d+\.\d m\/s from the (south)?east$/);
    expect(wind(climate, westerlies)).toMatch(/^\d+\.\d m\/s from the (north)?west$/);
    const reversed = simulateClimate(grid, elevation, { ...DEFAULT_SETTINGS, spin: -1 });
    expect(wind(reversed, trades)).toMatch(/from the (south)?west$/);
    expect(wind(reversed, westerlies)).toMatch(/from the (north)?east$/);
  });
});
