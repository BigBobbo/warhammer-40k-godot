// Weapon stat-string parsing without dice (checklist 2.1, weapons/parse).
// Source: RulesEngine.gd:12916-13000 (parse_weapon_stats, _parse_dice_notation,
// _parse_range, _parse_stat_value, _parse_ap_value, _parse_damage) and
// :13082-13114 (validate_weapon_special_rules). Rolling lives in src/rules/dice.ts.
//
// Godot's String.to_int() skips every non-digit up to the first '.', so the
// fallbacks below turn unknown notations into odd numbers ("2D6+2" -> 262,
// "2D3" -> 23): copied as-is (D-DICE-1 in src/rules/dice.ts). get_weapon_profile
// uses _parse_damage for the integer `attacks`/`damage` of a variable stat.

import { toInt } from '../compat/strings.ts';
import { get, has } from '../data/loadout/gd.ts';
import type { Dict } from '../data/loadout/gd.ts';

/** {min, max, dice} (Godot key order). */
export interface DiceRange {
  min: number;
  max: number;
  dice: string;
}

const dr = (min: number, max: number, dice: string): DiceRange => ({ min, max, dice });

/** RulesEngine._parse_dice_notation (attacks). */
export function parseDiceNotation(notation: string): DiceRange {
  if (notation === 'D3') return dr(1, 3, 'D3');
  if (notation === 'D6') return dr(1, 6, 'D6');
  if (notation.startsWith('D6+')) {
    const bonus = toInt(notation.split('+')[1]);
    return dr(1 + bonus, 6 + bonus, notation);
  }
  if (notation.startsWith('2D6')) return dr(2, 12, '2D6');
  if (toInt(notation) > 0) {
    const v = toInt(notation);
    return dr(v, v, '');
  }
  return dr(1, 1, '');
}

/** RulesEngine._parse_range: "Melee" -> 0; a non-positive parse -> 24. */
export function parseRange(rangeStr: string): number {
  if (rangeStr === 'Melee') return 0;
  const v = toInt(rangeStr);
  return v > 0 ? v : 24;
}

/** RulesEngine._parse_stat_value: a non-positive parse -> 4. */
export function parseStatValue(statStr: string): number {
  const v = toInt(statStr);
  return v > 0 ? v : 4;
}

/** RulesEngine._parse_ap_value: AP as a negative number ("2" -> -2, "-2" -> -2). */
export function parseApValue(apStr: string): number {
  if (apStr.startsWith('-')) return toInt(apStr);
  if (apStr === '0') return 0;
  const v = toInt(apStr);
  return v > 0 ? -v : 0;
}

/** RulesEngine._parse_damage: D3, D6, D6+N, D3+N or an integer (else 1). */
export function parseDamage(damageStr: string): DiceRange {
  if (damageStr === 'D3') return dr(1, 3, 'D3');
  if (damageStr === 'D6') return dr(1, 6, 'D6');
  if (damageStr.startsWith('D6+')) {
    const bonus = toInt(damageStr.split('+')[1]);
    return dr(1 + bonus, 6 + bonus, damageStr);
  }
  if (damageStr.startsWith('D3+')) {
    const bonus = toInt(damageStr.split('+')[1]);
    return dr(1 + bonus, 3 + bonus, damageStr);
  }
  const v = toInt(damageStr);
  if (v > 0) return dr(v, v, '');
  return dr(1, 1, '');
}

export interface ParsedWeaponStats {
  attacks: DiceRange | { min: unknown; max: unknown; dice: string };
  range: number;
  weapon_skill: unknown;
  ballistic_skill: unknown;
  strength: number;
  ap: number;
  damage: DiceRange;
  special_rules: unknown;
  type: unknown;
}

/** RulesEngine.parse_weapon_stats(weapon_data) (string-valued stats, as in army files). */
export function parseWeaponStats(weaponData: Dict): ParsedWeaponStats {
  let attacks: ParsedWeaponStats['attacks'];
  if (has(weaponData, 'attacks')) {
    const a = get<unknown>(weaponData, 'attacks', '1');
    attacks = typeof a === 'string' ? parseDiceNotation(a) : { min: a, max: a, dice: '' };
  } else {
    attacks = dr(1, 1, '');
  }
  return {
    attacks,
    range: parseRange(get(weaponData, 'range', 'Melee') as string),
    weapon_skill: get(weaponData, 'weapon_skill', null),
    ballistic_skill: get(weaponData, 'ballistic_skill', null),
    strength: parseStatValue(get(weaponData, 'strength', '4') as string),
    ap: parseApValue(get(weaponData, 'ap', '0') as string),
    damage: parseDamage(get(weaponData, 'damage', '1') as string),
    special_rules: get(weaponData, 'special_rules', ''),
    type: get(weaponData, 'type', 'Ranged'),
  };
}

/**
 * RulesEngine.validate_weapon_special_rules: Godot only prints a warning for an
 * unknown rule and always reports valid.
 */
export function validateWeaponSpecialRules(_specialRules: string): { valid: boolean; errors: string[] } {
  return { valid: true, errors: [] };
}
