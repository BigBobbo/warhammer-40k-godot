// cloneStructured: structuredClone for engine values, without its serialisation.
//
// structuredClone goes through V8's serializer and deserializer even for a
// small dict; the engine calls it thousands of times per game on window
// entries, phase members and working copies (SIM perf tree 5 attribution).
// cloneStructured copies the common case (plain dicts, dense arrays,
// primitives, no shared references) in JavaScript, and hands anything else to
// structuredClone itself, so the result is always structuredClone's:
//
// - a plain dict (prototype Object.prototype or null) becomes a dict with
//   Object.prototype and its own enumerable string keys, in Object.keys order
//   (as structuredClone; '__proto__' stays an own key);
// - an array with Array.prototype, no holes and no non-index keys is copied
//   item by item;
// - primitives (bigint included) are returned as they are;
// - anything else falls back to structuredClone(value) for the WHOLE value:
//   a class instance (Godot vectors, packed arrays, Map, Date, ...), a sparse
//   array or one with extra keys, a function or symbol (structuredClone throws
//   DataCloneError), and an object reached twice (a shared or cyclic
//   reference: structuredClone keeps the sharing, a tree copy would not).
//
// Not detectable from JavaScript: a Proxy (structuredClone throws on one).
// Engine state holds none.

import { cloneValue } from './diff.ts';

type Dict = { [key: string]: unknown };

const BAIL: unique symbol = Symbol('cloneStructured.bail');

/** The objects visited so far: a short array (most values are small), a Set past 24. */
class Seen {
  private readonly a: object[] = [];
  private s: Set<object> | null = null;
  /** false when `o` was visited already (a shared or cyclic reference). */
  add(o: object): boolean {
    if (this.s !== null) {
      if (this.s.has(o)) return false;
      this.s.add(o);
      return true;
    }
    const a = this.a;
    for (let i = 0; i < a.length; i++) if (a[i] === o) return false;
    a.push(o);
    if (a.length > 24) this.s = new Set(a);
    return true;
  }
}

function copy(v: unknown, seen: Seen): unknown {
  if (v === null) return v;
  const t = typeof v;
  if (t !== 'object') return t === 'function' || t === 'symbol' ? BAIL : v;
  const o = v as object;
  if (!seen.add(o)) return BAIL;
  if (Array.isArray(o)) {
    if (Object.getPrototypeOf(o) !== Array.prototype) return BAIL;
    const n = o.length;
    const out: unknown[] = new Array(n);
    for (let i = 0; i < n; i++) {
      if (!Object.hasOwn(o, i)) return BAIL;
      const c = copy(o[i], seen);
      if (c === BAIL) return BAIL;
      out[i] = c;
    }
    if (Object.keys(o).length !== n) return BAIL;
    return out;
  }
  const proto = Object.getPrototypeOf(o);
  if (proto !== Object.prototype && proto !== null) return BAIL;
  const src = o as Dict;
  const out: Dict = {};
  const keys = Object.keys(src);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const c = copy(src[k], seen);
    if (c === BAIL) return BAIL;
    if (k === '__proto__') Object.defineProperty(out, k, { value: c, writable: true, enumerable: true, configurable: true });
    else out[k] = c;
  }
  return out;
}

/** structuredClone(value), computed without serialisation for plain data (see the header). */
export function cloneStructured<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol' ? structuredClone(value) : value;
  }
  const out = copy(value, new Seen());
  return out === BAIL ? structuredClone(value) : (out as T);
}

// ------------------------------------------------------------------ cloneForState

/**
 * cloneValue(structuredClone(value)) in one pass: what a structuredClone'd value
 * becomes once an applier stores it (core/diff.ts setValue copies with
 * cloneValue). Plain dicts (to Object.prototype dicts, Object.keys order,
 * '__proto__' kept as an own key) and arrays are copied as trees: an object
 * reached twice is copied twice, as cloneValue does. Any other sub-value (a class
 * instance, a sparse array or one with extra keys) is cloneValue(structuredClone(sub)):
 * per sub-value, since cloneValue drops the sharing structuredClone kept. A
 * function or symbol throws DataCloneError as structuredClone does.
 * Pair it with owned() (core/diff.ts) to store the result without a second copy.
 */
export function cloneForState<T>(value: T): T {
  return tree(value) as T;
}

function tree(v: unknown): unknown {
  if (v === null) return v;
  const t = typeof v;
  if (t !== 'object') return t === 'function' || t === 'symbol' ? structuredClone(v) : v;
  const o = v as object;
  if (Array.isArray(o)) {
    if (Object.getPrototypeOf(o) === Array.prototype) {
      const n = o.length;
      let dense = true;
      for (let i = 0; i < n; i++) if (!Object.hasOwn(o, i)) { dense = false; break; }
      if (dense && Object.keys(o).length === n) {
        const out: unknown[] = new Array(n);
        for (let i = 0; i < n; i++) out[i] = tree(o[i]);
        return out;
      }
    }
    return cloneValue(structuredClone(o));
  }
  const proto = Object.getPrototypeOf(o);
  if (proto !== Object.prototype && proto !== null) return cloneValue(structuredClone(o));
  const src = o as Dict;
  const out: Dict = {};
  const keys = Object.keys(src);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const c = tree(src[k]);
    if (k === '__proto__') Object.defineProperty(out, k, { value: c, writable: true, enumerable: true, configurable: true });
    else out[k] = c;
  }
  return out;
}
