// Port of Godot 4.4's `hash(Variant)` for the value types the game uses as RNG
// seeds: int, float, bool, null, String and (nested) Array.
// Call sites: SecondaryMissionManager (hash([seed, player, "secondary_deck"])),
// AIDecisionMaker (hash("%d|%d|%s")), RNGService test mode, TerrainVisual.
//
// GDScript has no int/float distinction in JSON, so callers say which they mean:
// pass a bigint or GodotInt for int, GodotFloat for float. A plain JS number is
// treated as int when it is an integer, else as float.

const HASH_MURMUR3_SEED = 0x7f07c65;
const VARIANT_ARRAY = 28; // Variant::ARRAY in Godot 4.4

export class GodotFloat {
  readonly value: number;
  constructor(value: number) { this.value = value; }
}
export const gdFloat = (v: number) => new GodotFloat(v);

export type GodotValue = null | boolean | number | bigint | string | GodotFloat | GodotValue[];

function murmur3One32(input: number, seed = HASH_MURMUR3_SEED): number {
  let k = Math.imul(input >>> 0, 0xcc9e2d51);
  k = (k << 15) | (k >>> 17);
  k = Math.imul(k, 0x1b873593);
  let h = (seed ^ k) >>> 0;
  h = (h << 13) | (h >>> 19);
  return (Math.imul(h, 5) + 0xe6546b64) >>> 0;
}

function fmix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Godot hash_one_uint64 (Thomas Wang's 64-bit mix, truncated to 32 bits). */
export function hashInt(value: number | bigint): number {
  const M = (1n << 64n) - 1n;
  let v = BigInt.asUintN(64, BigInt(value));
  v = (~v + (v << 18n)) & M;
  v = v ^ (v >> 31n);
  v = (v * 21n) & M;
  v = v ^ (v >> 11n);
  v = (v + (v << 6n)) & M;
  v = v ^ (v >> 22n);
  return Number(v & 0xffffffffn);
}

/** Godot hash_murmur3_one_double (no final mix). +0/-0 hash the same. */
export function hashFloat(value: number): number {
  const buf = new DataView(new ArrayBuffer(8));
  buf.setFloat64(0, value === 0 ? 0 : value, true);
  const lo = buf.getUint32(0, true), hi = buf.getUint32(4, true);
  return murmur3One32(hi, murmur3One32(lo));
}

/** Godot String::hash: djb2 over UTF-32 code points. */
export function hashString(s: string): number {
  let h = 5381;
  for (const ch of s) h = (Math.imul(h, 33) + (ch.codePointAt(0) as number)) >>> 0;
  return h;
}

/** GDScript `hash(value)`; returns the uint32 Godot returns (as a non-negative int). */
export function godotHash(value: GodotValue): number {
  if (value === null) return 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'bigint') return hashInt(value);
  if (typeof value === 'number') return Number.isInteger(value) ? hashInt(value) : hashFloat(value);
  if (typeof value === 'string') return hashString(value);
  if (value instanceof GodotFloat) return hashFloat(value.value);
  if (Array.isArray(value)) {
    let h = murmur3One32(VARIANT_ARRAY);
    for (const item of value) h = murmur3One32(godotHash(item), h);
    return fmix32(h);
  }
  throw new TypeError(`godotHash: unsupported value ${String(value)}`);
}
