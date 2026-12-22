/** Repeats the checksum from src/share/codec.ts, to test what lies behind it. */
export function withChecksum(body: Uint8Array): Uint8Array {
  let hash = 0x811c9dc5;
  for (const byte of body) hash = Math.imul(hash ^ byte, 0x01000193);
  const sum = ((hash >>> 16) ^ hash) & 0xffff;
  return Uint8Array.from([...body, sum >> 8, sum & 255]);
}
