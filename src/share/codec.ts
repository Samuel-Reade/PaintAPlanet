import { BIOME, type Biome } from '../sim/biomes.ts';
import { BRUSH, PLANET_RADIUS_KM, RIVER } from '../sim/constants.ts';
import { decodeDirection, DIRECTION_STEPS } from '../sim/direction.ts';
import { cleanName, draws, MAX_NAME_LENGTH, OCEAN_SEED, SETTING_LIMITS, type Stroke, type Tool, type World } from '../sim/world.ts';
import { BitReader, BitWriter, fold, unfold } from './bits.ts';

/**
 * Worlds as bytes, for links and files.
 *
 * Version 3, in order: version (8 bits), seed, sea level in metres, warmth in
 * tenths of a degree, spin (1 bit), living climate (1 bit), length of the name in
 * bytes, the name in UTF-8, number of strokes, the strokes, padding to a whole byte, and a 16-bit checksum. A stroke is its
 * tool (3 bits), for the biome tool its biome (4), for tools that need the shore
 * the sea level in metres, radius (6), strength (4), the usual width of its steps
 * (3), its number of points, the first point (12 + 12) and then the steps between
 * points. Numbers without a width use the Exp-Golomb code in bits.ts.
 *
 * Version 2 had no name. Version 1 also had no living bit, because every climate was alive, and only the
 * first three tools, in 2 bits.
 *
 * A change to anything above needs a new version number, and code that still
 * reads the old one. So does a change to the terrain noise or the brush, since
 * a world is stored as the recipe for its ground, not the ground itself. The real
 * Earth is the exception: it may be corrected, and old edits then land on the
 * corrected ground.
 */
export const FORMAT_VERSION = 3;

/**
 * Brush work a stored world may ask for: dabs times radius squared, which is
 * what replaying them costs. The laptop does 30 million a second. A drag across
 * a continent is about 50 thousand, and a link holds some hundred of those.
 */
export const MAX_WORK = { link: 5e7, file: 5e8 } as const;
export const MAX_SEED = OCEAN_SEED;

const TOOLS: readonly Tool[] = ['raise', 'lower', 'smooth', 'land', 'water', 'river', 'biome'];
const SEED_ORDER = 19, SEA_ORDER = 6, WARMTH_ORDER = 4, STROKES_ORDER = 4, POINTS_ORDER = 5;
/** Most strokes are drawn with the sea at zero, which then takes one bit. */
const SHORE_ORDER = 0;
/** A planet without a name spends one bit on it. */
const NAME_ORDER = 0;
/** UTF-8 takes at most three bytes for each UTF-16 unit. */
const MAX_NAME_BYTES = 3 * MAX_NAME_LENGTH;
/** The smallest brush of version 1. */
const OLD_MIN_RADIUS = 10;
/** The biome tool paints any of these. Ocean belongs to the water tool. */
const PAINTS: ReadonlySet<number> = new Set(Object.values(BIOME).filter((biome) => biome !== BIOME.ocean));
const CHECKSUM_BYTES = 2;
/** One step along a river, in the units of MAX_WORK. Each becomes part of the picture, which costs more than its bed. */
const RIVER_STEP_WORK = 800;

/** Why some data is not a world, in words a visitor can read. */
export class WorldFormatError extends Error {}

export function encodeWorld({ name, seed, settings, strokes }: World): Uint8Array {
  const out = new BitWriter();
  out.write(FORMAT_VERSION, 8);
  out.writeNumber(seed, SEED_ORDER);
  out.writeNumber(fold(Math.round(settings.seaLevelM)), SEA_ORDER);
  out.writeNumber(fold(Math.round(settings.warmthC * 10)), WARMTH_ORDER);
  out.write(settings.spin === 1 ? 1 : 0, 1);
  out.write(settings.living ? 1 : 0, 1);
  const letters = new TextEncoder().encode(cleanName(name ?? ''));
  out.writeNumber(letters.length, NAME_ORDER);
  for (const byte of letters) out.write(byte, 8);
  out.writeNumber(strokes.length, STROKES_ORDER);
  for (const stroke of strokes) writeStroke(out, stroke);
  const body = out.finish();
  const sum = checksum(body);
  return Uint8Array.from([...body, sum >> 8, sum & 255]);
}

/** Reads a stored world. Never trusts the data: anything odd is an error. */
export function decodeWorld(bytes: Uint8Array, maxWork: number): World {
  const body = bytes.subarray(0, -CHECKSUM_BYTES);
  const sum = (bytes.at(-2)! << 8) | bytes.at(-1)!;
  // Every version ends in this checksum, which tells a newer world from a garbled one.
  if (bytes.length <= CHECKSUM_BYTES || checksum(body) !== sum) throw damaged();
  if (bytes[0]! > FORMAT_VERSION) throw new WorldFormatError('That world was made with a newer version of Paint A Planet.');
  if (bytes[0]! < 1) throw damaged();
  try {
    return readBody(new BitReader(body), maxWork);
  } catch (error) {
    if (error instanceof RangeError) throw damaged();
    throw error;
  }
}

