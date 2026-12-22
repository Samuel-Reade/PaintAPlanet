import { find } from './find.ts';

/** Replaces the planet and its controls with a picture and a sentence on what went wrong. */
export function showStill(message: string): void {
  for (const id of ['globe', 'hint', 'brush', 'world', 'lab', 'pin', 'place']) find(id).hidden = true;
  find('still').hidden = false;
  find('still-message').textContent = message;
}
