import type { World } from '../sim/world.ts';
import { brushWork, decodeWorld, encodeWorld, MAX_WORK, WorldFormatError } from './codec.ts';

/** Longest link worth handing out, in characters. Beyond it, offer a file. */
export const MAX_LINK_LENGTH = 8192;
/** Largest world file worth reading, in bytes. */
export const MAX_FILE_BYTES = 1_000_000;

const KEY = '#world=';

/** A link that rebuilds the world, or undefined if the world is too large for one. */
export function linkTo(world: World, page: string): string | undefined {
  if (world.strokes.reduce((sum, stroke) => sum + brushWork(stroke), 0) > MAX_WORK.link) return undefined;
  const link = page.split('#')[0] + KEY + toText(encodeWorld(world));
  return link.length <= MAX_LINK_LENGTH ? link : undefined;
}

/** The world in a page address's fragment, or undefined if it names none. */
export function worldInFragment(fragment: string): World | undefined {
  if (!fragment.startsWith(KEY)) return undefined;
  if (fragment.length > MAX_LINK_LENGTH) throw new WorldFormatError('That link is too long to be a world.');
  return decodeWorld(fromText(fragment.slice(KEY.length)), MAX_WORK.link);
}

/** Bytes as letters, digits, - and _, which survive any address bar or chat. */
function toText(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function fromText(text: string): Uint8Array {
  if (!/^[\w-]*$/.test(text)) throw new WorldFormatError('That link is damaged or incomplete.');
  try {
    return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  } catch {
    throw new WorldFormatError('That link is damaged or incomplete.');
  }
}

/** Reads a world file the visitor picked. */
export async function worldInFile(file: Blob): Promise<World> {
  if (file.size > MAX_FILE_BYTES) throw new WorldFormatError('That file is too large to be a world.');
  return decodeWorld(new Uint8Array(await file.arrayBuffer()), MAX_WORK.file);
}
