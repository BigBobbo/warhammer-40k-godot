// GDScript Dictionary iteration order vs JS objects (port-inventory §6 N10,
// ai.md §4.6). Measured on Godot 4.4.1 (the "dict_order" group of
// test/fixtures/godot-compat-goldens.json):
//
//   1. Every key type iterates in INSERTION order: {2:_, 1:_, "10":_, "9":_}
//      .keys() == [2, 1, "10", "9"]. A plain JS object hoists array-index-like
//      string keys ("0".."4294967294") to the front in numeric order.
//   2. Overwriting a key keeps its position; erase + re-insert moves it to the
//      end; merge() appends only new keys. A JS Map does exactly the same.
//   3. int 1, float 1.0 and String "1" are three DIFFERENT keys (size 3). A
//      Map<number> cannot tell 1 from 1.0: never mix int and float keys.
//   4. JSON.parse keeps the text's key order (all keys are Strings); JS
//      JSON.parse reorders "2", "1", "10" to "1", "2", "10".
//
// Rules for the port:
//   * int-keyed dictionaries (player 1/2, model indices, rounds) -> Map<number, V>.
//   * String-keyed dictionaries whose keys can look like array indices
//     (str(index), "1"/"2" player keys, kills_per_round "3" beside "_3_counted")
//     -> Map<string, V>, or a plain object only when order is never observed.
//   * Plain objects are safe when no key is array-index-like (unit ids "U_...",
//     snake_case names). isArrayIndexKey / objectOrderMatches check that.
//   * Canonical state keeps Godot's JSON shape (plan §10.4). Where a ported rule
//     iterates a state dictionary whose keys can be array-index-like and the
//     order matters, iterate a Map built in Godot's order instead.

const MAX_INDEX = 4294967294; // 2^32 - 2: the largest array index

/** True when a JS object would move this string key ahead of insertion order. */
export function isArrayIndexKey(key: string): boolean {
  if (key.length === 0 || key.length > 10) return false;
  if (key !== '0' && !/^[1-9][0-9]*$/.test(key)) return false;
  return Number(key) <= MAX_INDEX;
}

/** True when a plain object built by inserting `keys` in this order iterates in this order too. */
export function objectOrderMatches(keys: readonly string[]): boolean {
  let seenNonIndex = false;
  let lastIndex = -1;
  for (const k of keys) {
    if (isArrayIndexKey(k)) {
      if (seenNonIndex) return false;
      const n = Number(k);
      if (n < lastIndex) return false;
      lastIndex = n;
    } else {
      seenNonIndex = true;
    }
  }
  return true;
}

/** Map from entries in Godot insertion order (later duplicates overwrite in place, as Godot). */
export function gdDict<K, V>(entries: Iterable<readonly [K, V]>): Map<K, V> {
  const m = new Map<K, V>();
  for (const [k, v] of entries) m.set(k, v);
  return m;
}

/** Dictionary.merge(other, overwrite): new keys are appended in `other`'s order. */
export function gdMerge<K, V>(target: Map<K, V>, other: Map<K, V>, overwrite = false): Map<K, V> {
  for (const [k, v] of other) {
    if (!target.has(k) || overwrite) target.set(k, v);
  }
  return target;
}

/** Dictionary.erase(k) then d[k] = v: the key moves to the end (Map.delete + set does the same). */
export function gdReinsert<K, V>(d: Map<K, V>, key: K, value: V): Map<K, V> {
  d.delete(key);
  d.set(key, value);
  return d;
}
