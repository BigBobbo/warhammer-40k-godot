// AbilityRegistry.validate (40k/scripts/rules/AbilityRegistry.gd:172): the
// structured weapon-ability check ArmyListManager runs at army load (ISS-003).
// Only the registry and validate() are ported here; parsing/rendering belong
// to the rules port.
import { gdStr, isArr, isDict } from './godot.ts';

type ParamType = 'String' | 'int' | 'bool';

/** AbilityRegistry.REGISTRY (AbilityRegistry.gd:30): id -> {param: type}. */
export const ABILITY_REGISTRY: { readonly [id: string]: { readonly [param: string]: ParamType } } = Object.freeze({
  anti: { keyword: 'String', threshold: 'int' },
  assault: {},
  blast: {},
  cleave: { x: 'int' },
  close_quarters: {},
  devastating_wounds: {},
  extra_attacks: {},
  hazardous: {},
  heavy: {},
  ignores_cover: {},
  indirect_fire: {},
  lance: {},
  lethal_hits: {},
  melta: { x: 'int' },
  one_shot: {},
  pistol: {},
  precision: {},
  psychic: {},
  rapid_fire: { x: 'int' },
  sustained_hits: { x: 'int', dice: 'bool' },
  torrent: {},
  twin_linked: {},
});

/**
 * Variant type of a JSON value as Godot holds it after JSON.parse: every number
 * is a float. (A loader-made int cannot reach this check: it runs on the parsed
 * file before any processing.)
 */
function gdType(v: unknown): string {
  if (v === null) return 'Nil';
  if (typeof v === 'string') return 'String';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return 'float';
  if (isArr(v)) return 'Array';
  return 'Dictionary';
}

/** Error strings for a weapon's structured `abilities` list ([] = valid). */
export function validateAbilities(abilities: unknown[]): string[] {
  const errors: string[] = [];
  for (const entry of abilities) {
    if (!isDict(entry)) {
      errors.push(`ability entry is not a Dictionary: ${gdStr(entry)}`);
      continue;
    }
    const id = gdStr(entry.id ?? '');
    if (id === '' || !Object.prototype.hasOwnProperty.call(ABILITY_REGISTRY, id)) {
      errors.push(`unknown ability id '${id}' (entry: ${gdStr(entry)})`);
      continue;
    }
    const params = ABILITY_REGISTRY[id];
    for (const key of Object.keys(entry)) {
      if (key === 'id') continue;
      if (key === 'scope') {
        if (!isArr(entry[key])) errors.push(`ability '${id}' scope must be an Array of keywords`);
        continue;
      }
      const v = entry[key];
      if (!Object.prototype.hasOwnProperty.call(params, key)) {
        errors.push(`ability '${id}' has unexpected param '${key}'`);
      } else {
        const t = gdType(v);
        const want = params[key];
        // JSON parses ints as floats; whole floats are accepted for int params.
        const ok = t === want || (want === 'int' && t === 'float' && v === Math.floor(v as number));
        if (!ok) errors.push(`ability '${id}' param '${key}' has wrong type (${t})`);
      }
    }
  }
  return errors;
}
