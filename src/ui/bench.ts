import { BIOMES, LAYERS, OPENING_LAYER, type BiomeEntry, type Layer, type LegendEntry, type Rgb } from '../render/palette.ts';
import { BIOME, type Biome } from '../sim/biomes.ts';
import { BRUSH } from '../sim/constants.ts';
import { MAX_NAME_LENGTH, SETTING_LIMITS, type Brush, type Tool, type WorldSettings } from '../sim/world.ts';
import { find, makeWayForPanel, narrowScreen } from './find.ts';

export interface BenchActions {
  /** A slider is moving; try the value without committing to it. */
  draft(change: Partial<WorldSettings>): void;
  /** The slider was released. */
  commitDraft(): void;
  /** The name is being typed. */
  editName(): void;
  /** The name was finished. */
  rename(name: string): void;
  reverseSpin(): void;
  /** Whether wind and rain should decide what grows on unpainted land. */
  live(on: boolean): void;
  /** Starts over with nothing but sea. */
  blankWorld(): void;
  /** Starts over with random continents. */
  newWorld(): void;
  undo(): void;
  redo(): void;
  chooseLayer(layer: Layer): void;
  showWind(visible: boolean): void;
  showClouds(visible: boolean): void;
  playSound(on: boolean): void;
  /** The tool, biome, size or strength changed. */
  brushChanged(): void;
}

/** In the order of the tray, and of the number keys. */
const TOOLS: readonly Tool[] = ['land', 'water', 'river', 'raise', 'lower', 'smooth'];
/** Under the living climate switch: what turning it on or off means. */
const LIVING_NOTE = { on: 'Mountains change the rain, even far away.', off: 'Rivers and lakes are only where you draw them.' } as const;

/** The controls around the planet. Holds the brush; everything else is told. */
export class Bench {
  private readonly actions: BenchActions;
  private readonly size = find<HTMLInputElement>('size');
  private readonly strength = find<HTMLInputElement>('strength');
  private readonly name = find<HTMLInputElement>('planet-name');
  private readonly sea = find<HTMLInputElement>('sea');
  private readonly warmth = find<HTMLInputElement>('warmth');
  private readonly living = find<HTMLInputElement>('living');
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
    // Warm land first: a phone shows only the start of this row.
    find('biomes').append(...BIOMES.filter(({ biome }) => biome !== BIOME.ocean).reverse().map(biomeChoice));
    find('layer').append(...(Object.keys(LAYERS) as Layer[]).map(layerChoice));
    // On small screens the planet matters more than the settings.
    makeWayForPanel(narrowScreen);

