/** What a gesture can do. Positions are in CSS pixels. */
export interface GestureActions {
  /** Whether a position is over the planet. */
  isOnPlanet(x: number, y: number): boolean;
  strokeStart(x: number, y: number): void;
  /** Returns false if the move was too small to do anything. */
  strokeMove(x: number, y: number): boolean;
  /** The brush has stayed in one spot for a while mid-stroke. */
  strokeLinger(): void;
  strokeEnd(): void;
  /** The stroke turned out to be an accident; undo it entirely. */
  strokeCancel(): void;
  turn(dx: number, dy: number): void;
  /** Turning ended with the pointer still moving, in pixels per ms. */
  turnRelease(vx: number, vy: number): void;
  zoom(factor: number): void;
  tap(x: number, y: number): void;
}

/** The parts of a PointerEvent that gestures use. */
export interface PointerInput {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly button: number;
  readonly shiftKey: boolean;
  readonly clientX: number;
  readonly clientY: number;
  /** ms, on any steady clock. */
  readonly timeStamp: number;
}

/** Movement that still counts as holding still, px. Fingers wobble more. */
const SLOP_PX = { mouse: 3, touch: 8 };
/** Pressing this long without moving starts the brush in place, ms. */
const HOLD_MS = 350;
/** A touch waits this long before sculpting, in case a second finger lands. */
const TOUCH_WAIT_MS = 70;
/** A second finger within this time means the first was never a stroke, ms. */
const SECOND_FINGER_MS = 400;
/** How often a resting brush adds more, ms. */
const LINGER_MS = 200;
/** A turn that stopped this long before release does not coast, ms. */
const COAST_WINDOW_MS = 60;

interface Point {
  x: number;
  y: number;
}

type Mode =
  | { readonly kind: 'idle' }
  /** Pressed on the planet; could become a tap, a stroke or a turn. */
  | {
    readonly kind: 'pressed'; readonly at: Point; readonly since: number; readonly slop: number; readonly wait: number;
    /** The first frame after the press. A frozen page must not turn a quick tap into a hold. */
    seen?: number;
  }
  | { readonly kind: 'stroke'; readonly since: number; lastActive: number }
  | { readonly kind: 'turn'; vx: number; vy: number; lastMove: number }
  | { readonly kind: 'pinch'; center: Point; spread: number }
  /** Fingers remain after a pinch. They must all lift before anything new. */
  | { readonly kind: 'spent' };

/**
 * Tells sculpting apart from turning the planet.
 *
 * One pointer on the planet sculpts. A pointer on the background, a right-drag,
 * a shift-drag or two fingers turn it. Two fingers rarely land together, so a
 * touch holds back briefly, and a stroke is undone if a second finger follows.
 */
export class Gestures {
  private readonly actions: GestureActions;
  private readonly pointers = new Map<number, Point>();
  private mode: Mode = { kind: 'idle' };

  constructor(actions: GestureActions) {
    this.actions = actions;
  }

  down(event: PointerInput): void {
    const at = { x: event.clientX, y: event.clientY };
    this.pointers.set(event.pointerId, at);
    if (this.pointers.size === 2) {
      this.startPinch(event.timeStamp);
      return;
    }
    if (this.pointers.size > 2 || this.mode.kind !== 'idle') return;
    const turns = event.button !== 0 || event.shiftKey || !this.actions.isOnPlanet(at.x, at.y);
    const touch = event.pointerType === 'touch';
    this.mode = turns
      ? { kind: 'turn', vx: 0, vy: 0, lastMove: event.timeStamp }
      : {
        kind: 'pressed', at, since: event.timeStamp,
        slop: touch ? SLOP_PX.touch : SLOP_PX.mouse, wait: touch ? TOUCH_WAIT_MS : 0,
      };
  }

