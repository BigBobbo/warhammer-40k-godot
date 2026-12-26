// Hit / wound / save thresholds (RulesEngine.gd:6261-6606, 10951-11105):
// S-vs-T, the Toughness an attack uses against an Attached unit, the armour /
// invulnerable save, the critical hit and wound thresholds (Conversion X+,
// BLITZA FIRE, ANTI-X incl. the Attached-unit keyword union), snap shooting
// and indirect-fire thresholds, STEALTH and Damaged profiles.
//
// The one copy of these Godot functions: sessions H (direct imports) and I
// (dependency-injected) both ported them in checklist 2.1; this merged file
// keeps I's injected signatures (WeaponDeps / UnitDeps / EngagementDeps from
// ./deps.ts; wire the real ports with defaultRulesDeps in ./default-deps.ts)
// and H's Godot string semantics (String.to_upper / strip_edges from
// data/godot-string.ts, PCRE2 \s in the conversion regex). Both oracle suites
// (test/rules-kernels.test.ts, test/effects-modifiers-goldens.test.ts and
// test/attack-goldens-thresholds.test.ts) run against it.
//
// 11th edition only (plan §10.1): Godot's `GameConstants.edition >= 11`
// branches are taken, its 10e branches dropped (noted where they were).
//
// Not here, on purpose:
//   get_ded_glowy_ammo_toughness_penalty / unit_has_waaagh_banner_lethal_hits
//   (RulesEngine.gd:6310-6486): Ork datasheet auras (Badrukk, Ghazghkull) that
//   read FactionAbilityManager; they move to src/codex/orks in Phase 3
//   (port-inventory rules-engine §2.1 row 6261-6606).

import { gdFormat, str } from '../compat/format.ts';
import { toInt } from '../compat/strings.ts';
import { stripEdges, toUpper } from '../data/godot-string.ts';
import { conversionThresholdOfProfile } from '../weapons/keywords.ts';
import { pxToInches } from '../geometry/bases.ts';
import { modelDistancePxState } from './state-geometry.ts';
import type { HookEnv } from '../codex/hooks.ts';
import { flagsOf, get, isEmpty, truthy, vInt } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import { woundThreshold } from '../attack/sequence.ts';
import type { EngagementDeps, UnitDeps, WeaponDeps } from './deps.ts';

/** Optional sink for Godot's `print` lines (diagnostics only). */
export type RulesLog = (line: string) => void;

/** RulesEngine._calculate_wound_threshold: the S-vs-T chart (it lives once, in AttackSequence). */
export function calculateWoundThreshold(strength: number, toughness: number): number {
  return woundThreshold(strength, toughness);
}

/**
 * RulesEngine._unit_highest_toughness (19.02): highest Toughness among the
 * unit's alive models (per-model meta.stats.toughness, else model.toughness),
 * else the unit's profile T (default 4).
 */
export function unitHighestToughness(unit: Dict): number {
  const unitT = vInt(get(get(get(unit, 'meta', {}), 'stats', {}), 'toughness', 4));
  let best = -1;
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (!truthy(get(m, 'alive', true))) continue;
    let mt = get(get(get(m, 'meta', {}), 'stats', {}), 'toughness', null);
    if (mt === null) mt = get(m, 'toughness', null);
    if (mt !== null) best = Math.max(best, vInt(mt));
  }
  return best > 0 ? best : unitT;
}

/**
 * RulesEngine._get_attached_unit_toughness (P2-90 / 19.02): attacks against a
 * CHARACTER attached to a bodyguard use the bodyguard's highest Toughness.
 */
export function getAttachedUnitToughness(targetUnit: Dict, board: Dict, log?: RulesLog): number {
  const own = unitHighestToughness(targetUnit);
  const attachedTo = get(targetUnit, 'attached_to', null);
  if (attachedTo !== null && attachedTo !== '') {
    const bodyguard = get(get(board, 'units', {}), String(attachedTo), {}) as Dict;
    if (!isEmpty(bodyguard)) {
      const bgT = unitHighestToughness(bodyguard);
      if (bgT !== own) log?.(`RulesEngine: P2-90/19.02 Attached unit T resolution — using highest bodyguard T${bgT} instead of character T${own}`);
      return bgT;
    }
  }
  return own;
}

