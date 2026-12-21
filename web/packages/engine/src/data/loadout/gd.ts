// GDScript 4.4 built-ins the loadout port needs, with Godot's exact semantics.
// (Kept local to the loadout domain; nothing here is loadout-specific.)

export type Dict = { [key: string]: unknown };

export const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Dictionary.has / .get(key, default) on a parsed-JSON object (own keys only). */
export const has = (d: unknown, k: unknown): boolean =>
  isDict(d) && typeof k === 'string' && Object.prototype.hasOwnProperty.call(d, k);

export function get<T = unknown>(d: unknown, k: string, def: T): T {
  return has(d, k) ? ((d as Dict)[k] as T) : def;
}

/** str(v) for the value kinds the data layer meets (strings, null, bool, ints). */
export function str(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '<null>';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return String(v);
  return JSON.stringify(v);
}

/** int(v): Godot float -> int truncates; bool -> 0/1; null -> 0; numeric String -> to_int. */
export function int(v: unknown): number {
  if (typeof v === 'number') return Math.trunc(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') return toInt(v);
  return 0;
}

/** bool(v) as Variant conversion. */
export function bool(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.length > 0;
  return true;
}

export { stripEdges, toLower, toUpper } from '../godot-string.ts';

/** String.is_valid_int(): optional sign (not alone), then ASCII digits only. */
export function isValidInt(s: string): boolean {
  if (s.length === 0) return false;
  let from = 0;
  if (s.length !== 1 && (s[0] === '+' || s[0] === '-')) from = 1;
  for (let i = from; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

/** String.to_int() for the strings is_valid_int accepts (and a lenient fallback). */
export function toInt(s: string): number {
  let i = 0;
  let sign = 1;
  let v = 0;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '-' && v === 0) sign = -sign;
    else if (c >= '0' && c <= '9') v = v * 10 + (c.charCodeAt(0) - 48);
    else if (c === '.') break;
  }
  return sign * v;
}

/** Array.has / `x in array` for strings and numbers (Variant ==). */
export const inArr = (arr: readonly unknown[], v: unknown): boolean => arr.some((x) => x === v);

/** Array.erase(value): removes the first occurrence. */
export function erase(arr: unknown[], v: unknown): void {
  const i = arr.indexOf(v);
  if (i >= 0) arr.splice(i, 1);
}

/** String `<` (Variant OP_LESS): lexicographic by code point. */
export function stringLess(a: string, b: string): boolean {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done) return !y.done;
    if (y.done) return false;
    const cx = x.value.codePointAt(0)!;
    const cy = y.value.codePointAt(0)!;
    if (cx !== cy) return cx < cy;
  }
}

/**
 * Array.sort_custom / Array.sort: Godot's SortArray (core/templates/sort_array.h,
 * introsort + final insertion sort). NOT stable in general; for arrays of at
 * most 16 elements it is a plain insertion sort. Sorts in place.
 */
export function godotSort<T>(a: T[], less: (x: T, y: T) => boolean): T[] {
  const THRESH = 16;
  const median3 = (x: T, y: T, z: T): T => {
    if (less(x, y)) {
      if (less(y, z)) return y;
      else if (less(x, z)) return z;
      else return x;
    } else if (less(x, z)) return x;
    else if (less(y, z)) return z;
    else return y;
  };
  const bitlog = (n: number): number => {
    let k = 0;
    for (; n !== 1; n = Math.floor(n / 2)) k++;
    return k;
  };
  const pushHeap = (first: number, hole: number, top: number, value: T): void => {
    let parent = Math.trunc((hole - 1) / 2);
    while (hole > top && less(a[first + parent], value)) {
      a[first + hole] = a[first + parent];
      hole = parent;
      parent = Math.trunc((hole - 1) / 2);
    }
    a[first + hole] = value;
  };
  const adjustHeap = (first: number, hole: number, len: number, value: T): void => {
    const top = hole;
    let second = 2 * hole + 2;
    while (second < len) {
      if (less(a[first + second], a[first + (second - 1)])) second--;
      a[first + hole] = a[first + second];
      hole = second;
      second = 2 * (second + 1);
    }
    if (second === len) {
      a[first + hole] = a[first + (second - 1)];
      hole = second - 1;
    }
    pushHeap(first, hole, top, value);
  };
  const popHeapTo = (first: number, last: number, result: number, value: T): void => {
    a[result] = a[first];
    adjustHeap(first, 0, last - first, value);
  };
  const popHeap = (first: number, last: number): void => popHeapTo(first, last - 1, last - 1, a[last - 1]);
  const sortHeap = (first: number, last: number): void => {
    while (last - first > 1) popHeap(first, last--);
  };
  const makeHeap = (first: number, last: number): void => {
    if (last - first < 2) return;
    const len = last - first;
    let parent = Math.trunc((len - 2) / 2);
    for (;;) {
      adjustHeap(first, parent, len, a[first + parent]);
      if (parent === 0) return;
      parent--;
    }
  };
  const partialSort = (first: number, last: number, middle: number): void => {
    makeHeap(first, middle);
    for (let i = middle; i < last; i++) if (less(a[i], a[first])) popHeapTo(first, middle, i, a[i]);
    sortHeap(first, middle);
  };
  const partitioner = (first: number, last: number, pivot: T): number => {
    for (;;) {
      while (less(a[first], pivot)) first++;
      last--;
      while (less(pivot, a[last])) last--;
      if (!(first < last)) return first;
      const t = a[first];
      a[first] = a[last];
      a[last] = t;
      first++;
    }
  };
  const introsort = (first: number, last: number, depth: number): void => {
    while (last - first > THRESH) {
      if (depth === 0) {
        partialSort(first, last, last);
        return;
      }
      depth--;
      const cut = partitioner(first, last, median3(a[first], a[first + Math.trunc((last - first) / 2)], a[last - 1]));
      introsort(cut, last, depth);
      last = cut;
    }
  };
  const unguardedLinearInsert = (last: number, value: T): void => {
    let next = last - 1;
    while (next >= 0 && less(value, a[next])) {
      a[last] = a[next];
      last = next;
      next--;
    }
    a[last] = value;
  };
  const linearInsert = (first: number, last: number): void => {
    const val = a[last];
    if (less(val, a[first])) {
      for (let i = last; i > first; i--) a[i] = a[i - 1];
      a[first] = val;
    } else unguardedLinearInsert(last, val);
  };
  const insertionSort = (first: number, last: number): void => {
    if (first === last) return;
    for (let i = first + 1; i !== last; i++) linearInsert(first, i);
  };
  const n = a.length;
  if (n !== 0) {
    introsort(0, n, bitlog(n) * 2);
    if (n > THRESH) {
      insertionSort(0, THRESH);
      for (let i = THRESH; i !== n; i++) unguardedLinearInsert(i, a[i]);
    } else insertionSort(0, n);
  }
  return a;
}