function readBody(input: BitReader, maxWork: number): World {
  const version = input.read(8); // Already checked.
  const seed = inRange(input.readNumber(SEED_ORDER), 0, MAX_SEED);
  const { seaLevelM, warmthC } = SETTING_LIMITS;
  const settings = {
    seaLevelM: inRange(unfold(input.readNumber(SEA_ORDER)), seaLevelM.min, seaLevelM.max),
    warmthC: inRange(unfold(input.readNumber(WARMTH_ORDER)) / 10, warmthC.min, warmthC.max),
    spin: input.read(1) === 1 ? 1 : -1,
    living: version === 1 || input.read(1) === 1,
  } as const;
  const name = version < 3 ? '' : readName(input);
  const count = input.readNumber(STROKES_ORDER);
  const strokes: Stroke[] = [];
  let work = 0;
  for (let n = 0; n < count; n++) {
    const stroke = readStroke(input, version);
    work += brushWork(stroke);
    if (work > maxWork) throw new WorldFormatError('That world holds too much brush work to open.');
    strokes.push(stroke);
  }
  if (input.left >= 8 || input.read(input.left) !== 0) throw damaged();
  return { ...(name && { name }), seed, settings, strokes };
}

function readName(input: BitReader): string {
  const length = inRange(input.readNumber(NAME_ORDER), 0, MAX_NAME_BYTES);
  const letters = Uint8Array.from({ length }, () => input.read(8));
  try {
    return cleanName(new TextDecoder('utf-8', { fatal: true }).decode(letters));
  } catch {
    throw damaged();
  }
}

function writeStroke(out: BitWriter, { tool, biome, seaLevelM, radius, strength, points }: Stroke): void {
  const steps: number[] = [];
  for (let p = 2; p < points.length; p++) steps.push(fold(points[p]! - points[p - 2]!));
  const order = cheapestOrder(steps);
  out.write(TOOLS.indexOf(tool), 3);
  if (tool === 'biome') out.write(biome!, 4);
  if (needsShore(tool)) out.writeNumber(fold(Math.round(seaLevelM ?? 0)), SHORE_ORDER);
  out.write(radius, 6);
  out.write(strength, 4);
  out.write(order, 3);
  out.writeNumber(points.length / 2 - 1, POINTS_ORDER);
  out.write(points[0]!, 12);
  out.write(points[1]!, 12);
  for (const step of steps) out.writeNumber(step, order);
}

function needsShore(tool: Tool): boolean {
  return draws(tool) || tool === 'river';
}

function readStroke(input: BitReader, version: number): Stroke {
  const code = input.read(version === 1 ? 2 : 3);
  const tool = version === 1 && code > 2 ? undefined : TOOLS[code];
  if (!tool) throw damaged();
  const biome = tool === 'biome' ? input.read(4) as Biome : undefined;
  if (biome !== undefined && !PAINTS.has(biome)) throw damaged();
  const { min, max } = SETTING_LIMITS.seaLevelM;
  const seaLevelM = needsShore(tool) ? inRange(unfold(input.readNumber(SHORE_ORDER)), min, max) : undefined;
  const radius = inRange(input.read(6), version === 1 ? OLD_MIN_RADIUS : BRUSH.minRadius, BRUSH.maxRadius);
  const strength = inRange(input.read(4), 1, BRUSH.maxStrength);
  const order = input.read(3);
  const more = input.readNumber(POINTS_ORDER);
  // Each further point takes at least two bits, so this bounds the memory used.
  if (more * 2 > input.left) throw damaged();
  const points = [input.read(12), input.read(12)];
  for (let p = 2; p < 2 * more + 2; p++) {
    points.push(inRange(points[p - 2]! + unfold(input.readNumber(order)), 0, DIRECTION_STEPS));
  }
  return {
    tool, ...(biome !== undefined && { biome }), ...(seaLevelM !== undefined && { seaLevelM }), radius, strength, points,
  };
}

/** What replaying a stroke costs, in the units of MAX_WORK. */
export function brushWork({ tool, radius, points }: Stroke): number {
  const spacing = (radius * BRUSH.radiusStepKm * BRUSH.spacing) / PLANET_RADIUS_KM;
  let dabs = points.length / 2, angle = 0;
  let from = decodeDirection(points[0]!, points[1]!);
  for (let p = 2; p < points.length; p += 2) {
    const to = decodeDirection(points[p]!, points[p + 1]!);
    const chord = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    const step = 2 * Math.asin(Math.min(1, chord / 2));
    angle += step;
    dabs += step / spacing;
    from = to;
  }
  if (tool === 'river') return (points.length / 2 + (angle * PLANET_RADIUS_KM) / RIVER.stepKm) * RIVER_STEP_WORK;
  // Drawing also works on the shallows around the brush.
  const reach = draws(tool) ? radius + BRUSH.shelfKm / BRUSH.radiusStepKm : radius;
  return dabs * reach ** 2;
}

function cheapestOrder(steps: readonly number[]): number {
  let best = 0, bestBits = Infinity;
  for (let order = 0; order < 8; order++) {
    let bits = 0;
    for (const step of steps) bits += 2 * (32 - Math.clz32(step + 2 ** order)) - order - 1;
    if (bits < bestBits) [best, bestBits] = [order, bits];
  }
  return best;
}

/** Catches links that lost a piece on the way, not tampering. */
function checksum(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return ((hash >>> 16) ^ hash) & 0xffff;
}

function inRange(value: number, min: number, max: number): number {
  if (value < min || value > max) throw damaged();
  return value;
}

function damaged(): WorldFormatError {
  return new WorldFormatError('That world is damaged or incomplete.');
}
