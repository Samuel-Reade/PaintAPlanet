import { getGrid } from '../sim/grid.ts';
import { climateSteps, previewSteps } from '../sim/simulate.ts';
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
    const { id, gridLevel, elevationM, settings, live } = request;
    const grid = getGrid(gridLevel);
    const preview = await run(request, previewSteps(grid, getGrid(gridLevel - 1), elevationM, settings));
    if (!preview) return;
    post({ id, quality: 'preview', climate: preview });
    if (live) return;
    const full = await run(request, climateSteps(grid, elevationM, settings));
    if (full) post({ id, quality: 'full', climate: full });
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
