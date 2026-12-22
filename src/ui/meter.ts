interface Reading {
  readonly isSculpting: boolean;
  /** 1 is the finest. */
  readonly detail: number;
  readonly cells: number;
}

type Activity = 'idle' | 'turning' | 'sculpting';

/** Frames kept for each activity, about 30 seconds' worth. */
const KEEP = 1800;

/**
 * Shows how fast this device is, for measuring phones by hand. The figures mean
 * the same as in tests/e2e/speed.spec.ts.
 */
export class Meter {
  private readonly canvas: HTMLCanvasElement;
  private readonly read: () => Reading;
  private readonly panel = document.createElement('output');
  private readonly gaps: Record<Activity, number[]> = { idle: [], turning: [], sculpting: [] };
  private readonly responses: number[] = [];
  private readonly settles: number[] = [];
  private input: number | undefined;
  private released: number | undefined;
  private isPressed = false;
  private last: { at: number; activity: Activity } | undefined;
  private nextReport = 0;

  constructor(canvas: HTMLCanvasElement, read: () => Reading) {
    this.canvas = canvas;
    this.read = read;
    this.panel.id = 'meter';
    document.body.append(this.panel);
    canvas.addEventListener('pointerdown', () => { this.isPressed = true; }, true);
    canvas.addEventListener('pointermove', (event) => {
      if (this.read().isSculpting) this.input ??= event.timeStamp;
    }, true);
    for (const type of ['pointerup', 'pointercancel'] as const) {
      canvas.addEventListener(type, (event) => {
        this.isPressed = false;
        if (this.read().isSculpting) this.released = event.timeStamp;
      }, true);
    }
    new MutationObserver(() => {
      if (document.documentElement.dataset.climate !== 'settled' || this.released === undefined) return;
      this.settles.push(performance.now() - this.released);
      this.released = undefined;
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-climate'] });
  }

  /** Call after every frame is drawn. */
  frame(now: number): void {
    if (this.input !== undefined) {
      // Reading a pixel waits until the graphics chip has really finished.
      const gl = this.canvas.getContext('webgl2')!;
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      this.responses.push(performance.now() - this.input);
      this.input = undefined;
    }
    const activity = this.read().isSculpting ? 'sculpting' : this.isPressed ? 'turning' : 'idle';
    const gaps = this.gaps[activity];
    if (this.last?.activity === activity && now - this.last.at < 1000) gaps.push(now - this.last.at);
    if (gaps.length > KEEP) gaps.shift();
    this.last = { at: now, activity };
    if (now < this.nextReport) return;
    this.nextReport = now + 500;
    this.report();
  }

  private report(): void {
    const { detail, cells } = this.read();
    const rate = (activity: Activity): string => {
      const gaps = [...this.gaps[activity]].sort((a, b) => a - b);
      return `${activity}: ${gaps.length < 30 ? 'not enough frames yet' : `${(1000 / gaps[gaps.length >> 1]!).toFixed(0)} fps`}`;
    };
    const worst = (times: readonly number[]): string =>
      times.length === 0 ? 'sculpt to measure' : `worst ${Math.max(...times).toFixed(0)} ms of ${times.length}`;
    this.panel.textContent = [
      rate('idle'), rate('turning'), rate('sculpting'),
      `brush: ${worst(this.responses)}`, `climate: ${worst(this.settles)}`, `detail ${detail} of 3, ${cells.toLocaleString('en')} cells`,
    ].join('\n');
  }
}
