// Reading the goldens written by 40k/tools/parity/*_goldens.gd through
// data_goldens_lib.gd (insertion-ordered keys; floats always carry a '.';
// non-finite floats are the strings "NaN" / "Infinity" / "-Infinity").
// JS numbers cannot tell 3 from 3.0, so values are plain numbers here.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- goldens are untyped JSON
export function readGolden<T = any>(name: string): T {
  const buf = readFileSync(join(FIXTURES, name));
  const text = new TextDecoder().decode(name.endsWith('.gz') ? gunzipSync(buf) : buf);
  // ints beyond 2^53 (int64 seeds) come back as BigInt, from the source text
  const reviver = function (_k: string, v: unknown, ctx?: { source?: string }) {
    if (typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v) && ctx?.source !== undefined && /^-?\d+$/.test(ctx.source)) return BigInt(ctx.source);
    return v;
  };
  return JSON.parse(text, reviver as (this: unknown, k: string, v: unknown) => unknown) as T;
}

/** A golden float that may be the writer's spelling of a non-finite value. */
export function num(v: unknown): number {
  if (v === 'NaN') return NaN;
  if (v === 'Infinity') return Infinity;
  if (v === '-Infinity') return -Infinity;
  return v as number;
}

/** Exact numeric equality (bitwise for doubles; NaN equals NaN; -0 equals 0). */
export function sameNumber(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}
