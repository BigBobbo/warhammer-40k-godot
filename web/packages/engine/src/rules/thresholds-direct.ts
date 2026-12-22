// Stat-lookup thresholds (checklist 2.1, rules/thresholds; the lookups only —
// hit/wound roll evaluation and modifiers are rules/attack + rules/modifiers).
// Sources: RulesEngine.gd:6272-6304 (_get_attached_unit_toughness,
// _unit_highest_toughness), :6487-6533 (_calculate_save_needed), :6535-6547
// (_snap_critical_hit_threshold_11e), :6578-6593 (_stamp_shooting_type),
// :10951-11042 (has_stealth_ability, is_damaged_profile_active,
// get_critical_wound_threshold).
//
// Edition 11 only (plan §10.1): the 10e branches are not ported.
//
// Not here: the Ork auras get_ded_glowy_ammo_toughness_penalty /
// unit_has_waaagh_banner_lethal_hits (codex, Phase 3), _indirect_* (LoS:
// checklist 2.2), get_critical_hit_threshold (distance: 2.2).

import { str as gdStr } from '../compat/format.ts';
import { toInt } from '../compat/strings.ts';
import { stripEdges, toUpper } from '../data/godot-string.ts';
import { bool, get, has, int, isDict } from '../data/loadout/gd.ts';
import type { Dict } from '../data/loadout/gd.ts';
import type { HookEnv } from '../codex/hooks.ts';
import { attachedUnitKeywords } from './attached.ts';
import { unitHas } from './unit-abilities.ts';
import { getAntiKeywordData, unitHasKeyword } from '../weapons/keywords.ts';
import type { WeaponTables } from '../weapons/catalog.ts';

const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

/** RulesEngine._unit_highest_toughness (11e 19.02): highest T of the alive models (model meta.stats, then model.toughness), else the unit's T (4). */
export function unitHighestToughness(unit: Dict): number {
  const unitT = int(get(dictOr(get(dictOr(get(unit, 'meta', {})), 'stats', {})), 'toughness', 4));
  let best = -1;
  for (const m of get<Dict[]>(unit, 'models', [])) {
    if (!bool(get(m, 'alive', true))) continue;
    let mt = get<unknown>(dictOr(get(dictOr(get(m, 'meta', {})), 'stats', {})), 'toughness', null);
    if (mt === null) mt = get<unknown>(m, 'toughness', null);
    if (mt !== null) best = Math.max(best, int(mt));
  }
  return best > 0 ? best : unitT;
}

/**
 * RulesEngine._get_attached_unit_toughness (P2-90, 11e 19.02): a CHARACTER
 * attached to a bodyguard uses the bodyguard's highest T; any other unit its own.
 */
export function attachedUnitToughness(targetUnit: Dict, board: Dict): number {
  const own = unitHighestToughness(targetUnit);
  const at = get<unknown>(targetUnit, 'attached_to', null);
  if (at !== null && at !== '') {
    const bodyguard = dictOr(get(dictOr(get(board, 'units', {})), at as string, {}));
    if (Object.keys(bodyguard).length > 0) return unitHighestToughness(bodyguard);
  }
  return own;
}

export interface SaveNeeded {
  armour: number;
  inv: number;
  use_invuln: boolean;
  cap_applied: boolean;
}

/**
 * RulesEngine._calculate_save_needed (11e): armour = base + |AP| (AP sign
 * either way), never better than 2+; cover never improves a save in 11e (13.08,
 * so `hasCover` is ignored); the invulnerable save is used when better.
 */
export function calculateSaveNeeded(baseSave: number, ap: number, _hasCover: boolean, invuln: number): SaveNeeded {
  const apMagnitude = Math.abs(ap);
  let armour = baseSave + apMagnitude;
  const improvement = baseSave - armour; // <= 0: the 10e cover cap cannot trigger
  if (improvement > 1) armour = baseSave - 1;
  armour = Math.max(2, armour);
  return { armour, inv: invuln > 0 ? invuln : 99, use_invuln: invuln > 0 && invuln < armour, cap_applied: improvement > 1 };
}

