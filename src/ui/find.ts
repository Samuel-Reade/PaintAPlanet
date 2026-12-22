/** Matches where the style sheet stacks the panels instead of spreading them out. */
export const smallScreen = window.matchMedia('(max-width: 720px)');

/** The element with an id that index.html promises to contain. */
export function find<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`index.html is missing #${id}`);
  return element as T;
}

/** Small screens have room for one panel at a time, so another one takes over. */
export function makeWayForPanel(): void {
  if (smallScreen.matches) find<HTMLDetailsElement>('world').open = false;
}
