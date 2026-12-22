// Army-list weapon stat parsing and variable characteristics
// (RulesEngine.gd:12916-13119). NOTE for merge: the inventory files these
// under rules/dice (roll_variable_characteristic: the "(d6-1)/2+1" D3, one
// roll_d6 per die) and weapons/parse (parse_weapon_stats), which session H
// also ports; this copy follows Godot statement for statement so either can be
// kept.

import { isValidInt, toInt } from '../compat/strings.ts';
import { intDiv } from '../compat/math.ts';
import { get } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import type { D6Roller } from './modifiers.ts';

export interface DiceRange {
  min: number;
  max: number;
  dice: string;
}

export interface ParsedWeaponStats {
  attacks: DiceRange;
  range: number;
  weapon_skill: unknown;
  ballistic_skill: unknown;
  strength: number;
  ap: number;
  damage: DiceRange;
  special_rules: unknown;
  type: unknown;
  name?: unknown;
}

/** RulesEngine.parse_weapon_stats (Godot key order). */
export function parseWeaponStats(weaponData: Dict): ParsedWeaponStats {
  let attacks: DiceRange;
  if (Object.hasOwn(weaponData, 'attacks')) {
    const a = get(weaponData, 'attacks', '1');
    attacks = typeof a === 'string' ? parseDiceNotation(a) : { min: a, max: a, dice: '' };
  } else attacks = { min: 1, max: 1, dice: '' };
  return {
    attacks,
    range: parseRange(get(weaponData, 'range', 'Melee')),
    weapon_skill: get(weaponData, 'weapon_skill', null),
    ballistic_skill: get(weaponData, 'ballistic_skill', null),
    strength: parseStatValue(get(weaponData, 'strength', '4')),
    ap: parseApValue(get(weaponData, 'ap', '0')),
    damage: parseDamage(get(weaponData, 'damage', '1')),
    special_rules: get(weaponData, 'special_rules', ''),
    type: get(weaponData, 'type', 'Ranged'),
  };
}

/**
 * RulesEngine._parse_dice_notation.
 * GODOT DEFECTS (copied; low priority: parse_weapon_stats / get_unit_parsed_weapons
 * have no game callers): "2D6+2" -> 2..12 (the +2 is dropped); "D3+1" -> 31 (falls
 * to String.to_int, which joins every digit). _parse_damage likewise gives
 * "2D6" -> 26 and "2D6+2" -> 262.
 */
export function parseDiceNotation(notation: string): DiceRange {
  if (notation === 'D3') return { min: 1, max: 3, dice: 'D3' };
  if (notation === 'D6') return { min: 1, max: 6, dice: 'D6' };
  if (notation.startsWith('D6+')) {
    const bonus = toInt(notation.split('+')[1]);
    return { min: 1 + bonus, max: 6 + bonus, dice: notation };
  }
  if (notation.startsWith('2D6')) return { min: 2, max: 12, dice: '2D6' };
  if (toInt(notation) > 0) {
    const v = toInt(notation);
    return { min: v, max: v, dice: '' };
  }
  return { min: 1, max: 1, dice: '' };
}

/** RulesEngine._parse_range: "Melee" -> 0; else the number, 24 if it does not parse. */
export function parseRange(rangeStr: string): number {
  if (rangeStr === 'Melee') return 0;
  const v = toInt(rangeStr);
  return v > 0 ? v : 24;
}

/** RulesEngine._parse_stat_value: the number, 4 if it does not parse. */
export function parseStatValue(statStr: string): number {
  const v = toInt(statStr);
  return v > 0 ? v : 4;
}

/** RulesEngine._parse_ap_value: "-2" -> -2, "2" -> -2, "0" -> 0. */
export function parseApValue(apStr: string): number {
  if (apStr.startsWith('-')) return toInt(apStr);
  if (apStr === '0') return 0;
  const v = toInt(apStr);
  return v > 0 ? -v : 0;
}

/** RulesEngine._parse_damage */
export function parseDamage(damageStr: string): DiceRange {
  if (damageStr === 'D3') return { min: 1, max: 3, dice: 'D3' };
  if (damageStr === 'D6') return { min: 1, max: 6, dice: 'D6' };
  if (damageStr.startsWith('D6+')) {
    const bonus = toInt(damageStr.split('+')[1]);
    return { min: 1 + bonus, max: 6 + bonus, dice: damageStr };
  }
  if (damageStr.startsWith('D3+')) {
    const bonus = toInt(damageStr.split('+')[1]);
    return { min: 1 + bonus, max: 3 + bonus, dice: damageStr };
  }
  const v = toInt(damageStr);
  if (v > 0) return { min: v, max: v, dice: '' };
  return { min: 1, max: 1, dice: '' };
}

