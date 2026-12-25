// UnitAbilities (40k/scripts/rules/UnitAbilities.gd, ISS-019): one query for a
// unit's datasheet abilities and the abilities effects grant dynamically.

import { str as gdStr } from '../compat/format.ts';
import { toLower, toUpper } from '../data/godot-string.ts';
import { bool, get, isDict } from '../data/loadout/gd.ts';
import type { Dict } from '../data/loadout/gd.ts';

/** UnitAbilities._EFFECT_FLAGS: ability name -> the EffectPrimitives flag that grants it. */
export const EFFECT_FLAGS: { readonly [ability: string]: string } = Object.freeze({ stealth: 'effect_stealth' });

const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

/** UnitAbilities.has_datasheet_ability: `meta.abilities` (String or {name}) by name, case-insensitive. */
export function hasDatasheetAbility(unit: Dict, abilityName: string): boolean {
  const wanted = toLower(abilityName);
  for (const ability of get<unknown[]>(dictOr(get(unit, 'meta', {})), 'abilities', [])) {
    let n = '';
    if (typeof ability === 'string') n = ability;
    else if (isDict(ability)) n = gdStr(get(ability, 'name', ''));
    if (toLower(n) === wanted) return true;
  }
  return false;
}

/** UnitAbilities.unit_has: datasheet ability, or granted by its effect flag. */
export function unitHas(unit: Dict, abilityName: string): boolean {
  const wanted = toLower(abilityName);
  if (hasDatasheetAbility(unit, wanted)) return true;
  const flag = Object.prototype.hasOwnProperty.call(EFFECT_FLAGS, wanted) ? EFFECT_FLAGS[wanted] : '';
  return flag !== '' && bool(get(dictOr(get(unit, 'flags', {})), flag, false));
}

/** UnitAbilities.is_super_heavy_walker (24.35): the keyword or the datasheet ability. */
export function isSuperHeavyWalker(unit: Dict): boolean {
  for (const kw of get<unknown[]>(dictOr(get(unit, 'meta', {})), 'keywords', [])) if (toUpper(gdStr(kw)) === 'SUPER-HEAVY WALKER') return true;
  return hasDatasheetAbility(unit, 'super-heavy walker');
}
