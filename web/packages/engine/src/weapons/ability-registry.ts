// AbilityRegistry (40k/scripts/rules/AbilityRegistry.gd, 292 lines; ISS-003,
// ISS-047, ISS-072): the structured weapon-ability vocabulary, legacy-token
// parsing, display rendering, keyword scoping (24.01) and the BLAST / CLEAVE
// bonus dice (24.05 / 24.06). The registry table and validate() already live
// in the data layer (army load runs them); they are re-exported here.

import { str as gdStr, strFloat } from '../compat/format.ts';
import { toInt } from '../compat/strings.ts';
import { intDiv } from '../compat/math.ts';
import { stripEdges, toLower, toUpper } from '../data/godot-string.ts';
import { bool, get, int, isDict } from '../data/loadout/gd.ts';
import type { Dict } from '../data/loadout/gd.ts';
import { WS } from '../data/army/godot.ts';

import { ABILITY_REGISTRY } from '../data/army/ability-registry.ts';

export { ABILITY_REGISTRY };

/** A structured ability entry ({"id": ..., params}); {} for an empty token. */
export type AbilityEntry = Dict;

/** AbilityRegistry._PLAIN_TOKENS (insertion order matters: to_display_string takes the first token of an id). */
export const PLAIN_TOKENS: { readonly [token: string]: string } = Object.freeze({
  assault: 'assault',
  blast: 'blast',
  'close-quarters': 'close_quarters',
  'close quarters': 'close_quarters',
  'devastating wounds': 'devastating_wounds',
  'extra attacks': 'extra_attacks',
  hazardous: 'hazardous',
  heavy: 'heavy',
  'ignores cover': 'ignores_cover',
  'indirect fire': 'indirect_fire',
  lance: 'lance',
  'lethal hits': 'lethal_hits',
  'one shot': 'one_shot',
  pistol: 'pistol',
  precision: 'precision',
  psychic: 'psychic',
  torrent: 'torrent',
  'twin-linked': 'twin_linked',
  'twin linked': 'twin_linked',
});

// Godot RegEx is PCRE2: \s is [\t\n\v\f\r ] (no Unicode spaces), \d is ASCII.
const S = WS;
const RX_ANTI = new RegExp(`^anti-([a-z_]+)${S}+([0-9]+)\\+$`);
const RX_RAPID = new RegExp(`^rapid fire${S}+([0-9]+)$`);
const RX_SUSTAINED = new RegExp(`^sustained hits${S}+(d?)([0-9]+)$`);
const RX_MELTA = new RegExp(`^melta${S}+([0-9]+)$`);
const RX_CLEAVE = new RegExp(`^cleave${S}+([0-9]+)$`);

/** AbilityRegistry.parse_token: one legacy token -> a structured entry ({"id": "__unknown__", raw} if unknown, {} if empty). */
export function parseToken(token: string): AbilityEntry {
  const t = toLower(stripEdges(token));
  if (t === '') return {};
  if (Object.prototype.hasOwnProperty.call(PLAIN_TOKENS, t)) return { id: PLAIN_TOKENS[t] };
  let m = RX_ANTI.exec(t);
  if (m) return { id: 'anti', keyword: toUpper(m[1]), threshold: toInt(m[2]) };
  m = RX_RAPID.exec(t);
  if (m) return { id: 'rapid_fire', x: toInt(m[1]) };
  m = RX_SUSTAINED.exec(t);
  if (m) {
    const entry: AbilityEntry = { id: 'sustained_hits', x: toInt(m[2]) };
    if (m[1] === 'd') entry.dice = true;
    return entry;
  }
  m = RX_MELTA.exec(t);
  if (m) return { id: 'melta', x: toInt(m[1]) };
  m = RX_CLEAVE.exec(t);
  if (m) return { id: 'cleave', x: toInt(m[1]) };
  return { id: '__unknown__', raw: stripEdges(token) };
}

/** AbilityRegistry.parse_special_rules: comma-separated legacy string -> entries (empty tokens dropped). */
export function parseSpecialRules(text: string): AbilityEntry[] {
  const out: AbilityEntry[] = [];
  for (const part of text.split(',')) {
    const entry = parseToken(part);
    if (Object.keys(entry).length > 0) out.push(entry);
  }
  return out;
}

