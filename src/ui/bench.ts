import { LAYERS, type Layer, type LegendEntry, type Rgb } from '../render/palette.ts';
import { BRUSH } from '../sim/constants.ts';
import { SETTING_LIMITS, type Brush, type Tool, type WorldSettings } from '../sim/world.ts';
import { find, makeWayForPanel, narrowScreen } from './find.ts';

export interface BenchActions {
  /** A slider is moving; try the value without committing to it. */
  draft(change: Partial<WorldSettings>): void;
  /** The slider was released. */
  commitDraft(): void;
  reverseSpin(): void;
  newWorld(): void;
  undo(): void;
  redo(): void;
  chooseLayer(layer: Layer): void;
  showWind(visible: boolean): void;
  showClouds(visible: boolean): void;
  playSound(on: boolean): void;
  /** The tool, size or strength changed. */
  brushChanged(): void;
}

const TOOLS: readonly Tool[] = ['raise', 'lower', 'smooth'];

/** The controls around the planet. Holds the brush; everything else is told. */
export class Bench {
  private readonly actions: BenchActions;
  private readonly size = find<HTMLInputElement>('size');
  private readonly strength = find<HTMLInputElement>('strength');
  private readonly sea = find<HTMLInputElement>('sea');
  private readonly warmth = find<HTMLInputElement>('warmth');
  private readonly spin = find<HTMLButtonElement>('spin');
  private readonly undo = find<HTMLButtonElement>('undo');
  private readonly redo = find<HTMLButtonElement>('redo');
  private readonly hintLine = find('hint');
  private readonly reading = find('reading');

  constructor(actions: BenchActions) {
    this.actions = actions;
    this.size.min = String(BRUSH.minRadius);
    this.size.max = String(BRUSH.maxRadius);
    this.strength.max = String(BRUSH.maxStrength);
    for (const [slider, limits] of [[this.sea, SETTING_LIMITS.seaLevelM], [this.warmth, SETTING_LIMITS.warmthC]] as const) {
      Object.assign(slider, { min: String(limits.min), max: String(limits.max), step: String(limits.step) });
    }
    for (const slider of [this.size, this.strength]) fill(slider);
    find('layer').append(...(Object.keys(LAYERS) as Layer[]).map(layerChoice));
    // On small screens the planet matters more than the settings.
    makeWayForPanel(narrowScreen);

    find('brush').addEventListener('submit', (event) => event.preventDefault());
    find('brush').addEventListener('input', (event) => {
      const input = event.target as HTMLInputElement;
      if (input.type === 'range') fill(input);
      actions.brushChanged();
    });
    for (const [slider, key] of [[this.sea, 'seaLevelM'], [this.warmth, 'warmthC']] as const) {
      slider.addEventListener('input', () => actions.draft({ [key]: Number(slider.value) }));
      slider.addEventListener('change', () => actions.commitDraft());
    }
    this.spin.addEventListener('click', () => actions.reverseSpin());
    find('new-world').addEventListener('click', () => actions.newWorld());
    this.undo.addEventListener('click', () => actions.undo());
    this.redo.addEventListener('click', () => actions.redo());
    find('layer').addEventListener('change', (event) => {
      this.chooseLayer((event.target as HTMLInputElement).value as Layer);
    });
    const toggle = (id: string, use: (on: boolean) => void): void => {
      const box = find<HTMLInputElement>(id);
      box.addEventListener('change', () => use(box.checked));
    };
    toggle('clouds', (on) => actions.showClouds(on));
    toggle('wind', (on) => actions.showWind(on));
    toggle('sound', (on) => actions.playSound(on));
    window.addEventListener('keydown', (event) => this.shortcut(event));
    this.showLegend('natural');
  }

  get brush(): Brush {
    const tool = document.querySelector<HTMLInputElement>('#tools input:checked')!.value as Tool;
    return { tool, radius: Number(this.size.value), strength: Number(this.strength.value) };
  }

