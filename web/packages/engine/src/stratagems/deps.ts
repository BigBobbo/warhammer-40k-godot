// Rules queries the stratagem layer needs from checklist items that other
// sessions port (2.2 targeting, 2.4 allocation/damage, 2.6 attack pipeline,
// 2.7 movement/charge/fight rules). They are injected through
// ctx.stratagemRules (engine/context.ts) under their Godot names; each default
// either is a faithful port built from modules that exist here, or throws
// UnportedRuleError naming the item and the Godot function, so a game that
// needs the rule stops with a clear reason instead of a guess.
//
// The offer goldens (test/stratagem-offer-goldens.test.ts) inject the values
// Godot computed for the not-yet-ported queries ("facts"), so the framework
// logic is checked exactly now and the same goldens check the real ports
// when 2.2 / 2.4 / 2.7 land.

import { unported } from '../phases/unported.ts';
import { modelDistancePxState } from '../rules/state-geometry.ts';
import { attachedUnitComponentIds, attachedUnitTargetId } from '../rules/attached.ts';
import type { EngineContext } from '../engine/context.ts';

export type Dict = { [key: string]: any };

/** One RulesEngine.snap_shooting_targets_11e row. */
export interface SnapTarget {
  unit_id: string;
  label: string;
  distance_inches: number;
}

/** RulesEngine.apply_mortal_wounds / resolve_* result (the fields the stratagem layer reads). */
export interface DamageResult {
  diffs: Dict[];
  casualties?: number;
  [key: string]: unknown;
}

/** The dice source RulesEngine.make_rng() returns (RNGService). */
export interface StratagemRng {
  roll_d6(count: number): number[];
}

export interface StratagemRules {
  /** RulesEngine.is_unit_engaged(unit_id, board) (2.2 / 2.7: barricade-aware engagement). */
  is_unit_engaged(unitId: string, board: Dict): boolean;
  /** RulesEngine.check_units_in_engagement_range(unit1, unit2, board). */
  check_units_in_engagement_range(unit1: Dict, unit2: Dict, board: Dict): boolean;
  /** RulesEngine.is_target_within_range_inches(actor_unit, target_unit, inches). */
  is_target_within_range_inches(actor: Dict, target: Dict, inches: number): boolean;
  /**
   * RulesEngine.snap_shooting_targets_11e(shooter_unit_id, board, pts_cache) (2.2 targeting, 15.09).
   * `ptsCache`: the caller's per-board target-point cache, shared across shooters as Godot's
   * get_fire_overwatch_offer_targets_11e shares pts_cache (opaque to the caller). The targeting
   * memo is the per-board one (rules/targeting-memo-cache.ts), not a parameter.
   */
  snap_shooting_targets_11e(shooterUnitId: string, board: Dict, ptsCache?: Map<string, unknown>): SnapTarget[];
  /**
   * "Has at least one non-melee weapon": the loop over RulesEngine.get_unit_weapons /
   * get_weapon_profile in StratagemManager.fire_overwatch_shooter_reason_11e
   * (needs the loadout resolver in ctx; 2.1 weapons).
   */
  unit_has_ranged_weapon_11e(unitId: string, board: Dict): boolean;
  /** TerrainManager.model_visible_11e(observer_model, target_model) (2.2 LoS). */
  model_visible_11e(observer: Dict, target: Dict, board: Dict): boolean;
  /** RulesEngine.make_rng() (the shared test-seed counter: rng/seeds.ts). */
  make_rng(): StratagemRng;
  /** RulesEngine.apply_mortal_wounds(target_unit_id, mortal_wounds, board, rng) (2.4). */
  apply_mortal_wounds(targetUnitId: string, mortalWounds: number, board: Dict, rng: StratagemRng): DamageResult;
  /** RulesEngine.resolve_explosives_11e(enemy_unit_id, board, rng) (2.4). */
  resolve_explosives_11e(enemyUnitId: string, board: Dict, rng: StratagemRng): DamageResult;
  /** RulesEngine.resolve_crushing_impact_11e(unit_id, enemy_unit_id, board, rng) (2.4). */
  resolve_crushing_impact_11e(unitId: string, enemyUnitId: string, board: Dict, rng: StratagemRng): DamageResult;
  /** RulesEngine.resolve_krunchin_descent(unit_id, enemy_unit_id, board, rng, threshold) (the sweep's CRUSHING IMPACT, GODOT DEFECT D-STRAT-3). */
  resolve_krunchin_descent(unitId: string, enemyUnitId: string, board: Dict, rng: StratagemRng, threshold: number): DamageResult;
  /** RulesEngine.resolve_overwatch_shooting(shooter, target, board, rng) (2.6). */
  resolve_overwatch_shooting(shooterUnitId: string, targetUnitId: string, board: Dict, rng: StratagemRng): DamageResult;
  /** MissionManager.find_nearest_controlled_objective(unit_id) (2.3 mission core; sticky objective stratagems). */
  find_nearest_controlled_objective(unitId: string): string;
  /** MissionManager.lock_objective_via_stratagem(objective_id, player, unit_id) -> locked (writes MissionManager state). */
  lock_objective_via_stratagem(objectiveId: string, player: number, unitId: string): boolean;
}

