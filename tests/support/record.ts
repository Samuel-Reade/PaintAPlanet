import { mkdirSync, writeFileSync } from 'node:fs';

/** One measured requirement, written to disk so the report uses real runs. */
export interface Measurement {
  /** Row in the build spec's acceptance table. */
  readonly test: number;
  /** Shown instead of the number, for checks outside that table. */
  readonly label?: string;
  readonly title: string;
  readonly target: string;
  readonly measured: string;
  readonly passed: boolean;
}

export const MEASUREMENTS_DIR = new URL('../../test-results/measurements/', import.meta.url);

/** Saves a measurement before asserting on it, so failures are reported too. */
export function record(file: string, measurement: Measurement): void {
  mkdirSync(MEASUREMENTS_DIR, { recursive: true });
  writeFileSync(new URL(`${file}.json`, MEASUREMENTS_DIR), JSON.stringify(measurement, null, 2));
  console.log(`[${measurement.passed ? 'pass' : 'FAIL'}] ${measurement.title}: ${measurement.measured}`);
}

export function seeds(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

export function range(values: readonly number[], digits = 2): string {
  return `${Math.min(...values).toFixed(digits)} to ${Math.max(...values).toFixed(digits)}`;
}

export function mean(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}