/** RulesEngine._calculate_save_needed result (Godot key order). */
export interface SaveNeeded {
  armour: number;
  inv: number;
  use_invuln: boolean;
  cap_applied: boolean;
}

/**
 * RulesEngine._calculate_save_needed: armour = base + |AP| (both AP sign
 * conventions), never better than 2+; the invulnerable save is used when
 * better (it ignores AP). 11e (13.08): cover never improves a save, so
 * `hasCover` is ignored (Godot sets it false at edition >= 11; the 10e cover
 * branch is not ported).
 */
export function calculateSaveNeeded(baseSave: number, ap: number, _hasCover: boolean, invuln: number, _targetUnit: Dict = {}): SaveNeeded {
  const apMagnitude = Math.abs(ap);
  let armourSave = baseSave + apMagnitude;
  const improvement = baseSave - armourSave;
  if (improvement > 1) armourSave = baseSave - 1;
  armourSave = Math.max(2, armourSave);
  return { armour: armourSave, inv: invuln > 0 ? invuln : 99, use_invuln: invuln > 0 && invuln < armourSave, cap_applied: improvement > 1 };
}

/**
 * RulesEngine._snap_critical_hit_threshold_11e (15.09 SNAP SHOOTING): only
 * unmodified 6s hit, so a lowered crit threshold is clamped back to 6.
 */
export function snapCriticalHitThreshold11e(criticalHitThreshold: number, log?: RulesLog): number {
  if (criticalHitThreshold < 6) {
    log?.(`RulesEngine: [11e 15.09] SNAP — critical hit threshold ${criticalHitThreshold}+ clamped to 6+ (only unmodified 6s hit)`);
    return 6;
  }
  return criticalHitThreshold;
}

/**
 * RulesEngine._indirect_consequences_apply (10.07): an [INDIRECT FIRE] weapon's
 * indirect-shooting consequences apply when the unit selected indirect
 * shooting, or (whatever was stamped) when the target is not visible.
 */
export function indirectConsequencesApply(isIndirectFire: boolean, targetVisible: boolean, assignment: Dict): boolean {
  if (!isIndirectFire) return false;
  if (str(get(assignment, 'shooting_type', '')) === 'indirect') return true;
  return !targetVisible;
}

/** RulesEngine._stamp_shooting_type (10.02): copy payload.shooting_type onto each assignment (copies; never mutates). */
export function stampShootingType(assignments: readonly unknown[], action: Dict): unknown[] {
  const st = str(get(get(action, 'payload', {}), 'shooting_type', ''));
  if (st === '') return assignments as unknown[];
  const out: unknown[] = [];
  for (const a of assignments) {
    if (a !== null && typeof a === 'object' && !Array.isArray(a) && !Object.hasOwn(a, 'shooting_type')) {
      out.push({ ...(a as Dict), shooting_type: st });
    } else out.push(a);
  }
  return out;
}

/**
 * RulesEngine._indirect_hit_fail_band_11e (10.07): unmodified 1-5 fail; 1-3 if
 * the firing unit remained stationary and a friendly unit sees the target.
 */
export function indirectHitFailBand11e(actorUnitId: string, targetUnitId: string, board: Dict, deps: Pick<EngagementDeps, 'hasLosToTargetUnit'>): number {
  const units = get(board, 'units', {}) as Dict;
  const actor = get(units, actorUnitId, {}) as Dict;
  if (!truthy(get(flagsOf(actor), 'remained_stationary', false))) return 5;
  const owner = vInt(get(actor, 'owner', 0));
  for (const uid of Object.keys(units)) {
    if (vInt(get(units[uid], 'owner', -1)) !== owner) continue;
    if (deps.hasLosToTargetUnit(uid, targetUnitId, board)) return 3;
  }
  return 5;
}

