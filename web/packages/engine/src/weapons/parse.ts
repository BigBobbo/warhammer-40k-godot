// Weapon stat-string parsing without dice (checklist 2.1, weapons/parse).
// Source: RulesEngine.gd:12916-13000 (parse_weapon_stats, _parse_dice_notation,
// _parse_range, _parse_stat_value, _parse_ap_value, _parse_damage) and
// :13060-13114 (get_unit_parsed_weapons, validate_weapon_special_rules).
// Rolling (roll_variable_characteristic) lives in src/rules/dice.ts. This is the
// only copy of these Godot functions (sessions H and I both ported them; the
// rules-kernels and effects-modifiers oracle suites both run against this file).
//
// Godot's String.to_int() skips every non-digit up to the first '.', so the
// fallbacks below turn unknown notations into odd numbers ("2D6+2" -> 262,
// "2D3" -> 23): copied as-is (D-DICE-1 in src/rules/dice.ts). get_weapon_profile
// uses _parse_damage for the integer `attacks`/`damage` of a variable stat.

import { toInt } from '../compat/strings.ts';
import { stripEdges, toLower } from '../data/godot-string.ts';
import { get, has } from '../data/loadout/gd.ts';
import type { Dict } from '../data/loadout/gd.ts';

/** {min, max, dice} (Godot key order). */
export interface DiceRange {
  min: number;
  max: number;
  dice: string;
}

const dr = (min: number, max: number, dice: string): DiceRange => ({ min, max, dice });

/**
 * RulesEngine._parse_dice_notation (attacks).
 * GODOT DEFECT (D-PARSE-1; copied, low priority: parse_weapon_stats /
 * get_unit_parsed_weapons have no game callers): "2D6+2" -> 2..12 (the +2 is
 * dropped); "D3+1" -> 31 (to_int joins every digit). _parse_damage likewise
 * gives "2D6" -> 26 and "2D6+2" -> 262.
 */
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
  /** Set by get_unit_parsed_weapons only. */
  name?: unknown;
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

/** RulesEngine.get_unit_parsed_weapons (Godot reads GameState.get_unit(unit_id); the unit is passed here). */
export function getUnitParsedWeapons(unit: Dict): ParsedWeaponStats[] {
  if (Object.keys(unit).length === 0) return [];
  const out: ParsedWeaponStats[] = [];
  for (const weapon of get<Dict[]>(get<Dict>(unit, 'meta', {}), 'weapons', [])) {
    const parsed = parseWeaponStats(weapon);
    parsed.name = get(weapon, 'name', 'Unknown Weapon');
    out.push(parsed);
  }
  return out;
}

const KNOWN_RULES = ['assault', 'heavy', 'rapid fire', 'pistol', 'torrent', 'blast', 'precision', 'sustained hits', 'devastating wounds', 'lethal hits', 'twin-linked', 'ignores cover', 'lance', 'anti-infantry', 'anti-vehicle', 'anti-monster', 'feel no pain'];

/**
 * RulesEngine.validate_weapon_special_rules: Godot only prints a warning for an
 * unknown rule (`log`) and always reports valid.
 */
export function validateWeaponSpecialRules(specialRules: string, log?: (line: string) => void): { valid: boolean; errors: string[] } {
  const result = { valid: true, errors: [] as string[] };
  if (specialRules === '') return result;
  for (const rule of specialRules.split(',')) {
    const name = toLower(stripEdges(rule));
    if (!KNOWN_RULES.some((k) => name.includes(k))) log?.(`Warning: Unknown weapon special rule: ${name}`);
  }
  return result;
}