/** Dictionary.duplicate(true) of JSON-shaped data (key order kept). */
function deepDup<T>(v: T): T {
  if (Array.isArray(v)) return v.map(deepDup) as T;
  if (isDict(v)) {
    const o: Dict = {};
    for (const k of Object.keys(v)) o[k] = deepDup(v[k]);
    return o as T;
  }
  return v;
}

/** AbilityRegistry._merge_ability_entry (ISS-072): one entry per id, the higher x/threshold wins. */
function mergeAbilityEntry(out: AbilityEntry[], seen: Map<string, number>, entry: AbilityEntry): void {
  if (Object.keys(entry).length === 0 || get(entry, 'id', '__unknown__') === '__unknown__') return;
  const id = entry.id as string;
  const at = seen.get(id);
  if (at === undefined) {
    seen.set(id, out.length);
    out.push(entry);
    return;
  }
  const existing = out[at];
  const newVal = int(get(entry, 'x', get(entry, 'threshold', 0)));
  const oldVal = int(get(existing, 'x', get(existing, 'threshold', 0)));
  if (newVal > oldVal) out[at] = entry;
}

/**
 * AbilityRegistry.from_weapon: structured `abilities` win (deep copy);
 * otherwise parse `special_rules` and then the `keywords` tokens.
 */
export function fromWeapon(weapon: Dict): AbilityEntry[] {
  const abilities = get<unknown>(weapon, 'abilities', []);
  if (Array.isArray(abilities) && abilities.length > 0) return deepDup(abilities) as AbilityEntry[];
  const out: AbilityEntry[] = [];
  const seen = new Map<string, number>();
  for (const entry of parseSpecialRules(gdStr(get(weapon, 'special_rules', '')))) mergeAbilityEntry(out, seen, entry);
  for (const kw of get<unknown[]>(weapon, 'keywords', [])) mergeAbilityEntry(out, seen, parseToken(gdStr(kw)));
  return out;
}

/** AbilityRegistry.to_display_string: entries -> the canonical lowercase comma-separated string. */
export function toDisplayString(abilities: readonly unknown[]): string {
  const parts: string[] = [];
  for (const e of abilities) {
    if (!isDict(e)) continue;
    const id = gdStr(get(e, 'id', ''));
    switch (id) {
      case 'anti':
        parts.push(`anti-${toLower(gdStr(get(e, 'keyword', '')))} ${int(get(e, 'threshold', 0))}+`);
        break;
      case 'rapid_fire':
        parts.push(`rapid fire ${int(get(e, 'x', 1))}`);
        break;
      case 'sustained_hits':
        parts.push(bool(get(e, 'dice', false)) ? `sustained hits d${int(get(e, 'x', 1))}` : `sustained hits ${int(get(e, 'x', 1))}`);
        break;
      case 'melta':
        parts.push(`melta ${int(get(e, 'x', 1))}`);
        break;
      case 'cleave':
        parts.push(`cleave ${int(get(e, 'x', 1))}`);
        break;
      case '__unknown__':
        parts.push(gdStr(get(e, 'raw', '')));
        break;
      default: {
        let display = '';
        for (const token of Object.keys(PLAIN_TOKENS)) {
          if (PLAIN_TOKENS[token] === id) {
            display = token;
            break;
          }
        }
        parts.push(display !== '' ? display : id);
      }
    }
  }
  return parts.join(', ');
}

/** AbilityRegistry.has_ability */
export function hasAbility(abilities: readonly unknown[], id: string): boolean {
  for (const e of abilities) if (isDict(e) && gdStr(get(e, 'id', '')) === id) return true;
  return false;
}

/** AbilityRegistry.get_param: `key` of the first entry with this id. */
export function getParam(abilities: readonly unknown[], id: string, key: string, dflt: unknown = null): unknown {
  for (const e of abilities) if (isDict(e) && gdStr(get(e, 'id', '')) === id) return get(e, key, dflt);
  return dflt;
}

/**
 * AbilityRegistry.entry_applies_to_target (24.01): an entry with a non-empty
 * `scope` applies only if the target has one of those keywords.
 * `targetKeywords` must already be upper case (abilitiesVsTarget does that).
 */
