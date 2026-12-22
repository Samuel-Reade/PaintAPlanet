import { copyDrawing, type Drawing } from '../sim/drawing.ts';
import type { Observed } from '../sim/observed.ts';
import type { Climate } from '../sim/simulate.ts';
import type { WorldSettings } from '../sim/world.ts';
import type { ClimateReply, ClimateRequest, Quality } from './protocol.ts';

/** What the scheduler needs from a Worker. Tests supply a stand-in. */
export interface WorkerLike {
  onmessage: ((event: { data: ClimateReply }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  postMessage(message: ClimateRequest, transfer: Transferable[]): void;
  terminate(): void;
}

export interface WorldSnapshot {
  readonly gridLevel: number;
  /** Read when a request is sent, so it may keep changing until then. */
  readonly elevationM: Float32Array;
  /** Read at the same time. Left out where nothing has been drawn. */
  readonly drawing?: Drawing;
  readonly settings: WorldSettings;
  /** For the real Earth, what it is like without edits. */
  readonly observed?: Observed;
}

export interface SchedulerOptions {
  readonly createWorker: () => WorkerLike;
  readonly onClimate: (climate: Climate, quality: Quality) => void;
  /** True once the newest world has its full climate. */
  readonly onSettled?: (settled: boolean) => void;
  /** Called if the worker keeps failing and the scheduler gives up. */
  readonly onFailure?: (message: string) => void;
  /** Silence after which a worker is presumed stuck, ms. */
  readonly stuckAfterMs?: number;
}

const DEFAULT_STUCK_AFTER_MS = 20_000;
const MAX_FAILURES_IN_A_ROW = 3;

/**
 * The page's side of the conversation: decides what to ask the worker and
 * which answers to believe.
 *
 * Changes come in runs. A drag is one run of live updates; everything else is
 * a run of its own. An answer is shown only if it belongs to the current run
 * and is newer than the last one shown, so a slow answer about an old world can
 * never replace a newer one.
 */
export class ClimateScheduler {
  private readonly options: SchedulerOptions;
  private worker: WorkerLike;
  private newest: { world: WorldSnapshot; live: boolean } | undefined;
  private nextId = 1;
  private runStartId = 1;
  private lastShownId = 0;
  /** The live request being worked on. Only one is sent at a time. */
  private liveInFlight: number | undefined;
  private liveWaiting = false;
  private settledId = 0;
  private failures = 0;
  private watchdog: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SchedulerOptions) {
    this.options = options;
    this.worker = this.startWorker();
  }

  /** Reports a change. `live` means more changes are about to follow. */
  update(world: WorldSnapshot, live: boolean): void {
    if (!live || !this.newest?.live) {
      this.runStartId = this.nextId;
      this.liveInFlight = undefined;
    }
    this.newest = { world, live };
    this.options.onSettled?.(false);
    if (live && this.liveInFlight !== undefined) this.liveWaiting = true;
    else this.send();
  }

  dispose(): void {
    clearTimeout(this.watchdog);
    this.worker.terminate();
  }

  private send(): void {
    const { world, live } = this.newest!;
    const id = this.nextId++;
    this.liveWaiting = false;
    this.liveInFlight = live ? id : undefined;
    this.settledId = live ? 0 : id;
    const elevationM = world.elevationM.slice();
    const { gridLevel, settings, observed } = world;
    const request = { id, gridLevel, elevationM, settings, live, ...(observed && { observed }) };
    this.expectAnswer();
    if (!world.drawing) {
      this.worker.postMessage(request, [elevationM.buffer]);
      return;
    }
    const drawing = copyDrawing(world.drawing);
    this.worker.postMessage({ ...request, drawing }, [elevationM.buffer, drawing.paint.buffer, drawing.buried.buffer]);
  }

  private receive(reply: ClimateReply): void {
    if ('error' in reply) {
      this.recover(reply.error);
      return;
    }
    this.failures = 0;
    clearTimeout(this.watchdog);
    const isFinal = reply.quality === 'full' && reply.id === this.settledId;
    if (reply.id >= this.runStartId && reply.id >= this.lastShownId) {
      this.lastShownId = reply.id;
      this.options.onClimate(reply.climate, reply.quality);
      if (isFinal) this.options.onSettled?.(true);
    }
    if (reply.id === this.liveInFlight) {
      this.liveInFlight = undefined;
      if (this.liveWaiting) this.send();
    } else if (this.settledId > 0 && !isFinal) {
      this.expectAnswer();
    }
  }

  private expectAnswer(): void {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(
      () => this.recover('The climate worker stopped answering.'),
      this.options.stuckAfterMs ?? DEFAULT_STUCK_AFTER_MS,
    );
  }

  /** Replaces a broken or stuck worker and asks again about the newest world. */
  private recover(message: string): void {
    clearTimeout(this.watchdog);
    this.worker.terminate();
    this.failures++;
    if (this.failures >= MAX_FAILURES_IN_A_ROW) {
      this.options.onFailure?.(message);
      this.failures = 0;
      this.worker = this.startWorker();
      return;
    }
    this.worker = this.startWorker();
    if (this.newest) this.send();
  }

  private startWorker(): WorkerLike {
    const worker = this.options.createWorker();
    // A replaced worker may still have messages on the way; ignore them.
    worker.onmessage = (event) => {
      if (worker === this.worker) this.receive(event.data);
    };
    worker.onerror = (event) => {
      if (worker === this.worker) this.recover(event.message ?? 'The climate worker failed.');
    };
    return worker;
  }
}
