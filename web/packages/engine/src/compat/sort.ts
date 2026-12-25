// Godot 4.4.1 sorting, ported statement for statement from
// core/templates/sort_array.h (SortArray: introsort + heap-sort fallback +
// final insertion sort, INTROSORT_THRESHOLD = 16).
//
// Why: Godot's sort is NOT stable and JS Array.prototype.sort IS, so any
// comparator with ties (equal scores, equal distances: port-inventory §6 N9,
// ~155 sort_custom sites) orders the tied elements differently. Use
// godotSortCustom for every ported `arr.sort_custom(cmp)` and godotSort for
// every `arr.sort()`. Oracle: test/compat-goldens.test.ts against
// 40k/tools/parity/export_compat_goldens.gd.
//
// Validate (ERR_BAD_COMPARE): the guards only change the result for a
// comparator that is not a strict weak ordering (e.g. `a <= b`). Array.sort_custom
// always validates (array.cpp: sort_custom<CallableComparator, true>); Array.sort
// validates in debug/editor builds only (SORT_ARRAY_VALIDATE_ENABLED), which is
// what produced every oracle so far, so both default to true here. Godot prints
// "bad comparison function; sorting will be broken" each time a guard fires; the
// count is returned for callers that want to log it.

import { GodotFloat } from '../rng/godot-hash.ts';

export type Less<T> = (a: T, b: T) => boolean;

const INTROSORT_THRESHOLD = 16;

class SortArray<T> {
  readonly less: Less<T>;
  readonly validate: boolean;
  badCompares = 0;
  heapFallbacks = 0;

  constructor(less: Less<T>, validate: boolean) {
    this.less = less;
    this.validate = validate;
  }

  medianOf3(a: T, b: T, c: T): T {
    const cmp = this.less;
    if (cmp(a, b)) {
      if (cmp(b, c)) return b;
      else if (cmp(a, c)) return c;
      else return a;
    } else if (cmp(a, c)) return a;
    else if (cmp(b, c)) return c;
    else return b;
  }

  bitlog(n: number): number {
    let k = 0;
    for (; n !== 1; n = Math.floor(n / 2)) ++k;
    return k;
  }

  pushHeap(first: number, holeIdx: number, topIndex: number, value: T, arr: T[]): void {
    let parent = Math.trunc((holeIdx - 1) / 2);
    while (holeIdx > topIndex && this.less(arr[first + parent], value)) {
      arr[first + holeIdx] = arr[first + parent];
      holeIdx = parent;
      parent = Math.trunc((holeIdx - 1) / 2);
    }
    arr[first + holeIdx] = value;
  }

  popHeapTo(first: number, last: number, result: number, value: T, arr: T[]): void {
    arr[result] = arr[first];
    this.adjustHeap(first, 0, last - first, value, arr);
  }

  popHeap(first: number, last: number, arr: T[]): void {
    this.popHeapTo(first, last - 1, last - 1, arr[last - 1], arr);
  }

  adjustHeap(first: number, holeIdx: number, len: number, value: T, arr: T[]): void {
    const topIndex = holeIdx;
    let secondChild = 2 * holeIdx + 2;
    while (secondChild < len) {
      if (this.less(arr[first + secondChild], arr[first + (secondChild - 1)])) secondChild--;
      arr[first + holeIdx] = arr[first + secondChild];
      holeIdx = secondChild;
      secondChild = 2 * (secondChild + 1);
    }
    if (secondChild === len) {
      arr[first + holeIdx] = arr[first + (secondChild - 1)];
      holeIdx = secondChild - 1;
    }
    this.pushHeap(first, holeIdx, topIndex, value, arr);
  }

  sortHeap(first: number, last: number, arr: T[]): void {
    while (last - first > 1) {
      this.popHeap(first, last--, arr);
    }
  }

  makeHeap(first: number, last: number, arr: T[]): void {
    if (last - first < 2) return;
    const len = last - first;
    let parent = Math.trunc((len - 2) / 2);
    while (true) {
      this.adjustHeap(first, parent, len, arr[first + parent], arr);
      if (parent === 0) return;
      parent--;
    }
  }

  partialSort(first: number, last: number, middle: number, arr: T[]): void {
    this.makeHeap(first, middle, arr);
    for (let i = middle; i < last; i++) {
      if (this.less(arr[i], arr[first])) this.popHeapTo(first, middle, i, arr[i], arr);
    }
    this.sortHeap(first, middle, arr);
  }

  partitioner(first: number, last: number, pivot: T, arr: T[]): number {
    const unmodifiedFirst = first;
    const unmodifiedLast = last;
    while (true) {
      while (this.less(arr[first], pivot)) {
        if (this.validate && first === unmodifiedLast - 1) {
          this.badCompares++;
          break;
        }
        first++;
      }
      last--;
      while (this.less(pivot, arr[last])) {
        if (this.validate && last === unmodifiedFirst) {
          this.badCompares++;
          break;
        }
        last--;
      }
      if (!(first < last)) return first;
      const tmp = arr[first];
      arr[first] = arr[last];
      arr[last] = tmp;
      first++;
    }
  }