/** RulesEngine._snap_critical_hit_threshold_11e (15.09): snap shooting crits only on an unmodified 6. */
export function snapCriticalHitThreshold11e(criticalHitThreshold: number): number {
  return criticalHitThreshold < 6 ? 6 : criticalHitThreshold;
}

/** RulesEngine._stamp_shooting_type (10.02): copy payload.shooting_type onto assignments that lack one (shallow copies). */
export function stampShootingType(assignments: unknown[], action: Dict): unknown[] {
  const st = gdStr(get(dictOr(get(action, 'payload', {})), 'shooting_type', ''));
  if (st === '') return assignments;
  return assignments.map((a) => (isDict(a) && !has(a, 'shooting_type') ? { ...a, shooting_type: st } : a));
}

/**
 * RulesEngine.has_stealth_ability: the datasheet / effect_stealth query, or a
 * codex grant (hook `grants_stealth`: OrkEnhancements11e, SMAbilitiesC).
 */
export function hasStealthAbility(env: HookEnv, unit: Dict): boolean {
  return unitHas(unit, 'stealth') || env.ctx.codex.any('grants_stealth', env, unit);
}

/**
 * RulesEngine.is_damaged_profile_active (P1-14): the first "Damaged: 1-X Wounds
 * Remaining" ability gives X; true if an alive model has 0 < current_wounds <= X.
 */
export function isDamagedProfileActive(unit: Dict): boolean {
  let threshold = 0;
  for (const ability of get<unknown[]>(dictOr(get(unit, 'meta', {})), 'abilities', [])) {
    let name = '';
    if (typeof ability === 'string') name = ability;
    else if (isDict(ability)) name = get<string>(ability, 'name', '');
    if (name.startsWith('Damaged:')) {
      const parts = name.split('-');
      if (parts.length >= 2) threshold = toInt(stripEdges(parts[1]));
      break;
    }
  }
  if (threshold <= 0) return false;
  for (const m of get<Dict[]>(unit, 'models', [])) {
    if (!bool(get(m, 'alive', true))) continue;
    const cw = get<number>(m, 'current_wounds', 0);
    if (cw > 0 && cw <= threshold) return true;
  }
  return false;
}

/**
 * RulesEngine.get_critical_wound_threshold (24.07 ANTI-X, 11e 19.03): 6, or the
 * lowest Anti threshold whose keyword the target has — matched against the
 * Attached unit's keyword union when the target is part of one (Godot reads
 * that union through CharacterAttachmentManager; always present in the game).
 * "anti-non-X/Y" matches a target with none of the keywords.
 */
export function getCriticalWoundThreshold(weaponId: string, targetUnit: Dict, board: Dict, tables: WeaponTables = {}): number {
  const anti = getAntiKeywordData(weaponId, board, tables);
  if (anti.length === 0) return 6;
  let union: unknown[] = [];
  const chars = get<unknown[]>(dictOr(get(targetUnit, 'attachment_data', {})), 'attached_characters', []);
  const at = get<unknown>(targetUnit, 'attached_to', null);
  if (chars.length > 0 || at !== null) union = attachedUnitKeywords(gdStr(get(targetUnit, 'id', '')), board);
  let lowest = 6;
  for (const a of anti) {
    if (a.negated) {
      let hasAny = false;
      for (const nk of a.negated) {
        if (unitHasKeyword(targetUnit, nk)) hasAny = true;
        for (const kw of union) if (toUpper(gdStr(kw)) === nk) hasAny = true;
      }
      if (!hasAny) lowest = Math.min(lowest, a.threshold);
      continue;
    }
    let matches = unitHasKeyword(targetUnit, a.keyword);
    if (!matches && union.length > 0) {
      for (const kw of union) {
        if (toUpper(gdStr(kw)) === toUpper(a.keyword)) {
          matches = true;
          break;
        }
      }
    }
    if (matches) lowest = Math.min(lowest, a.threshold);
  }
  return lowest;
}