const T22 = '2.2 targeting';
const T24 = '2.4 allocation/damage';

/** The defaults: every query a later checklist item owns throws UnportedRuleError. */
export const UNPORTED_STRATAGEM_RULES: StratagemRules = Object.freeze({
  is_unit_engaged: () => unported(T22, 'RulesEngine.is_unit_engaged'),
  check_units_in_engagement_range: () => unported(T22, 'RulesEngine.check_units_in_engagement_range'),
  is_target_within_range_inches: () => unported(T22, 'RulesEngine.is_target_within_range_inches'),
  snap_shooting_targets_11e: () => unported(T22, 'RulesEngine.snap_shooting_targets_11e'),
  unit_has_ranged_weapon_11e: () => unported('2.1 weapons (loadout resolver in ctx)', 'RulesEngine.get_unit_weapons/get_weapon_profile'),
  model_visible_11e: () => unported(T22, 'TerrainManager.model_visible_11e'),
  make_rng: () => unported('2.8 stratagem dice', 'RulesEngine.make_rng (inject ctx.stratagemRules.make_rng from ctx.seeds)'),
  apply_mortal_wounds: () => unported(T24, 'RulesEngine.apply_mortal_wounds'),
  resolve_explosives_11e: () => unported(T24, 'RulesEngine.resolve_explosives_11e'),
  resolve_crushing_impact_11e: () => unported(T24, 'RulesEngine.resolve_crushing_impact_11e'),
  resolve_krunchin_descent: () => unported(T24, 'RulesEngine.resolve_krunchin_descent'),
  resolve_overwatch_shooting: () => unported('2.6 attack pipeline', 'RulesEngine.resolve_overwatch_shooting'),
  find_nearest_controlled_objective: () => unported('2.3 missions', 'MissionManager.find_nearest_controlled_objective'),
  lock_objective_via_stratagem: () => unported('2.3 missions', 'MissionManager.lock_objective_via_stratagem'),
});

/** The injected rules, defaults filled in. */
export function stratagemRules(ctx: EngineContext): StratagemRules {
  return { ...UNPORTED_STRATAGEM_RULES, ...(ctx.stratagemRules ?? {}) };
}

// ── ported helpers built on modules that exist ──────────────────────────

/** RulesEngine.is_attached_unit_engaged: any component of the Attached unit engaged (19.01). */
export function isAttachedUnitEngaged(rules: StratagemRules, unitId: string, board: Dict): boolean {
  const head = attachedUnitTargetId(unitId, board);
  for (const id of attachedUnitComponentIds(head, board)) if (rules.is_unit_engaged(String(id), board)) return true;
  return false;
}

const alive = (m: Dict): boolean => (m.alive ?? true) !== false;
const hasPos = (m: Dict): boolean => Object.hasOwn(m, 'position') ? m.position !== null && m.position !== undefined : true;

/**
 * Measurement.is_in_engagement_range_shape_aware(m1, m2) with the default
 * 11e range (2") and the 5" vertical band (Measurement.gd:362).
 */
export function inEngagementRangeShapeAware(m1: Dict, m2: Dict): boolean {
  if (modelDistancePxState(m1, m2) > 2.0 * 40.0) return false;
  const e1 = Number(m1.elevation ?? 0.0);
  const e2 = Number(m2.elevation ?? 0.0);
  return Math.abs(e1 - e2) <= 5.0;
}

/** StratagemManager._units_in_engagement_range (no barricades; models with a null position skipped). */
export function unitsInEngagementRange(unit1: Dict, unit2: Dict): boolean {
  for (const m1 of (unit1.models ?? []) as Dict[]) {
    if (!alive(m1) || !hasPos(m1)) continue;
    for (const m2 of (unit2.models ?? []) as Dict[]) {
      if (!alive(m2) || !hasPos(m2)) continue;
      if (inEngagementRangeShapeAware(m1, m2)) return true;
    }
  }
  return false;
}

/** StratagemManager._unit_within_distance_of_unit (Measurement.model_to_model_distance_inches). */
export function unitWithinDistanceOfUnit(unit1: Dict, unit2: Dict, inches: number): boolean {
  for (const m1 of (unit1.models ?? []) as Dict[]) {
    if (!alive(m1) || !hasPos(m1)) continue;
    for (const m2 of (unit2.models ?? []) as Dict[]) {
      if (!alive(m2) || !hasPos(m2)) continue;
      if (modelDistancePxState(m1, m2) / 40.0 <= inches) return true;
    }
  }
  return false;
}
