import { getGrid } from '../sim/grid.ts';
import type { Calibration, RainRecord } from '../sim/observed.ts';
import { calibrationSteps, climateSteps, previewSteps } from '../sim/simulate.ts';
import type { Steps } from '../sim/steps.ts';
import type { ClimateReply, ClimateRequest } from './protocol.ts';

/** Longest stretch of work before checking for messages, ms. */
const SLICE_MS = 12;

/**
 * The worker's side of the conversation, without any worker globals.
 *
 * Only the newest request matters. A live request yields a preview; a settled
 * one yields a preview and then the full climate. Work is dropped as soon as a
 * newer request makes it stale, except that a live preview is allowed to finish
 * while more live requests arrive, or a long drag would never show anything.
 */
export function createClimateService(
  post: (reply: ClimateReply) => void,
  /** Resolves after waiting messages have been delivered. */
  pause: () => Promise<void>,
): (request: ClimateRequest) => void {
  let waiting: ClimateRequest | undefined;
  let working = false;
  /** Rain from the last world that got both passes, so that previews start from it. */
  let last: (RainRecord & { readonly gridLevel: number; readonly isReal: boolean }) | undefined;
  /** There is only one real planet, so this depends on nothing but the grid and the kind of climate. */
  const calibrations = new Map<string, Calibration>();

  const isStale = (request: ClimateRequest): boolean =>
    waiting !== undefined && !(request.live && waiting.live);

  /** Finishes a calculation, or returns undefined if it became stale. */
  async function run<T>(request: ClimateRequest, steps: Steps<T>): Promise<T | undefined> {
    let sliceEnd = performance.now() + SLICE_MS;
    for (;;) {
      const { done, value } = steps.next();
      if (done) return value;
      if (performance.now() < sliceEnd) continue;
      await pause();
      if (isStale(request)) return undefined;
      sliceEnd = performance.now() + SLICE_MS;
    }
  }

  async function answer(request: ClimateRequest): Promise<void> {
    const { id, gridLevel, elevationM, drawing, settings, observed, live } = request;
    const grid = getGrid(gridLevel), isReal = observed !== undefined;
    const key = `${gridLevel} ${settings.living}`;
    let calibration = isReal ? calibrations.get(key) : undefined;
    if (isReal && !calibration) {
      calibration = await run(request, calibrationSteps(grid, getGrid(gridLevel - 1), observed, settings.living));
      if (!calibration) return;
      calibrations.set(key, calibration);
    }
    if (!settings.living) {
      // Without moving air the full pass is quick enough to be its own preview.
      const climate = await run(request, climateSteps(grid, elevationM, settings, drawing, calibration));
      if (climate) post({ id, quality: live ? 'preview' : 'full', climate });
      return;
    }
    const baseline = last?.gridLevel === gridLevel && last.isReal === isReal ? last : calibration?.quickRain;
    const preview = await run(request, previewSteps(
      grid, getGrid(gridLevel - 1), elevationM, settings, drawing, baseline, calibration,
    ));
    if (!preview) return;
    post({ id, quality: 'preview', climate: preview.climate });
    if (live) return;
    const full = await run(request, climateSteps(grid, elevationM, settings, drawing, calibration));
    if (!full) return;
    // Posting gives the arrays away, so keep a copy.
    last = { gridLevel, isReal, rough: preview.roughRainMm, full: full.moisture.rainfallMm.slice() };
    post({ id, quality: 'full', climate: full });
  }

  return (request) => {
    waiting = request;
    if (working) return;
    working = true;
    void (async () => {
      while (waiting) {
        const next: ClimateRequest = waiting;
        waiting = undefined;
        try {
          await answer(next);
        } catch (error) {
          post({ id: next.id, error: error instanceof Error ? error.message : String(error) });
        }
      }
      working = false;
    })();
  };
}