/**
 * RulesEngine.has_stealth_ability (T2-1, ISS-019): datasheet Stealth or the
 * effect_stealth flag (UnitAbilities.unit_has), or a codex grant (hook
 * `grants_stealth`: Ork Kill Kommanda, SM Trifold Path of Shadow).
 */
export function hasStealthAbility(unit: Dict, deps: Pick<UnitDeps, 'unitHas'>, env?: HookEnv): boolean {
  return deps.unitHas(unit, 'stealth') || (env !== undefined && env.ctx.codex.any('grants_stealth', env, unit));
}

/**
 * RulesEngine.is_damaged_profile_active (P1-14): the first "Damaged: 1-X Wounds
 * Remaining" ability gives X; true if an alive model has 1..X wounds left.
 */
export function isDamagedProfileActive(unit: Dict): boolean {
  let threshold = 0;
  for (const ability of get(get(unit, 'meta', {}), 'abilities', []) as unknown[]) {
    let name = '';
    if (typeof ability === 'string') name = ability;
    else if (ability !== null && typeof ability === 'object' && !Array.isArray(ability)) name = get(ability, 'name', '') as string;
    if (name.startsWith('Damaged:')) {
      const parts = name.split('-');
      if (parts.length >= 2) threshold = toInt(stripEdges(parts[1]));
      break;
    }
  }
  if (threshold <= 0) return false;
  for (const model of get(unit, 'models', []) as Dict[]) {
    if (truthy(get(model, 'alive', true))) {
      const cw = get(model, 'current_wounds', 0);
      if (cw > 0 && cw <= threshold) return true;
    }
  }
  return false;
}

/**
 * RulesEngine.get_critical_wound_threshold: 6, or the lowest X+ of an
 * applicable [ANTI-KEYWORD X+] (ISS-059 / 19.03: matched against the Attached
 * unit's keyword union too; Godot consults that union only when the
 * CharacterAttachmentManager node exists, `deps.attachedUnitKeywords` -> null;
 * defaultRulesDeps models the live game, where it always exists).
 * "anti-non-X/Y" matches a target with none of the keywords.
 * GODOT DEFECT (known, port-inventory rules-engine §2.1; D-ENV-1 in
 * .llm/godot-defects-copied.md): that node gate makes headless and live results
 * differ; the manager also reads the LIVE GameState, not the passed board (the
 * port reads `board`, which is the live state at every game call site).
 */
export function getCriticalWoundThreshold(weaponId: string, targetUnit: Dict, board: Dict, deps: Pick<WeaponDeps, 'getAntiKeywordData'> & Pick<UnitDeps, 'unitHasKeyword' | 'attachedUnitKeywords'>): number {
  const antiData = deps.getAntiKeywordData(weaponId, board);
  if (antiData.length === 0) return 6;
  let union: unknown[] = [];
  const attachedChars = get(get(targetUnit, 'attachment_data', {}), 'attached_characters', []) as unknown[];
  if (attachedChars.length > 0 || get(targetUnit, 'attached_to', null) !== null) {
    const kws = deps.attachedUnitKeywords(str(get(targetUnit, 'id', '')), board);
    if (kws !== null) union = kws;
  }
  let lowest = 6;
  for (const anti of antiData) {
    if (Object.hasOwn(anti, 'negated')) {
      let hasAny = false;
      for (const nk of anti.negated as unknown[]) {
        if (deps.unitHasKeyword(targetUnit, str(nk))) hasAny = true;
        for (const kw of union) if (toUpper(str(kw)) === str(nk)) hasAny = true;
      }
      if (!hasAny) lowest = Math.min(lowest, anti.threshold);
      continue;
    }
    let matches = deps.unitHasKeyword(targetUnit, anti.keyword);
    if (!matches && union.length > 0) {
      for (const kw of union) {
        if (toUpper(str(kw)) === toUpper(str(anti.keyword))) {
          matches = true;
          break;
        }
      }
    }
    if (matches) lowest = Math.min(lowest, anti.threshold);
  }
  return lowest;
}