export interface VariableRoll {
  value: number;
  rolled: boolean;
  notation: string;
  roll: number;
}

function stripEdges(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && s.charCodeAt(a) <= 32) a++;
  while (b > a && s.charCodeAt(b - 1) <= 32) b--;
  return s.slice(a, b);
}

/**
 * RulesEngine.roll_variable_characteristic: "D3" (one d6: (d6-1)/2+1), "D6",
 * "2D6", "ND6", "D6+N", "D3+N", or a plain number. Each die is one roll_d6 draw.
 * GODOT DEFECT (copied; fix after the Phase 4 freeze): an unknown notation falls
 * back to String.to_int, which joins every digit: "XD6" -> 6 and "D4" -> 4, not rolled.
 */
export function rollVariableCharacteristic(valueStr: string, rng: D6Roller): VariableRoll {
  if (valueStr === '') return { value: 1, rolled: false, notation: '', roll: 0 };
  if (isValidInt(valueStr)) return { value: toInt(valueStr), rolled: false, notation: '', roll: 0 };
  const upper = stripEdges(valueStr.toUpperCase());
  if (upper === 'D3') {
    const roll = rng.rollD6(1)[0];
    return { value: intDiv(roll - 1, 2) + 1, rolled: true, notation: 'D3', roll };
  }
  if (upper === 'D6') {
    const roll = rng.rollD6(1)[0];
    return { value: roll, rolled: true, notation: 'D6', roll };
  }
  if (upper === '2D6') {
    const rolls = rng.rollD6(2);
    const total = rolls[0] + rolls[1];
    return { value: total, rolled: true, notation: '2D6', roll: total };
  }
  if (upper.endsWith('D6') && !upper.startsWith('D')) {
    const nPart = upper.slice(0, upper.length - 2);
    if (isValidInt(nPart) && toInt(nPart) > 0) {
      const rolls = rng.rollD6(toInt(nPart));
      let total = 0;
      for (const r of rolls) total += r;
      return { value: total, rolled: true, notation: upper, roll: total };
    }
  }
  if (upper.includes('+')) {
    const parts = upper.split('+');
    const dicePart = stripEdges(parts[0]);
    const bonus = parts.length > 1 && isValidInt(stripEdges(parts[1])) ? toInt(stripEdges(parts[1])) : 0;
    if (dicePart === 'D6') {
      const roll = rng.rollD6(1)[0];
      return { value: roll + bonus, rolled: true, notation: upper, roll };
    }
    if (dicePart === 'D3') {
      const roll = rng.rollD6(1)[0];
      return { value: intDiv(roll - 1, 2) + 1 + bonus, rolled: true, notation: upper, roll };
    }
  }
  const fallback = toInt(valueStr);
  if (fallback > 0) return { value: fallback, rolled: false, notation: '', roll: 0 };
  return { value: 1, rolled: false, notation: valueStr, roll: 0 };
}

/** RulesEngine.get_unit_parsed_weapons (Godot reads GameState.get_unit(unit_id); the unit is passed here). */
export function getUnitParsedWeapons(unit: Dict): ParsedWeaponStats[] {
  if (Object.keys(unit).length === 0) return [];
  const out: ParsedWeaponStats[] = [];
  for (const weapon of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    const parsed = parseWeaponStats(weapon);
    parsed.name = get(weapon, 'name', 'Unknown Weapon');
    out.push(parsed);
  }
  return out;
}

const KNOWN_RULES = ['assault', 'heavy', 'rapid fire', 'pistol', 'torrent', 'blast', 'precision', 'sustained hits', 'devastating wounds', 'lethal hits', 'twin-linked', 'ignores cover', 'lance', 'anti-infantry', 'anti-vehicle', 'anti-monster', 'feel no pain'];

/** RulesEngine.validate_weapon_special_rules: always valid; unknown rules are only reported. */
export function validateWeaponSpecialRules(specialRules: string, log?: (line: string) => void): { valid: boolean; errors: string[] } {
  const result = { valid: true, errors: [] as string[] };
  if (specialRules === '') return result;
  for (const rule of specialRules.split(',')) {
    const name = stripEdges(rule).toLowerCase();
    if (!KNOWN_RULES.some((k) => name.includes(k))) log?.(`Warning: Unknown weapon special rule: ${name}`);
  }
  return result;
}
