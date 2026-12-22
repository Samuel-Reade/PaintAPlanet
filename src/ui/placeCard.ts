import { biomeStyle } from '../render/palette.ts';
import type { Place } from '../sim/explain.ts';
import { find, smallScreen } from './find.ts';

/** Space kept between the card, the place it describes and other panels, px. */
const GAP = 18;

/** A small card about one place, next to a pin on the planet. */
export class PlaceCard {
  private readonly card = find('place');
  private readonly pin = find('pin');
  private readonly title = find('place-title');
  private readonly facts = find('place-facts');
  private readonly why = find('place-why');

  constructor(onClose: () => void) {
    find('close-place').addEventListener('click', onClose);
  }

  get isOpen(): boolean {
    return !this.card.hidden;
  }

  show(place: Place): void {
    const { label, color } = biomeStyle(place.biome);
    this.title.textContent = label;
    this.title.style.setProperty('--swatch', `rgb(${color.join(' ')})`);
    const facts: [string, string][] = [
      place.heightM < 0 ? ['Depth', `${whole(-place.heightM)} m`] : ['Elevation', `${whole(place.heightM)} m`],
      ['Temperature', `${place.temperatureC.toFixed(1).replace('-', '−')} °C`],
      ['Rainfall', `${whole(place.rainfallMm)} mm a year`],
    ];
    if (place.riverM3S !== undefined) facts.push(['River', `${whole(place.riverM3S)} m³/s`]);
    this.facts.replaceChildren(...facts.flatMap(([name, value]) => {
      const term = document.createElement('dt'), detail = document.createElement('dd');
      term.textContent = name;
      detail.textContent = value;
      return [term, detail];
    }));
    this.why.textContent = place.why;
    this.card.hidden = this.pin.hidden = false;
  }

  hide(): void {
    this.card.hidden = this.pin.hidden = true;
  }

  /** Keeps the pin on its place and the card beside it. Call every frame. */
  follow({ x, y, visible }: { x: number; y: number; visible: boolean }): void {
    if (!this.isOpen) return;
    this.pin.style.translate = `${x}px ${y}px`;
    this.pin.classList.toggle('behind', !visible);
    // On small screens the style sheet puts the card above the tray instead.
    if (smallScreen.matches) {
      this.card.style.translate = '';
      return;
    }
    const { offsetWidth: width, offsetHeight: height } = this.card;
    const left = rightEdge('lab') + GAP, right = leftEdge('world', y, height) - GAP;
    // Grow away from the middle of the planet, so the card hides less of it.
    const outward = x < window.innerWidth / 2 ? x - GAP - width : x + GAP;
    const inward = x < window.innerWidth / 2 ? x + GAP : x - GAP - width;
    const fits = outward >= left && outward + width <= right;
    const at = Math.max(left, Math.min(right - width, fits ? outward : inward));
    const bottom = find('brush').offsetTop - GAP;
    this.card.style.translate = `${Math.round(at)}px ${Math.round(Math.max(GAP, Math.min(bottom - height, y - height / 2)))}px`;
  }
}

function rightEdge(id: string): number {
  const panel = find(id);
  return panel.hidden ? 0 : panel.getBoundingClientRect().right;
}

/** Where a panel on the right begins, if it reaches down to the card. */
function leftEdge(id: string, y: number, height: number): number {
  const box = find(id).getBoundingClientRect();
  return box.bottom + GAP > y - height / 2 ? box.left : window.innerWidth;
}

function whole(value: number): string {
  return Math.round(value).toLocaleString('en');
}