  move(event: PointerInput): void {
    const before = this.pointers.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    this.pointers.set(event.pointerId, now);
    const { mode } = this;
    if (mode.kind === 'pressed') {
      const moved = Math.hypot(now.x - mode.at.x, now.y - mode.at.y);
      if (moved > mode.slop && event.timeStamp - mode.since >= mode.wait) this.startStroke(mode.at, now, event.timeStamp);
    } else if (mode.kind === 'stroke') {
      // Rubbing one spot counts as staying there, or it would do less than holding still.
      if (this.actions.strokeMove(now.x, now.y)) mode.lastActive = event.timeStamp;
    } else if (mode.kind === 'turn') {
      const dx = now.x - before.x, dy = now.y - before.y;
      const elapsed = Math.max(1, event.timeStamp - mode.lastMove);
      mode.vx = 0.6 * mode.vx + 0.4 * (dx / elapsed);
      mode.vy = 0.6 * mode.vy + 0.4 * (dy / elapsed);
      mode.lastMove = event.timeStamp;
      this.actions.turn(dx, dy);
    } else if (mode.kind === 'pinch') {
      const { center, spread } = this.measurePinch();
      this.actions.turn(center.x - mode.center.x, center.y - mode.center.y);
      if (mode.spread > 0 && spread > 0) this.actions.zoom(mode.spread / spread);
      mode.center = center;
      mode.spread = spread;
    }
  }

  up(event: PointerInput): void {
    if (!this.pointers.delete(event.pointerId)) return;
    const { mode } = this;
    if (mode.kind === 'pressed') this.actions.tap(mode.at.x, mode.at.y);
    else if (mode.kind === 'stroke') this.actions.strokeEnd();
    else if (mode.kind === 'turn' && event.timeStamp - mode.lastMove < COAST_WINDOW_MS) {
      this.actions.turnRelease(mode.vx, mode.vy);
    }
    this.mode = this.pointers.size === 0 ? { kind: 'idle' } : { kind: 'spent' };
  }

  /** The browser took the pointer away, for example for a system gesture. */
  cancel(event: PointerInput): void {
    if (!this.pointers.delete(event.pointerId)) return;
    if (this.mode.kind === 'stroke') this.stopStroke(this.mode.since, event.timeStamp);
    this.mode = this.pointers.size === 0 ? { kind: 'idle' } : { kind: 'spent' };
  }

  /** Call every frame, so that holding still can do something. */
  tick(time: number): void {
    const { mode } = this;
    if (mode.kind === 'pressed') {
      const now = [...this.pointers.values()][0]!;
      const moved = Math.hypot(now.x - mode.at.x, now.y - mode.at.y) > mode.slop;
      mode.seen ??= time;
      if (moved ? time - mode.since >= mode.wait : time - mode.seen >= HOLD_MS) this.startStroke(mode.at, now, time);
    } else if (mode.kind === 'stroke' && time - mode.lastActive >= LINGER_MS) {
      mode.lastActive = time;
      this.actions.strokeLinger();
    }
  }

  private startStroke(from: Point, to: Point, time: number): void {
    this.mode = { kind: 'stroke', since: time, lastActive: time };
    this.actions.strokeStart(from.x, from.y);
    if (to.x !== from.x || to.y !== from.y) this.actions.strokeMove(to.x, to.y);
  }

  private startPinch(time: number): void {
    if (this.mode.kind === 'stroke') this.stopStroke(this.mode.since, time);
    this.mode = { kind: 'pinch', ...this.measurePinch() };
  }

  /** Keeps real work, and takes back a stroke too brief to be meant. */
  private stopStroke(since: number, time: number): void {
    if (time - since < SECOND_FINGER_MS) this.actions.strokeCancel();
    else this.actions.strokeEnd();
  }

  private measurePinch(): { center: Point; spread: number } {
    const [a, b] = [...this.pointers.values()] as [Point, Point];
    return { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, spread: Math.hypot(a.x - b.x, a.y - b.y) };
  }
}

/** Connects gestures to an element. Returns nothing; it lives with the page. */
export function listen(element: HTMLElement, gestures: Gestures, onZoom: (factor: number) => void): void {
  element.addEventListener('pointerdown', (event) => {
    element.setPointerCapture(event.pointerId);
    gestures.down(event);
  });
  element.addEventListener('pointermove', (event) => gestures.move(event));
  element.addEventListener('pointerup', (event) => gestures.up(event));
  element.addEventListener('pointercancel', (event) => gestures.cancel(event));
  element.addEventListener('contextmenu', (event) => event.preventDefault());
  element.addEventListener('wheel', (event) => {
    event.preventDefault();
    // Some mice report lines instead of pixels.
    const pixels = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1);
    onZoom(Math.exp(Math.max(-60, Math.min(60, pixels)) * 0.004));
  }, { passive: false });
}