/**
 * RulesEngine.get_conversion_threshold (T4-16) through WeaponDeps: Conversion X+
 * from special_rules, then keywords (0 = none). The parsing is
 * weapons/keywords.ts (conversionThresholdOfProfile, parseConversionFromString).
 */
export function getConversionThreshold(weaponId: string, board: Dict, deps: Pick<WeaponDeps, 'getWeaponProfile'>): number {
  return conversionThresholdOfProfile(deps.getWeaponProfile(weaponId, board));
}

/** RulesEngine.has_conversion through WeaponDeps. */
export function hasConversion(weaponId: string, board: Dict, deps: Pick<WeaponDeps, 'getWeaponProfile'>): boolean {
  return getConversionThreshold(weaponId, board, deps) > 0;
}

/**
 * RulesEngine._get_min_distance_to_target: closest edge-to-edge distance
 * (inches) from any listed attacking model (bearers resolved through the board
 * for attached characters) to any alive target model; Infinity if none.
 */
export function getMinDistanceToTarget(actorUnit: Dict, targetUnit: Dict, modelIds: readonly unknown[], board: Dict, deps: Pick<UnitDeps, 'resolveBearerModel'>): number {
  let minDistance = Infinity;
  for (const modelId of modelIds) {
    const model = deps.resolveBearerModel(actorUnit, modelId as string, board);
    if (!truthy(model) || !truthy(get(model, 'alive', true))) continue;
    for (const tm of get(targetUnit, 'models', []) as Dict[]) {
      if (!truthy(get(tm, 'alive', true))) continue;
      const inches = pxToInches(modelDistancePxState(model, tm));
      minDistance = Math.min(minDistance, inches);
    }
  }
  return minDistance;
}

/**
 * RulesEngine.get_critical_hit_threshold: 6; Conversion X+ when the closest
 * attacking model is 12"+ away; BLITZA FIRE (effect_blitza_fire) 5+ within 9".
 * GODOT DEFECT (suspected; copied, fix after the Phase 4 freeze): one threshold
 * for every attack of the batch, from the CLOSEST model's distance; Conversion is
 * judged per attack (per attacking model).
 */
// GODOT DEFECT I-6 (copied; fixed behind the switch in attack/ranged.ts, per attacking model): Conversion takes one threshold from the closest model for all attacks (#6).
export function getCriticalHitThreshold(
  weaponId: string,
  actorUnit: Dict,
  targetUnit: Dict,
  modelIds: readonly unknown[],
  board: Dict,
  deps: Pick<WeaponDeps, 'getWeaponProfile'> & Pick<UnitDeps, 'resolveBearerModel'> & Pick<EngagementDeps, 'isTargetWithinRangeInches'>,
  log?: RulesLog,
): number {
  let threshold = 6;
  const conversion = getConversionThreshold(weaponId, board, deps);
  if (conversion > 0) {
    const minIn = getMinDistanceToTarget(actorUnit, targetUnit, modelIds, board, deps);
    if (minIn >= 12.0) {
      log?.(gdFormat('RulesEngine: CONVERSION %d+ active — closest model is %.1f" from target (>= 12")', [conversion, minIn]));
      threshold = conversion;
    } else log?.(gdFormat('RulesEngine: CONVERSION %d+ NOT active — closest model is %.1f" from target (< 12")', [conversion, minIn]));
  }
  if (threshold > 5 && truthy(get(flagsOf(actorUnit), 'effect_blitza_fire', false)) && deps.isTargetWithinRangeInches(actorUnit, targetUnit, 9.0)) {
    threshold = 5;
    log?.('RulesEngine: BLITZA FIRE — ranged critical hits on 5+ (target within 9")');
  }
  return threshold;
}
