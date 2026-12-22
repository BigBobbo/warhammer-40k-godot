// JSON.stringify(a) === JSON.stringify(b), without building the strings (perf, not in Godot).
//
// For diffing state values the way codex/common.ts diffValues does (Godot's in-place writes
// emulated as set-diffs). Plain data only — null, booleans, numbers, strings, arrays, plain
// objects — mirrored exactly: non-finite numbers print as null and -0 as 0, undefined /
// function / symbol values are left out of objects and print as null in arrays, object keys
// are compared in order. Anything else (toJSON, Map / Date / class instances, bigint) falls
// back to comparing the real JSON.stringify output. Fuzzed against JSON.stringify:
// test/json-text-equal.test.ts.

class NotPlain extends Error {}
const DROP = Symbol('drop'); // a value JSON.stringify leaves out of an object
function norm(v: unknown): unknown {
  if (v === undefined || typeof v === 'function' || typeof v === 'symbol') return DROP;
  if (typeof v === 'number') return Number.isFinite(v) ? (Object.is(v, -0) ? 0 : v) : null;
  if (typeof v === 'bigint') throw new NotPlain();
  if (v !== null && typeof v === 'object') {
    if (typeof (v as { toJSON?: unknown }).toJSON === 'function') throw new NotPlain();
    const proto = Object.getPrototypeOf(v);
    if (!Array.isArray(v) && proto !== Object.prototype && proto !== null) throw new NotPlain();
  }
  return v;
}
function eqNorm(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  const aa = Array.isArray(a), ba = Array.isArray(b);
  if (aa !== ba) return false;
  if (aa) {
    const x = a as unknown[], y = b as unknown[];
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) {
      let p = norm(x[i]), q = norm(y[i]);
      if (p === DROP) p = null;
      if (q === DROP) q = null;
      if (!eqNorm(p, q)) return false;
    }
    return true;
  }
  const x = a as { [k: string]: unknown }, y = b as { [k: string]: unknown };
  const kx = Object.keys(x), ky = Object.keys(y);
  let i = 0, j = 0;
  for (;;) {
    let p: unknown = DROP, q: unknown = DROP;
    while (i < kx.length && (p = norm(x[kx[i]])) === DROP) i++;
    while (j < ky.length && (q = norm(y[ky[j]])) === DROP) j++;
    const ea = i >= kx.length, eb = j >= ky.length;
    if (ea || eb) return ea && eb;
    if (kx[i] !== ky[j] || !eqNorm(p, q)) return false;
    i++; j++;
  }
}
export function jsonTextEqual(a: unknown, b: unknown): boolean {
  try {
    const p = norm(a), q = norm(b);
    if (p === DROP || q === DROP) return p === q; // JSON.stringify -> undefined
    return eqNorm(p, q);
  } catch (e) {
    if (e instanceof NotPlain) return JSON.stringify(a) === JSON.stringify(b);
    throw e;
  }
}