  /** Brings every control in line with the world. */
  show(settings: WorldSettings, canUndo: boolean, canRedo: boolean): void {
    this.sea.value = String(settings.seaLevelM);
    this.warmth.value = String(settings.warmthC);
    for (const slider of [this.sea, this.warmth]) fill(slider);
    this.spin.dataset.toward = settings.spin === 1 ? 'east' : 'west';
    find('sea-value').textContent = `${signed(settings.seaLevelM)} m`;
    find('warmth-value').textContent = `${signed(settings.warmthC)} °C`;
    this.undo.disabled = !canUndo;
    this.redo.disabled = !canRedo;
  }

  /** Switches the map, from the picker or from elsewhere. */
  chooseLayer(layer: Layer): void {
    document.querySelector<HTMLInputElement>(`#layer input[value="${layer}"]`)!.checked = true;
    this.showLegend(layer);
    this.actions.chooseLayer(layer);
  }

  /** Puts the value under the brush into words, below the colour key. */
  read(text: string): void {
    if (this.reading.textContent !== text) this.reading.textContent = text;
  }

  /** Shows one line of advice, or none. */
  hint(text: string): void {
    this.hintLine.textContent = text;
    this.hintLine.classList.toggle('gone', text === '');
  }

  private showLegend(layer: Layer): void {
    const { legend, unit } = LAYERS[layer];
    const list = find('legend');
    list.ariaLabel = unit ? `Map colours, ${unit}` : 'Map colours';
    list.classList.toggle('scale', unit !== undefined);
    list.dataset.unit = unit ?? '';
    list.style.setProperty('--scale', unit ? scaleGradient(legend) : null);
    list.replaceChildren(...legend.map(({ label, color }) => {
      const item = document.createElement('li');
      if (!unit) item.style.setProperty('--swatch', css(color));
      item.append(label);
      return item;
    }));
  }

  private shortcut(event: KeyboardEvent): void {
    const command = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (command && key === 'z') (event.shiftKey ? this.actions.redo : this.actions.undo)();
    else if (command && key === 'y') this.actions.redo();
    else if (command || event.altKey) return;
    else if (key >= '1' && key <= '3') this.chooseTool(TOOLS[Number(key) - 1]!);
    else if (key === '[') this.resize(-3);
    else if (key === ']') this.resize(3);
    else return;
    event.preventDefault();
  }

  private chooseTool(tool: Tool): void {
    document.querySelector<HTMLInputElement>(`#tools input[value="${tool}"]`)!.checked = true;
    this.actions.brushChanged();
  }

  private resize(steps: number): void {
    this.size.value = String(Number(this.size.value) + steps);
    fill(this.size);
    this.actions.brushChanged();
  }
}

function layerChoice(layer: Layer): HTMLLabelElement {
  const choice = document.createElement('label'), input = document.createElement('input');
  Object.assign(input, { type: 'radio', name: 'layer', value: layer, checked: layer === 'natural' });
  choice.append(input, LAYERS[layer].label);
  return choice;
}

/** Tells the style sheet how far along its track a slider is, from 0 to 1. */
function fill(slider: HTMLInputElement): void {
  const min = Number(slider.min), max = Number(slider.max);
  slider.style.setProperty('--at', String((Number(slider.value) - min) / (max - min)));
}

/** Spaces the entries evenly between the insets, so each colour sits above its number. */
function scaleGradient(legend: readonly LegendEntry[]): string {
  const stops = legend.flatMap(({ color, below }, i) => {
    const at = `calc(var(--inset) + (100% - 2 * var(--inset)) * ${i / (legend.length - 1)})`;
    return below ? [`${css(below)} ${at}`, `${css(color)} ${at}`] : [`${css(color)} ${at}`];
  });
  return `linear-gradient(to right, ${stops.join(', ')})`;
}

function css(color: Rgb): string {
  return `rgb(${color.join(' ')})`;
}

function signed(value: number): string {
  return `${value > 0 ? '+' : ''}${value}`;
}
