import { OPENING_LAYER, type Layer } from '../render/palette.ts';
import { find, makeWayForPanel, narrowScreen } from './find.ts';

export interface LabActions {
  chooseLayer(layer: Layer): void;
  openEarth(): void;
  /** The lab opened or closed, so the planet may need to move over. */
  resized(): void;
}

/** "Look inside": the steps of the simulation, each with the map it produces. */
export class Lab {
  private readonly panel = find('lab');
  private readonly button = find<HTMLButtonElement>('look');
  private readonly steps = [...document.querySelectorAll<HTMLDetailsElement>('#steps details')];
  private readonly actions: LabActions;
  /** The colour key sits in the World panel and moves here while the lab is open. */
  private readonly key = find('key');
  private readonly keyHome = this.key.parentElement!;
  private readonly keyNext = this.key.nextElementSibling;

  constructor(actions: LabActions) {
    this.actions = actions;
    this.button.addEventListener('click', () => (this.panel.hidden ? this.open() : this.close()));
    find('close-lab').addEventListener('click', () => {
      this.close();
      this.button.focus();
    });
    this.panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') find('close-lab').click();
    });
    find('earth').addEventListener('click', () => actions.openEarth());
    for (const step of this.steps) {
      step.addEventListener('toggle', () => {
        if (!step.open) return;
        actions.chooseLayer(step.dataset.layer as Layer);
        step.scrollIntoView({ block: 'nearest' });
      });
    }
  }

  private open(): void {
    this.panel.hidden = false;
    find('lab-key').append(this.key);
    makeWayForPanel(narrowScreen);
    this.finish(true);
  }

  /** Leaving the lab brings back the finished picture. */
  private close(): void {
    this.panel.hidden = true;
    this.keyHome.insertBefore(this.key, this.keyNext);
    for (const step of this.steps) step.open = false;
    this.actions.chooseLayer(OPENING_LAYER);
    this.finish(false);
  }

  private finish(open: boolean): void {
    this.button.setAttribute('aria-expanded', String(open));
    this.actions.resized();
  }
}
