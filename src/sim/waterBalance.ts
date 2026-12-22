import { HYDROLOGY } from './constants.ts';

/** Water that ground kept wet all year would lose to the air, mm per year. */
export function potentialEvaporation(temperatureC: number): number {
  const warmth = Math.min(HYDROLOGY.maxBiotemperatureC, Math.max(0, temperatureC));
  return HYDROLOGY.potentialEvaporationPerC * warmth;
}

/**
 * Water that real ground returns to the air, mm per year (Turc-Pike curve).
 * Dry ground returns nearly all its rain; wet ground is limited by warmth.
 */
export function actualEvaporation(rainMm: number, potentialMm: number): number {
  if (potentialMm <= 0) return 0;
  const ratio = rainMm / potentialMm;
  return rainMm / Math.sqrt(1 + ratio * ratio);
}