export function entryAppliesToTarget(entry: Dict, targetKeywords: readonly unknown[]): boolean {
  const scope = get<unknown>(entry, 'scope', []);
  if (!Array.isArray(scope) || scope.length === 0) return true;
  for (const kw of scope) {
    const k = toUpper(gdStr(kw));
    if (targetKeywords.some((t) => t === k)) return true;
  }
  return false;
}

/** AbilityRegistry.abilities_vs_target: the entries that apply against a target with these keywords (case-insensitive). */
export function abilitiesVsTarget(abilities: readonly unknown[], targetKeywords: readonly unknown[]): AbilityEntry[] {
  const upper = targetKeywords.map((k) => toUpper(gdStr(k)));
  const out: AbilityEntry[] = [];
  for (const e of abilities) if (isDict(e) && entryAppliesToTarget(e, upper)) out.push(e);
  return out;
}

/** AbilityRegistry.blast_bonus_dice (24.05): max(x, 1) per five target models, rounded down. */
export function blastBonusDice(x: number, targetModelCount: number): number {
  return Math.max(x, 1) * intDiv(targetModelCount, 5);
}

/** AbilityRegistry.cleave_bonus_dice (24.06): as BLAST, only when one unit took all the weapon's attacks. */
export function cleaveBonusDice(x: number, targetModelCount: number, singleTarget: boolean): number {
  if (!singleTarget) return 0;
  return Math.max(x, 1) * intDiv(targetModelCount, 5);
}


// ---------------------------------------------------------------- validate (ISS-003)

/**
 * str() of a value as Godot holds it after JSON.parse: every number is a float
 * ("3.0", "[1.0]", { "x": 1.0 }). AbilityRegistry.validate runs on parsed army
 * JSON (ArmyListManager), so its messages print numbers that way.
 */
function strJson(v: unknown, nested = false): string {
  if (v === null || v === undefined) return '<null>';
  if (typeof v === 'number') return strFloat(v);
  if (typeof v === 'string') return nested ? `"${v}"` : v;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return '[' + v.map((x) => strJson(x, true)).join(', ') + ']';
  if (isDict(v)) {
    const ks = Object.keys(v);
    return ks.length ? '{ ' + ks.map((k) => `"${k}": ${strJson(v[k], true)}`).join(', ') + ' }' : '{  }';
  }
  return String(v);
}

/** Godot type_string() of a JSON-parsed value (numbers are floats). */
function jsonType(v: unknown): string {
  if (v === null || v === undefined) return 'Nil';
  if (typeof v === 'string') return 'String';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return 'float';
  if (Array.isArray(v)) return 'Array';
  return 'Dictionary';
}

/**
 * AbilityRegistry.validate(abilities) on JSON-parsed entries: error strings
 * ([] = valid). Unknown ids and badly-typed params are errors; whole floats
 * are accepted for int params; `scope` must be an Array (24.01).
 * (The data layer's copy, src/data/army/ability-registry.ts, prints numbers as
 * ints in its messages; this one matches Godot's text.)
 */
export function validate(abilities: readonly unknown[]): string[] {
  const errors: string[] = [];
  for (const entry of abilities) {
    if (!isDict(entry)) {
      errors.push(`ability entry is not a Dictionary: ${strJson(entry)}`);
      continue;
    }
    const id = strJson(get(entry, 'id', ''));
    if (id === '' || !Object.prototype.hasOwnProperty.call(ABILITY_REGISTRY, id)) {
      errors.push(`unknown ability id '${id}' (entry: ${strJson(entry)})`);
      continue;
    }
    const params = ABILITY_REGISTRY[id];
    for (const key of Object.keys(entry)) {
      if (key === 'id') continue;
      if (key === 'scope') {
        if (!Array.isArray(entry[key])) errors.push(`ability '${id}' scope must be an Array of keywords`);
        continue;
      }
      const v = entry[key];
      if (!Object.prototype.hasOwnProperty.call(params, key)) {
        errors.push(`ability '${id}' has unexpected param '${key}'`);
        continue;
      }
      const t = jsonType(v);
      const want = params[key];
      if (!(t === want || (want === 'int' && t === 'float' && v === Math.floor(v as number)))) {
        errors.push(`ability '${id}' param '${key}' has wrong type (${t})`);
      }
    }
  }
  return errors;
}
