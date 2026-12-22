export interface KeyboardActions {
  turnBy(longitude: number, latitude: number): void;
  zoom(factor: number): void;
  strokeStart(): void;
  /** Called every frame while Space is held. */
  strokeContinue(time: number): void;
  strokeEnd(): void;
  /** Asks about the place at the centre. */
  inspect(): void;
}

/** Radians per second while an arrow key is held. */
const TURN_SPEED = 0.7;
const ZOOM_STEP = 0.85;

/** Lets the keyboard do what the pointer does: turn, zoom and sculpt. */
export class Keyboard {
  private readonly actions: KeyboardActions;
  private readonly held = new Set<string>();

  constructor(element: HTMLElement, actions: KeyboardActions) {
    this.actions = actions;
    element.addEventListener('keydown', (event) => this.down(event));
    element.addEventListener('keyup', (event) => this.up(event.key));
    // Without this, a key released elsewhere would stay held forever.
    element.addEventListener('blur', () => [...this.held].forEach((key) => this.up(key)));
  }

  /** Call every frame. */
  tick(time: number, seconds: number): void {
    const axis = (minus: string, plus: string): number => Number(this.held.has(plus)) - Number(this.held.has(minus));
    const east = axis('ArrowLeft', 'ArrowRight'), north = axis('ArrowDown', 'ArrowUp');
    if (east !== 0 || north !== 0) this.actions.turnBy(east * TURN_SPEED * seconds, north * TURN_SPEED * seconds);
    if (this.held.has(' ')) this.actions.strokeContinue(time);
  }

  private down(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === '+' || event.key === '=') this.actions.zoom(ZOOM_STEP);
    else if (event.key === '-') this.actions.zoom(1 / ZOOM_STEP);
    else if (event.key === 'Enter') this.actions.inspect();
    else if (event.key === ' ' || event.key.startsWith('Arrow')) {
      if (event.key === ' ' && !this.held.has(' ')) this.actions.strokeStart();
      this.held.add(event.key);
    } else return;
    event.preventDefault();
  }

  private up(key: string): void {
    if (this.held.delete(key) && key === ' ') this.actions.strokeEnd();
  }
}
