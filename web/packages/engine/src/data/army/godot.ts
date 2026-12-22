// Small GDScript semantics the army loader needs (beyond ../godot-string.ts).
import { stripEdges, toLower, toUpper } from '../godot-string.ts';

export type Obj = { [k: string]: any };

export const isDict = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
export const isArr = (v: unknown): v is any[] => Array.isArray(v);
export const isStr = (v: unknown): v is string => typeof v === 'string';

/** Dictionary.get(key, default): the default only when the key is absent. */
export function get(d: unknown, key: string, dflt: any = null): any {
  return isDict(d) && Object.prototype.hasOwnProperty.call(d, key) ? d[key] : dflt;
}

export const has = (d: unknown, key: string): boolean => isDict(d) && Object.prototype.hasOwnProperty.call(d, key);

/** GDScript int(v) for a number (truncation), bool or numeric String (String.to_int). */
export function gdInt(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') return stringToInt(v);
  return 0;
}

/** String.to_int(): the digits of the string (a leading '-' counts), others skipped. */
export function stringToInt(s: string): number {
  let n = 0;
  let neg = false;
  let seen = false;
  for (const c of s) {
    if (c >= '0' && c <= '9') {
      n = n * 10 + (c.charCodeAt(0) - 48);
      seen = true;
    } else if (c === '-' && !seen) {
      neg = true;
    } else if (c === '.') {
      break;
    }
  }
  return neg ? -n : n;
}

/** String.is_valid_int(): optional sign then only ASCII digits. */
export const isValidInt = (s: string): boolean => /^[+-]?[0-9]+$/.test(s);

/** GDScript str() of a JSON-ish value as the loader uses it (strings, ints, bools, null). */
export function gdStr(v: unknown): string {
  if (v === null || v === undefined) return '<null>';
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return '[' + v.map(gdRepr).join(', ') + ']';
  if (isDict(v)) {
    const ks = Object.keys(v);
    return ks.length ? '{ ' + ks.map((k) => `"${k}": ${gdRepr(v[k])}`).join(', ') + ' }' : '{  }';
  }
  return String(v);
}

/** An element inside str() of an Array / Dictionary (strings quoted). */
function gdRepr(v: unknown): string {
  return typeof v === 'string' ? `"${v}"` : gdStr(v);
}

/** Deep copy (Dictionary/Array.duplicate(true)); key order kept. */
export function deepCopy<T>(v: T): T {
  if (Array.isArray(v)) return v.map(deepCopy) as T;
  if (isDict(v)) {
    const o: Obj = {};
    for (const k of Object.keys(v)) o[k] = deepCopy(v[k]);
    return o as T;
  }
  return v;
}

/**
 * The `fold` used by SWAbilities11e.gd:185, SMAbilitiesA.gd:252, SMAbilitiesB.gd:226:
 * strip, drop a "(...)" suffix (when "(" is not first), lower case, apostrophes
 * removed, every non [a-z0-9] a space, spaces collapsed, stripped.
 */
function foldSmUncached(name: string): string {
  let s = stripEdges(name);
  const p = s.indexOf('(');
  if (p > 0) s = s.slice(0, p);
  s = toLower(s).replaceAll('\u2019', '').replaceAll('\u2018', '').replaceAll("'", '');
  let out = '';
  for (const c of s) {
    const code = c.codePointAt(0)!;
    out += (code >= 97 && code <= 122) || (code >= 48 && code <= 57) ? c : ' ';
  }
  while (out.includes('  ')) out = out.replaceAll('  ', ' ');
  return stripEdges(out);
}

const FOLDSM_MEMO = new Map<string, string>();
/** foldSm, memoized (a pure string function on the few names a game has; perf: the ability tests fold on every query). */
export function foldSm(name: string): string {
  const key = name;
  let v = FOLDSM_MEMO.get(key);
  if (v === undefined) {
    v = foldSmUncached(name);
    if (FOLDSM_MEMO.size >= 8192) FOLDSM_MEMO.clear();
    FOLDSM_MEMO.set(key, v);
  }
  return v;
}

/** OrkAbilities11e.gd:210 fold: like foldSm, also drops "`", "…" -> space, no stripEdges at the end. */
export function foldOrk(name: string): string {
  let s = stripEdges(name);
  const p = s.indexOf('(');
  if (p > 0) s = s.slice(0, p);
  s = toLower(s).replaceAll('\u2019', '').replaceAll('\u2018', '').replaceAll("'", '').replaceAll('`', '').replaceAll('\u2026', ' ');
  let out = '';
  let pending = false;
  for (const c of s) {
    const alnum = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
    if (alnum) {
      if (pending && out !== '') out += ' ';
      out += c;
      pending = false;
    } else {
      pending = true;
    }
  }
  return out;
}

/** The enh_key / det_key / norm shared by the codex modules: curly quotes folded, stripped, lower case. */
export function detKey(name: string): string {
  // Pure string -> string; memoized (perf: the codex detachment queries fold the same few names on every call).
  let k = DET_KEYS.get(name);
  if (k === undefined) {
    k = toLower(stripEdges(name.replaceAll('\u2019', "'").replaceAll('\u2018', "'")));
    if (DET_KEYS.size >= 4096) DET_KEYS.clear();
    DET_KEYS.set(name, k);
  }
  return k;
}
const DET_KEYS = new Map<string, string>();

/** enh_key (CustodesEnhancements.gd:202 and twins): detKey minus "(one per army)" / "(upgrade)". */
export function enhKey(name: string): string {
  let k = detKey(name);
  for (const suffix of [' (one per army)', ' (upgrade)']) {
    if (k.endsWith(suffix)) k = stripEdges(k.slice(0, k.length - suffix.length));
  }
  return k;
}

/** SWCommon.has_keyword / OrkCodexCommon.has_keyword (case-insensitive). */
export function hasKeyword(u: Obj, keyword: string): boolean {
  const want = toUpper(keyword);
  for (const kw of get(get(u, 'meta', {}), 'keywords', [])) if (toUpper(gdStr(kw)) === want) return true;
  return false;
}

/** Ability name of a String or {name} entry. */
export const abilityName = (ab: unknown): string => (isStr(ab) ? ab : isDict(ab) ? gdStr(get(ab, 'name', '')) : '');

/** Enhancement names of a unit (meta.enhancements: Strings or {name}), non-empty. */
export function enhancementNames(u: Obj): string[] {
  const out: string[] = [];
  for (const e of get(get(u, 'meta', {}), 'enhancements', [])) {
    const n = isStr(e) ? e : isDict(e) ? gdStr(get(e, 'name', '')) : '';
    if (n !== '') out.push(n);
  }
  return out;
}

/** PCRE2 \s without UCP: ASCII whitespace only. */
export const WS = '[ \\t\\n\\x0B\\f\\r]';