  introsort(first: number, last: number, arr: T[], maxDepth: number): void {
    while (last - first > INTROSORT_THRESHOLD) {
      if (maxDepth === 0) {
        this.heapFallbacks++;
        this.partialSort(first, last, last, arr);
        return;
      }
      maxDepth--;
      const cut = this.partitioner(
        first,
        last,
        this.medianOf3(arr[first], arr[first + Math.trunc((last - first) / 2)], arr[last - 1]),
        arr,
      );
      this.introsort(cut, last, arr, maxDepth);
      last = cut;
    }
  }

  unguardedLinearInsert(last: number, value: T, arr: T[]): void {
    let next = last - 1;
    while (this.less(value, arr[next])) {
      if (this.validate && next === 0) {
        this.badCompares++;
        break;
      }
      arr[last] = arr[next];
      last = next;
      next--;
    }
    arr[last] = value;
  }

  linearInsert(first: number, last: number, arr: T[]): void {
    const val = arr[last];
    if (this.less(val, arr[first])) {
      for (let i = last; i > first; i--) arr[i] = arr[i - 1];
      arr[first] = val;
    } else {
      this.unguardedLinearInsert(last, val, arr);
    }
  }

  insertionSort(first: number, last: number, arr: T[]): void {
    if (first === last) return;
    for (let i = first + 1; i !== last; i++) this.linearInsert(first, i, arr);
  }

  unguardedInsertionSort(first: number, last: number, arr: T[]): void {
    for (let i = first; i !== last; i++) this.unguardedLinearInsert(i, arr[i], arr);
  }

  finalInsertionSort(first: number, last: number, arr: T[]): void {
    if (last - first > INTROSORT_THRESHOLD) {
      this.insertionSort(first, first + INTROSORT_THRESHOLD, arr);
      this.unguardedInsertionSort(first + INTROSORT_THRESHOLD, last, arr);
    } else {
      this.insertionSort(first, last, arr);
    }
  }

  sortRange(first: number, last: number, arr: T[]): void {
    if (first !== last) {
      this.introsort(first, last, arr, this.bitlog(last - first) * 2);
      this.finalInsertionSort(first, last, arr);
    }
  }
}

export interface SortOptions {
  /** ERR_BAD_COMPARE guards (default true: sort_custom always validates). */
  validate?: boolean;
}

/**
 * Array.sort_custom(func(a, b): return <less>): sorts `arr` IN PLACE in Godot's
 * exact order and returns it. `less` must return what the GDScript lambda
 * returns (its truthiness).
 */
export function godotSortCustom<T>(arr: T[], less: Less<T>, opts: SortOptions = {}): T[] {
  const s = new SortArray<T>(less, opts.validate ?? true);
  s.sortRange(0, arr.length, arr);
  return arr;
}

/**
 * As godotSortCustom, also reporting how many ERR_BAD_COMPARE guards fired and
 * how often introsort fell back to heap sort (depth limit reached).
 */
export function godotSortCustomReport<T>(arr: T[], less: Less<T>, opts: SortOptions = {}): { arr: T[]; badCompares: number; heapFallbacks: number } {
  const s = new SortArray<T>(less, opts.validate ?? true);
  s.sortRange(0, arr.length, arr);
  return { arr, badCompares: s.badCompares, heapFallbacks: s.heapFallbacks };
}

/**
 * Variant::evaluate(OP_LESS, a, b) for the scalar types the game sorts with
 * Array.sort(): int/float (numeric, NaN never less; a GodotFloat counts as a float), String (char32 code point
 * order, see strings.ts strLess), bool (false < true). Any other pairing is an
 * invalid operation, which _ArrayVariantSort treats as `false`.
 */
export function gdLess(a: unknown, b: unknown): boolean {
  const na = numOf(a);
  const nb = numOf(b);
  if (na !== undefined && nb !== undefined) return na < nb;
  if (typeof a === 'string' && typeof b === 'string') return codePointLess(a, b);
  if (typeof a === 'boolean' && typeof b === 'boolean') return !a && b;
  return false;
}

function numOf(v: unknown): number | undefined {
  if (typeof v === 'number') return v;
  if (v instanceof GodotFloat) return v.value;
  return undefined;
}

/** String::operator< (is_str_less over char32 code points). */
export function codePointLess(a: string, b: string): boolean {
  let i = 0;
  let j = 0;
  while (true) {
    if (i >= a.length) return j < b.length;
    if (j >= b.length) return false;
    const l = a.codePointAt(i)!;
    const r = b.codePointAt(j)!;
    if (l < r) return true;
    if (l > r) return false;
    i += l > 0xffff ? 2 : 1;
    j += r > 0xffff ? 2 : 1;
  }
}

/** Array.sort(): godotSortCustom with Variant OP_LESS (in place). */
export function godotSort<T>(arr: T[], opts: SortOptions = {}): T[] {
  return godotSortCustom(arr, gdLess as Less<T>, opts);
}
