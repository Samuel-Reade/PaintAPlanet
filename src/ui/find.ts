/** Matches where the style sheet stacks the panels instead of spreading them out. */
export const smallScreen = window.matchMedia('(max-width: 720px)');

/** Matches where the planet is hard to see between two side panels. */
export const narrowScreen = window.matchMedia('(max-width: 1000px)');

/** The element with an id that index.html promises to contain. */
export function find<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`index.html is missing #${id}`);
  return element as T;
}

/** Closes the World panel where the screen has no room for another one beside it. */
export function makeWayForPanel(screen = smallScreen): void {
  if (screen.matches) find<HTMLDetailsElement>('world').open = false;
}