    find('brush').addEventListener('submit', (event) => event.preventDefault());
    find('brush').addEventListener('input', (event) => {
      const input = event.target as HTMLInputElement;
      if (input.type === 'range') fill(input);
      this.brushChanged();
    });
    for (const [slider, key] of [[this.sea, 'seaLevelM'], [this.warmth, 'warmthC']] as const) {
      slider.addEventListener('input', () => actions.draft({ [key]: Number(slider.value) }));
      slider.addEventListener('change', () => actions.commitDraft());
    }
    this.name.maxLength = MAX_NAME_LENGTH;
    this.name.addEventListener('input', () => actions.editName());
    this.name.addEventListener('change', () => actions.rename(this.name.value));
    this.name.addEventListener('keydown', (event) => {
      // Enter also picks a word in some input methods, which is not the end of the name.
      if (event.key === 'Enter' && !event.isComposing) this.name.blur();
    });
    this.living.addEventListener('change', () => actions.live(this.living.checked));
    this.spin.addEventListener('click', () => actions.reverseSpin());
    find('blank-world').addEventListener('click', () => actions.blankWorld());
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
    this.showLegend(OPENING_LAYER);
    this.markChoice();
  }

  get brush(): Brush {
    const { value, dataset } = document.querySelector<HTMLInputElement>('#brush input[name="tool"]:checked')!;
    const tool = value as Tool, radius = Number(this.size.value), strength = Number(this.strength.value);
    // A river is a line. Its size is how much water it carries, which a stroke keeps as its strength.
    if (tool === 'river') {
      const share = (radius - BRUSH.minRadius) / (BRUSH.maxRadius - BRUSH.minRadius);
      return { tool, radius: BRUSH.minRadius, strength: 1 + Math.round(share * (BRUSH.maxStrength - 1)) };
    }
    return tool === 'biome' ? { tool, biome: Number(dataset.biome) as Biome, radius, strength } : { tool, radius, strength };
  }

  /** Brings every control in line with the world. */
  show(name: string, settings: WorldSettings, canUndo: boolean, canRedo: boolean): void {
    this.name.value = name;
    this.sea.value = String(settings.seaLevelM);
    this.warmth.value = String(settings.warmthC);
    for (const slider of [this.sea, this.warmth]) fill(slider);
    this.spin.dataset.toward = settings.spin === 1 ? 'east' : 'west';
    this.living.checked = settings.living;
    document.documentElement.dataset.weather = settings.living ? 'living' : 'steady';
    find('living-note').textContent = LIVING_NOTE[settings.living ? 'on' : 'off'];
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
    list.replaceChildren(...legend.map((entry) => {
      const item = document.createElement('li');
      item.append('biome' in entry ? this.legendButton(entry as BiomeEntry) : entry.label);
      return item;
    }));
    this.markChoice();
  }

  /** The key to the biomes doubles as a way to pick one to draw. */
  private legendButton({ biome, label, color }: BiomeEntry): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.biome = String(biome);
    button.title = `Draw ${label.toLowerCase()}`;
    button.style.setProperty('--swatch', css(color));
    button.append(label);
    button.addEventListener('click', () => this.chooseBiome(biome));
    return button;
  }

  private chooseBiome(biome: Biome): void {
    if (biome === BIOME.ocean) this.chooseTool('water');
    else {
      const choice = document.querySelector<HTMLInputElement>(`#biomes input[data-biome="${biome}"]`)!;
      choice.checked = true;
      choice.parentElement!.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      this.brushChanged();
    }
  }

  private brushChanged(): void {
    this.markChoice();
    this.actions.brushChanged();
  }

  /** Keeps the key and the strength slider in line with the tool. */
  private markChoice(): void {
    const { tool, biome } = this.brush, chosen = tool === 'water' ? BIOME.ocean : biome;
    for (const button of find('legend').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.biome === String(chosen)));
    }
    this.strength.disabled = tool === 'river';
  }

  private shortcut(event: KeyboardEvent): void {
    // Digits, brackets and undo belong to the name while it is being typed.
    if (event.target === this.name) return;
    const command = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (command && key === 'z') (event.shiftKey ? this.actions.redo : this.actions.undo)();
    else if (command && key === 'y') this.actions.redo();
    else if (command || event.altKey) return;
    else if (key >= '1' && key <= '6') this.chooseTool(TOOLS[Number(key) - 1]!);
    else if (key === '[') this.resize(-3);
    else if (key === ']') this.resize(3);
    else return;
    event.preventDefault();
  }

  private chooseTool(tool: Tool): void {
    document.querySelector<HTMLInputElement>(`#tools input[value="${tool}"]`)!.checked = true;
    this.brushChanged();
  }

  private resize(steps: number): void {
    this.size.value = String(Number(this.size.value) + steps);
    fill(this.size);
    this.brushChanged();
  }
}

function layerChoice(layer: Layer): HTMLLabelElement {
  const choice = document.createElement('label'), input = document.createElement('input');
  Object.assign(input, { type: 'radio', name: 'layer', value: layer, checked: layer === OPENING_LAYER });
  choice.append(input, LAYERS[layer].label);
  return choice;
}

function biomeChoice({ biome, label, color }: BiomeEntry): HTMLLabelElement {
  const choice = document.createElement('label'), input = document.createElement('input'), name = document.createElement('span');
  Object.assign(input, { type: 'radio', name: 'tool', value: 'biome' });
  input.dataset.biome = String(biome);
  choice.style.setProperty('--swatch', css(color));
  name.textContent = label;
  choice.append(input, name);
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
