// Port of 40k/scripts/AIAbilityAnalyzer.gd (675 lines, pure): what a unit's
// abilities and attached leaders mean for AI scoring — leader bonuses, Fall
// Back / Advance and X, FNP, Stealth, Lone Operative, Deadly Demise and the
// offensive / defensive multipliers.
//
// The only outside input is UnitAbilityManager.ABILITY_EFFECTS, injected as
// `effects` (engine data: AbilityTables.d.ABILITY_EFFECTS). Units are the
// snapshot dicts (plain JSON). Oracles: test/abilities-goldens.test.ts
// (40k/tools/parity/export_ai_abilities_goldens.gd over every unit of every
// army) and test/abilities-gut.test.ts (tests/unit/test_ai_ability_awareness.gd).
//
// Perf: get_unit_ability_profile calls get_leader_bonuses five times in Godot;
// here it is computed once and shared (the result is deterministic and only
// read, so the output is identical).

import { isValidInt, toInt } from '@w40k/engine/compat';
import { gdContains as has, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';

/** UnitAbilityManager.ABILITY_EFFECTS: ability name -> definition. */
export type AbilityEffectsTable = { readonly [name: string]: Dict };

export interface LeaderAbility { name: string; source: string; attack_type: string; effects: unknown }

export interface LeaderBonuses {
  has_leader: boolean;
  leader_names: string[];
  hit_bonus_melee: number;
  hit_bonus_ranged: number;
  wound_bonus_melee: number;
  wound_bonus_ranged: number;
  reroll_hits_melee: string;
  reroll_hits_ranged: string;
  reroll_wounds_melee: string;
  reroll_wounds_ranged: string;
  has_fnp: number;
  has_cover: boolean;
  fall_back_and_charge: boolean;
  fall_back_and_shoot: boolean;
  advance_and_charge: boolean;
  advance_and_shoot: boolean;
  abilities: LeaderAbility[];
}

export interface UnitAbilityProfile {
  abilities: string[];
  leader_bonuses: LeaderBonuses;
  can_fall_back_and_charge: boolean;
  can_fall_back_and_shoot: boolean;
  can_advance_and_charge: boolean;
  can_advance_and_shoot: boolean;
  has_fnp: number;
  has_stealth: boolean;
  has_lone_operative: boolean;
  lone_operative_protected: boolean;
  has_deadly_demise: boolean;
  deadly_demise_value: number;
  is_doomed: boolean;
  offensive_mult_ranged: number;
  offensive_mult_melee: number;
  defensive_mult: number;
}

type Unit = Dict;
/** snapshot.units: unit id -> unit (object or Map). */
export type Units = { readonly [id: string]: Unit } | ReadonlyMap<string, Unit>;

const meta = (unit: unknown) => get(unit, 'meta', {});
const abilitiesOf = (unit: unknown): unknown[] => get(meta(unit), 'abilities', []) ?? [];
const lower = (s: unknown) => String(s).toLowerCase();
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

// ------------------------------------------------------------- parsing

/** _extract_ability_name: String as is, Dictionary .name, else "". */
export function extractAbilityName(ability: unknown): string {
  if (typeof ability === 'string') return ability;
  if (isDict(ability)) return get(ability, 'name', '') as string;
  return '';
}

/** get_ability_names: every name except "" and "Core". */
export function getAbilityNames(unit: Unit): string[] {
  const names: string[] = [];
  for (const a of abilitiesOf(unit)) {
    const n = extractAbilityName(a);
    if (n !== '' && n !== 'Core') names.push(n);
  }
  return names;
}

/** get_ability_descriptions: name -> description for Dictionary abilities. */
export function getAbilityDescriptions(unit: Unit): Dict {
  const out: Dict = {};
  for (const a of abilitiesOf(unit)) {
    if (!isDict(a)) continue;
    const n = get(a, 'name', '');
    const d = get(a, 'description', '');
    if (n !== '' && n !== 'Core') out[n] = d;
  }
  return out;
}

/** unit_has_ability (case-sensitive name). */
export function unitHasAbility(unit: Unit, abilityName: string): boolean {
  return abilitiesOf(unit).some((a) => extractAbilityName(a) === abilityName);
}

/** unit_has_ability_containing: name or description contains text (case-insensitive). */
export function unitHasAbilityContaining(unit: Unit, text: string): boolean {
  const t = text.toLowerCase();
  for (const a of abilitiesOf(unit)) {
    if (has(extractAbilityName(a).toLowerCase(), t)) return true;
    if (isDict(a) && has(lower(get(a, 'description', '')), t)) return true;
  }
  return false;
}

// ------------------------------------------------------------- leader bonuses

function emptyLeaderBonuses(): LeaderBonuses {
  return {
    has_leader: false, leader_names: [], hit_bonus_melee: 0, hit_bonus_ranged: 0,
    wound_bonus_melee: 0, wound_bonus_ranged: 0, reroll_hits_melee: 'none', reroll_hits_ranged: 'none',
    reroll_wounds_melee: 'none', reroll_wounds_ranged: 'none', has_fnp: 0, has_cover: false,
    fall_back_and_charge: false, fall_back_and_shoot: false, advance_and_charge: false, advance_and_shoot: false,
    abilities: [],
  };
}

const REROLL_PRIORITY: { [k: string]: number } = { none: 0, ones: 1, failed: 2, all: 3 };
/** _best_reroll: the broader scope wins (ties keep the current). */
function bestReroll(current: string, scope: string): string {
  return (REROLL_PRIORITY[scope] ?? 0) > (REROLL_PRIORITY[current] ?? 0) ? scope : current;
}

function applyBonusFromEffect(etype: unknown, effect: Dict, attackType: unknown, b: LeaderBonuses): void {
  const melee = attackType === 'melee' || attackType === 'all';
  const ranged = attackType === 'ranged' || attackType === 'all';
  switch (etype) {
    case 'plus_one_hit':
      if (melee) b.hit_bonus_melee += 1;
      if (ranged) b.hit_bonus_ranged += 1;
      break;
    case 'plus_one_wound':
      if (melee) b.wound_bonus_melee += 1;
      if (ranged) b.wound_bonus_ranged += 1;
      break;
    case 'reroll_hits': {
      const scope = get(effect, 'scope', 'ones');
      if (melee) b.reroll_hits_melee = bestReroll(b.reroll_hits_melee, scope);
      if (ranged) b.reroll_hits_ranged = bestReroll(b.reroll_hits_ranged, scope);
      break;
    }
    case 'reroll_wounds': {
      const scope = get(effect, 'scope', 'ones');
      if (melee) b.reroll_wounds_melee = bestReroll(b.reroll_wounds_melee, scope);
      if (ranged) b.reroll_wounds_ranged = bestReroll(b.reroll_wounds_ranged, scope);
      break;
    }
    case 'grant_fnp': {
      const value = gdInt(get(effect, 'value', 0));
      if (value > 0 && (b.has_fnp === 0 || value < b.has_fnp)) b.has_fnp = value;
      break;
    }
    case 'grant_cover': b.has_cover = true; break;
    case 'fall_back_and_charge': b.fall_back_and_charge = true; break;
    case 'fall_back_and_shoot': b.fall_back_and_shoot = true; break;
    case 'advance_and_charge': b.advance_and_charge = true; break;
    case 'advance_and_shoot': b.advance_and_shoot = true; break;
    default: break;
  }
}

/** _detect_from_description: fallback for abilities missing from the effects table. */
function detectFromDescription(ability: Dict, b: LeaderBonuses): void {
  const desc = lower(get(ability, 'description', ''));
  if (desc === '') return;
  if (has(desc, 'fall back') && has(desc, 'charge')) b.fall_back_and_charge = true;
  if (has(desc, 'fall back') && has(desc, 'shoot')) b.fall_back_and_shoot = true;
  if (has(desc, 'advance') && has(desc, 'charge')) b.advance_and_charge = true;
  if (has(desc, 'advance') && has(desc, 'shoot')) b.advance_and_shoot = true;
}

/** _has_alive_models */
export function hasAliveModels(unit: Unit): boolean {
  for (const m of get(unit, 'models', []) as unknown[]) if (truthy(get(m, 'alive', true))) return true;
  return false;
}

/** get_leader_bonuses(unit_id, unit, all_units): combined bonuses of the alive attached characters. */
export function getLeaderBonuses(effects: AbilityEffectsTable, _unitId: string, unit: Unit, allUnits: Units): LeaderBonuses {
  const b = emptyLeaderBonuses();
  const attached = get(get(unit, 'attachment_data', {}), 'attached_characters', []) as unknown[];
  if (isEmpty(attached)) return b;
  for (const charId of attached) {
    const charUnit = get(allUnits, charId as string, {}) as Unit;
    if (isEmpty(charUnit)) continue;
    if (!hasAliveModels(charUnit)) continue;
    const charName = get(meta(charUnit), 'name', charId);
    b.has_leader = true;
    b.leader_names.push(charName);
    for (const ability of abilitiesOf(charUnit)) {
      const abilityName = extractAbilityName(ability);
      if (abilityName === '' || abilityName === 'Core') continue;
      const def = Object.hasOwn(effects, abilityName) ? effects[abilityName] : {};
      if (isEmpty(def)) {
        if (isDict(ability)) detectFromDescription(ability, b);
        continue;
      }
      if (get(def, 'condition', '') !== 'while_leading') continue;
      if (!truthy(get(def, 'implemented', false))) continue;
      const attackType = get(def, 'attack_type', 'all');
      const effs = get(def, 'effects', []) as Dict[];
      for (const e of effs) applyBonusFromEffect(get(e, 'type', ''), e, attackType, b);
      b.abilities.push({ name: abilityName, source: charName, attack_type: attackType, effects: effs });
    }
  }
  return b;
}

// ------------------------------------------------------------- Fall Back / Advance and X

function unitHasMoveAndXAbility(effects: AbilityEffectsTable, unit: Unit, move: 'fall back' | 'advance', action: string): boolean {
  const act = action.toLowerCase();
  const effectType = `${move === 'fall back' ? 'fall_back' : 'advance'}_and_${act}`;
  for (const ability of abilitiesOf(unit)) {
    const name = extractAbilityName(ability).toLowerCase();
    if (has(name, move) && has(name, act)) return true;
    if (isDict(ability)) {
      const desc = lower(get(ability, 'description', ''));
      if (has(desc, move) && has(desc, act)) {
        const abilityName = get(ability, 'name', '');
        const def = Object.hasOwn(effects, abilityName) ? effects[abilityName] : {};
        if (!isEmpty(def)) {
          for (const e of get(def, 'effects', []) as Dict[]) if (get(e, 'type', '') === effectType) return true;
        }
        return true; // description-based fallback (Godot returns true either way)
      }
    }
  }
  return false;
}

type Flag = 'effect_fall_back_and_charge' | 'effect_fall_back_and_shoot' | 'effect_advance_and_charge' | 'effect_advance_and_shoot';
function canMoveAndX(effects: AbilityEffectsTable, unitId: string, unit: Unit, allUnits: Units,
  move: 'fall back' | 'advance', action: 'charge' | 'shoot', bonuses?: LeaderBonuses): boolean {
  if (unitHasMoveAndXAbility(effects, unit, move, action)) return true;
  const flag = `effect_${move === 'fall back' ? 'fall_back' : 'advance'}_and_${action}` as Flag;
  if (truthy(get(get(unit, 'flags', {}), flag, false))) return true;
  const b = bonuses ?? getLeaderBonuses(effects, unitId, unit, allUnits);
  return b[flag.slice('effect_'.length) as 'fall_back_and_charge'];
}

export const canFallBackAndCharge = (fx: AbilityEffectsTable, id: string, u: Unit, all: Units) => canMoveAndX(fx, id, u, all, 'fall back', 'charge');
export const canFallBackAndShoot = (fx: AbilityEffectsTable, id: string, u: Unit, all: Units) => canMoveAndX(fx, id, u, all, 'fall back', 'shoot');
export const canAdvanceAndCharge = (fx: AbilityEffectsTable, id: string, u: Unit, all: Units) => canMoveAndX(fx, id, u, all, 'advance', 'charge');
export const canAdvanceAndShoot = (fx: AbilityEffectsTable, id: string, u: Unit, all: Units) => canMoveAndX(fx, id, u, all, 'advance', 'shoot');

// ------------------------------------------------------------- defensive

/** get_unit_fnp: best (lowest non-zero) of meta.stats.fnp and flags.effect_fnp. */
export function getUnitFnp(unit: Unit): number {
  const base = gdInt(get(get(meta(unit), 'stats', {}), 'fnp', 0));
  const eff = gdInt(get(get(unit, 'flags', {}), 'effect_fnp', 0));
  if (base > 0 && eff > 0) return Math.min(base, eff);
  if (base > 0) return base;
  if (eff > 0) return eff;
  return 0;
}

/** get_fnp_damage_multiplier: (fnp - 1) / 6, 1.0 when none or out of range. */
export function getFnpDamageMultiplier(fnp: number): number {
  if (fnp <= 0 || fnp > 6) return 1.0;
  return (fnp - 1) / 6.0;
}

export function hasStealth(unit: Unit): boolean {
  if (truthy(get(get(unit, 'flags', {}), 'effect_stealth', false))) return true;
  return abilitiesOf(unit).some((a) => extractAbilityName(a).toLowerCase() === 'stealth');
}

export function hasLoneOperative(unit: Unit): boolean {
  return abilitiesOf(unit).some((a) => extractAbilityName(a).toLowerCase() === 'lone operative');
}

/** is_lone_operative_protected: has it, attached_to is null, and no characters attached. */
export function isLoneOperativeProtected(unit: Unit): boolean {
  if (!hasLoneOperative(unit)) return false;
  const attachedTo = get(unit, 'attached_to', null);
  if (attachedTo !== null && attachedTo !== undefined) return false;
  return isEmpty(get(get(unit, 'attachment_data', {}), 'attached_characters', []));
}

// ------------------------------------------------------------- multipliers

function offensive(b: LeaderBonuses, kind: 'ranged' | 'melee'): number {
  let m = 1.0;
  const hit = kind === 'ranged' ? b.hit_bonus_ranged : b.hit_bonus_melee;
  const rh = kind === 'ranged' ? b.reroll_hits_ranged : b.reroll_hits_melee;
  const wound = kind === 'ranged' ? b.wound_bonus_ranged : b.wound_bonus_melee;
  const rw = kind === 'ranged' ? b.reroll_wounds_ranged : b.reroll_wounds_melee;
  if (hit > 0) m *= 1.0 + 0.25 * hit;
  if (rh === 'ones') m *= 1.10;
  else if (rh === 'failed') m *= 1.30;
  else if (rh === 'all') m *= 1.35;
  if (wound > 0) m *= 1.0 + 0.20 * wound;
  if (rw === 'ones') m *= 1.08;
  else if (rw === 'failed') m *= 1.25;
  else if (rw === 'all') m *= 1.30;
  return m;
}

export function getOffensiveMultiplierRanged(fx: AbilityEffectsTable, unitId: string, unit: Unit, all: Units): number {
  return offensive(getLeaderBonuses(fx, unitId, unit, all), 'ranged');
}

export function getOffensiveMultiplierMelee(fx: AbilityEffectsTable, unitId: string, unit: Unit, all: Units): number {
  return offensive(getLeaderBonuses(fx, unitId, unit, all), 'melee');
}

function defensive(unit: Unit, b: LeaderBonuses): number {
  let m = 1.0;
  let fnp = getUnitFnp(unit);
  const leaderFnp = b.has_fnp;
  if (leaderFnp > 0 && (fnp === 0 || leaderFnp < fnp)) fnp = leaderFnp;
  if (fnp > 0) {
    const saveChance = (7 - fnp) / 6.0;
    m *= 1.0 / (1.0 - saveChance);
  }
  if (hasStealth(unit)) m *= 1.15;
  if (b.has_cover) m *= 1.15;
  return m;
}

export function getDefensiveMultiplier(fx: AbilityEffectsTable, unitId: string, unit: Unit, all: Units): number {
  return defensive(unit, getLeaderBonuses(fx, unitId, unit, all));
}

// ------------------------------------------------------------- Deadly Demise (T7-11)

export function hasDeadlyDemise(unit: Unit): boolean {
  for (const a of abilitiesOf(unit)) {
    if (has(extractAbilityName(a).toLowerCase(), 'deadly demise')) return true;
    if (isDict(a) && has(lower(get(a, 'description', '')), 'deadly demise')) return true;
  }
  return false;
}

/** get_deadly_demise_value: D6 -> 6, D3+3 -> 6, D3 -> 3, "Deadly Demise N" -> N, else 3; 0 when none. */
export function getDeadlyDemiseValue(unit: Unit): number {
  for (const a of abilitiesOf(unit)) {
    const name = extractAbilityName(a);
    const desc = isDict(a) ? (get(a, 'description', '') as string) : '';
    if (!has(`${name} ${desc}`.toLowerCase(), 'deadly demise')) continue;
    const nl = name.toLowerCase();
    if (has(nl, 'deadly demise')) {
      if (has(nl, 'd6')) return 6;
      if (has(nl, 'd3+3')) return 6;
      if (has(nl, 'd3')) return 3;
      const parts = name.split(' ');
      if (parts.length >= 3 && isValidInt(parts[2])) return toInt(parts[2]);
      return 3;
    }
    const dl = lower(desc);
    if (has(dl, 'd6')) return 6;
    if (has(dl, 'd3')) return 3;
    return 3;
  }
  return 0;
}

/** is_unit_doomed: remaining / total wounds <= 25%. */
export function isUnitDoomed(unit: Unit): boolean {
  let total = 0, remaining = 0;
  for (const m of get(unit, 'models', []) as unknown[]) {
    const w = gdInt(get(m, 'wounds', 1));
    total += w;
    if (truthy(get(m, 'alive', true))) remaining += gdInt(get(m, 'current_wounds', w));
  }
  if (total <= 0) return false;
  return remaining / total <= 0.25;
}

// ------------------------------------------------------------- profile

/** get_unit_ability_profile: everything above for one unit (keys in Godot's order). */
export function getUnitAbilityProfile(fx: AbilityEffectsTable, unitId: string, unit: Unit, all: Units): UnitAbilityProfile {
  const b = getLeaderBonuses(fx, unitId, unit, all);
  const profile: UnitAbilityProfile = {
    abilities: getAbilityNames(unit),
    leader_bonuses: b,
    can_fall_back_and_charge: canMoveAndX(fx, unitId, unit, all, 'fall back', 'charge', b),
    can_fall_back_and_shoot: canMoveAndX(fx, unitId, unit, all, 'fall back', 'shoot', b),
    can_advance_and_charge: canMoveAndX(fx, unitId, unit, all, 'advance', 'charge', b),
    can_advance_and_shoot: canMoveAndX(fx, unitId, unit, all, 'advance', 'shoot', b),
    has_fnp: getUnitFnp(unit),
    has_stealth: hasStealth(unit),
    has_lone_operative: hasLoneOperative(unit),
    lone_operative_protected: isLoneOperativeProtected(unit),
    has_deadly_demise: hasDeadlyDemise(unit),
    deadly_demise_value: getDeadlyDemiseValue(unit),
    is_doomed: isUnitDoomed(unit),
    offensive_mult_ranged: offensive(b, 'ranged'),
    offensive_mult_melee: offensive(b, 'melee'),
    defensive_mult: defensive(unit, b),
  };
  if (b.has_fnp > 0 && (profile.has_fnp === 0 || b.has_fnp < profile.has_fnp)) profile.has_fnp = b.has_fnp;
  return profile;
}
