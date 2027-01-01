// ChargePhase.gd read-only helpers (checklist 2.14): unit eligibility
// (_can_unit_charge), declaration targets and distances, the post-roll
// feasibility checks (_is_charge_roll_sufficient, the per-target decomposition,
// the detour sampling), and the Heroic Intervention target / roll helpers.
// Every function reads the LIVE state (BasePhase.game_state_snapshot is a
// property view over GameState.state, ISS-024).
//
// Engagement range: ChargePhase._get_effective_engagement_range asks
// TerrainManager.get_engagement_range_for_positions, which is 2" through a
// barricade and the edition default (2" at 11e) otherwise — one value at 11e
// (see src/rules/charge.ts).

import type { EngineContext, State } from '../../core/registry.ts';
import { truthy } from '../../core/queries.ts';
import { gdFormat, str } from '../../compat/format.ts';
import { add, dist, length, mulS, normalized, sub, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { TAU } from '../../compat/f32.ts';
import { getEffectPlusCharge, hasEffectAdvanceAndCharge, hasEffectFallBackAndCharge, hasEffectRerollCharge } from '../../effects/query.ts';
import { uamState } from '../../abilities/unit.ts';
import { attachedApart, attachedGroupOf } from '../../rules/engagement.ts';
import { engagementDeps } from '../../rules/targeting-deps.ts';
import { createTargetingMemo } from '../../rules/visibility.ts';
import { boundedPx, chargeMinDistancePrepared, chargeMinDistanceToTarget, chargeModelPos, chargePathTerrainPenalty, chargeTerrainKeywords, chargeUnitModels, inEngagementRangeBounded, unitOnBoard, MOVEMENT_CAP_EPSILON } from '../../rules/charge.ts';
import type { BoundedPx } from '../../rules/charge.ts';
import { alive, distIn, distPx, get, groupIds, inEngagementRange, isEmpty, keywordsOf, modelsOf, positioned, unitsOf, ENGAGEMENT_RANGE_INCHES, PX_PER_INCH } from '../../rules/movetypes/common.ts';
import type { Dict, MoveEnv } from '../../rules/movetypes/common.ts';
import { UnitStatus } from '../../state/schema.ts';
import { cannotBeMoved } from '../../rules/immobile.ts';

export { getEffectPlusCharge };

/** ChargePhase.CHARGE_RANGE_INCHES */
export const CHARGE_RANGE_INCHES = 12.0;

/** The rules env the charge phase passes to move types / validators (codex hooks + engagement queries). */
export function chargeEnv(ctx: EngineContext, state: State): MoveEnv {
  const env = { ctx, state };
  return { ...env, eng: engagementDeps({ memo: createTargetingMemo(), env }) };
}

export const unitAt = (state: State, id: string): Dict => (get(unitsOf(state), id, {}) ?? {}) as Dict;
export const unitName = (state: State, id: string): string => str(get(get(unitAt(state, id), 'meta', {}), 'name', id));
const ownerInt = (u: Dict, dflt = 0): number => Math.trunc(Number(get(u, 'owner', dflt)));
const flagsOf = (u: Dict): Dict => (get(u, 'flags', {}) ?? {}) as Dict;

// ── per-enumeration memo (perf) ───────────────────────────────────────
//
// get_available_actions / get_eligible_charge_units ask canUnitCharge and eligibleTargetsForUnit
// for every unit of the active player: each call prepared the same enemy models (boundedPx) and
// each target pair re-resolved and re-prepared the charger's Attached group. Inside
// withChargeQueryScope those are computed once per enumeration. The enumeration only reads the
// state (no model moves or dies while it runs), so the prepared values are the same ones a fresh
// computation would give.

interface ChargeQueryScope {
  readonly state: State;
  readonly prep: WeakMap<object, BoundedPx>;
  readonly enemies: Map<number, Array<[Dict, BoundedPx]>>;
  readonly chargers: Map<string, BoundedPx[]>;
  readonly targets: Map<string, BoundedPx[]>;
}

let scope: ChargeQueryScope | null = null;

/** Run a read-only enumeration over `state` with the per-enumeration memo on (nested calls share it). */
export function withChargeQueryScope<T>(state: State, fn: () => T): T {
  if (scope !== null && scope.state === state) return fn();
  const outer = scope;
  scope = { state, prep: new WeakMap(), enemies: new Map(), chargers: new Map(), targets: new Map() };
  try {
    return fn();
  } finally {
    scope = outer;
  }
}

function prepOf(s: ChargeQueryScope, m: Dict): BoundedPx {
  let b = s.prep.get(m);
  if (b === undefined) {
    b = boundedPx(m);
    s.prep.set(m, b);
  }
  return b;
}

/** The enemy models (not owned by currentPlayer) alive, prepared: unitInEngagementRange's list. */
function enemyModels(state: State, currentPlayer: number, s: ChargeQueryScope | null): Array<[Dict, BoundedPx]> {
  const hit = s?.enemies.get(currentPlayer);
  if (hit !== undefined) return hit;
  const all = unitsOf(state);
  const enemies: Array<[Dict, BoundedPx]> = [];
  for (const enemyId of Object.keys(all)) {
    const enemy = all[enemyId];
    if (get(enemy, 'owner', 0) == currentPlayer) continue;
    for (const em of modelsOf(enemy)) if (alive(em)) enemies.push([em, s ? prepOf(s, em) : boundedPx(em)]);
  }
  s?.enemies.set(currentPlayer, enemies);
  return enemies;
}

/** RulesEngine._charge_min_distance_to_target_rules, with the prepared lists memoised in the scope. */
function chargeMinDistance(state: State, unitId: string, targetId: string): number {
  const s = scope !== null && scope.state === state ? scope : null;
  if (s === null) return chargeMinDistanceToTarget(unitId, targetId, state);
  let ums = s.chargers.get(unitId);
  if (ums === undefined) {
    ums = [];
    for (const model of chargeUnitModels(unitId, state)) if (alive(model)) ums.push(prepOf(s, model));
    s.chargers.set(unitId, ums);
  }
  let tms = s.targets.get(targetId);
  if (tms === undefined) {
    tms = [];
    for (const tm of modelsOf(unitAt(state, targetId))) if (alive(tm)) tms.push(prepOf(s, tm));
    s.targets.set(targetId, tms);
  }
  return chargeMinDistancePrepared(ums, tms);
}

/** BasePhase._is_unit_destroyed_check */
function destroyed(unit: Dict): boolean {
  const models = modelsOf(unit);
  if (models.length === 0) return true;
  return !models.some(alive);
}

/** ChargePhase._is_unit_in_engagement_range: an alive model within 2" of an alive model of a unit not owned by the CURRENT player. */
export function unitInEngagementRange(state: State, unit: Dict, currentPlayer: number): boolean {
  // GODOT DEFECT ATTACHED-ENGAGED (rules/engagement.ts): fixed, the whole Attached unit counts (19.01)
  if (attachedApart(state as Dict)) return partInEngagementRange(state, unit, currentPlayer);
  return attachedGroupOf(unit, state as Dict).some((u) => partInEngagementRange(state, u, currentPlayer));
}

function partInEngagementRange(state: State, unit: Dict, currentPlayer: number): boolean {
  // The enemy models prepared once (px geometry + circumradius; once per enumeration inside
  // withChargeQueryScope), far pairs skipped exactly (rules/charge.ts).
  const s = scope !== null && scope.state === state ? scope : null;
  const enemies = enemyModels(state, currentPlayer, s);
  for (const model of modelsOf(unit)) {
    if (!alive(model)) continue;
    const a = s ? prepOf(s, model) : boundedPx(model);
    for (const [em, b] of enemies) if (inEngagementRangeBounded(model, a, em, b, ENGAGEMENT_RANGE_INCHES)) return true;
  }
  return false;
}

/**
 * ChargePhase._can_unit_charge (the 10e-era list the phase still uses for
 * SELECT_CHARGE_UNIT, get_available_actions and _should_complete_phase; the 11e
 * declaration itself uses ChargeMove11e.eligible).
 */
export function canUnitCharge(env: MoveEnv, unit: Dict, currentPlayer: number): boolean {
  const status = get(unit, 'status', 0);
  const flags = flagsOf(unit);
  if (destroyed(unit)) return false;
  if (get(unit, 'attached_to', null) !== null) return false;
  if (!(status === UnitStatus.DEPLOYED || status === UnitStatus.MOVED || status === UnitStatus.SHOT)) return false;
  if (truthy(get(flags, 'turbo_boosted', false))) return false;
  if (truthy(get(flags, 'ork11e_grab_it_no_charge', false))) return false;
  // CustodesAbilities MOBILE HUNTER, then SMAbilitiesC PURGATION RUN (both, ChargePhase.gd:2016-2020).
  if (env.ctx.codex.any('blocks_charge', env, unit)) return false;
  if (truthy(get(flags, 'cannot_charge', false))) {
    let canOverride = false;
    // Adrenaline Junkies: FactionAbilityManager.unit_has_adrenaline_junkies is false at 11e.
    if (truthy(get(flags, 'advanced', false)) && hasEffectAdvanceAndCharge(unit, env)) {
      canOverride = true;
      env.ctx.logger.info(() => `ChargePhase: Unit ${str(get(unit, 'id', 'unknown'))} advanced but has advance_and_charge effect — overriding cannot_charge`);
    }
    if (truthy(get(flags, 'fell_back', false)) && hasEffectFallBackAndCharge(unit, env)) {
      canOverride = true;
      env.ctx.logger.info(() => `ChargePhase: Unit ${str(get(unit, 'id', 'unknown'))} fell back but has fall_back_and_charge effect — overriding cannot_charge`);
    }
    if (!canOverride) return false;
  }
  if (truthy(get(flags, 'burned_objective', false))) return false;
  if (truthy(get(flags, 'performed_ritual', false))) return false;
  if (truthy(get(flags, 'performed_terraform', false))) return false;
  if (truthy(get(flags, 'advanced', false))) {
    if (!hasEffectAdvanceAndCharge(unit, env)) return false;
    env.ctx.logger.info(() => `ChargePhase: Unit ${str(get(unit, 'id', 'unknown'))} advanced but has advance_and_charge effect — eligible to charge`);
  }
  if (truthy(get(flags, 'fell_back', false))) {
    if (!hasEffectFallBackAndCharge(unit, env)) return false;
    env.ctx.logger.info(() => `ChargePhase: Unit ${str(get(unit, 'id', 'unknown'))} fell back but has fall_back_and_charge effect — eligible to charge`);
  }
  if (truthy(get(flags, 'charged_this_turn', false))) return false;
  if (get(unit, 'embarked_in', null) !== null) return false;
  if (keywordsOf(unit).includes('AIRCRAFT')) return false;
  if (cannotBeMoved(env.ctx, unit)) return false;
  if (unitInEngagementRange(env.state, unit, currentPlayer)) return false;
  return modelsOf(unit).some(alive);
}

/** ChargePhase._is_target_within_charge_range (11e: from every model of the Attached unit). */
export function isTargetWithinChargeRange(env: MoveEnv, unitId: string, targetId: string): boolean {
  return chargeRangeCheck(env, unitId, targetId).ok;
}

/**
 * isTargetWithinChargeRange with the distance it logged. Godot measures the min distance twice
 * (_is_target_within_charge_range_rules, then the log) and _get_eligible_targets_for_unit a third
 * time; chargeMinDistanceToTarget is a pure read, so measure once:
 * ok = targetWithinChargeRange = both units non-empty && d <= 12".
 */
function chargeRangeCheck(env: MoveEnv, unitId: string, targetId: string): { ok: boolean; d: number } {
  const d = chargeMinDistance(env.state, unitId, targetId);
  const ok = !isEmpty(unitAt(env.state, unitId)) && !isEmpty(unitAt(env.state, targetId)) && d <= CHARGE_RANGE_INCHES;
  env.ctx.logger.info(() => gdFormat('[ChargePhase] _is_target_within_charge_range: %s -> %s, min_dist=%.2f", range=%.1f", eligible=%s', [unitId, targetId, d, CHARGE_RANGE_INCHES, str(ok)]));
  return { ok, d };
}

/** ChargePhase._get_eligible_targets_for_unit: enemy units on the board within 12" (AIRCRAFT for FLY chargers only). */
export function eligibleTargetsForUnit(env: MoveEnv, unitId: string, currentPlayer: number): { [targetId: string]: { name: unknown; distance: number } } {
  const out: { [targetId: string]: { name: unknown; distance: number } } = {};
  const all = unitsOf(env.state);
  const chargerFly = keywordsOf(unitAt(env.state, unitId)).includes('FLY');
  for (const targetId of Object.keys(all)) {
    const t = all[targetId];
    if (get(t, 'owner', 0) == currentPlayer) continue;
    if (!unitOnBoard(t)) continue;
    if (keywordsOf(t).includes('AIRCRAFT') && !chargerFly) continue;
    const range = chargeRangeCheck(env, unitId, targetId);
    if (range.ok) {
      out[targetId] = { name: get(get(t, 'meta', {}), 'name', targetId), distance: range.d };
    }
  }
  return out;
}

/** ChargePhase._get_min_distance_to_any_target (inches, INF when nothing to measure). */
export function minDistanceToAnyTarget(state: State, unitId: string, targetIds: readonly unknown[]): number {
  if (isEmpty(unitAt(state, unitId))) return Infinity;
  let min = Infinity;
  for (const model of chargeUnitModels(unitId, state)) {
    if (!alive(model)) continue;
    for (const tid of targetIds) {
      const target = unitAt(state, str(tid));
      if (isEmpty(target)) continue;
      for (const tm of modelsOf(target)) {
        if (!alive(tm)) continue;
        min = Math.min(min, distIn(model, tm));
      }
    }
  }
  return min;
}

/** ChargePhase._charge_roll_need_text (11e). */
export function chargeRollNeedText(minDistance: number): string {
  return gdFormat('Need %.1f" — a charge target must be within the charge roll (nearest target %.1f" away, 11.04)', [minDistance, minDistance]);
}

/** ChargePhase._direct_charge_cost: straight approach stopping at engagement range ({required, cost} inches). */
export function directChargeCost(env: MoveEnv, model: Dict, targetModel: Dict, hasFly: boolean, keywords: unknown[]): { required: number; cost: number } {
  const a = chargeModelPos(model);
  const b = chargeModelPos(targetModel);
  const edge = distIn(model, targetModel);
  const required = Math.max(0.0, edge - ENGAGEMENT_RANGE_INCHES);
  if (required <= 0.0) return { required: 0.0, cost: 0.0 };
  const dir = sub(b, a);
  if (length(dir) < 0.001) return { required, cost: required };
  const stop = add(a, mulS(normalized(dir), required * PX_PER_INCH));
  const penalty = chargePathTerrainPenalty(env, [a, stop], hasFly, keywords);
  return { required, cost: required + penalty };
}

/** ChargePhase._charge_segment_cost */
function segmentCost(env: MoveEnv, p: V, q: V, hasFly: boolean, keywords: unknown[]): number {
  return dist(p, q) / PX_PER_INCH + chargePathTerrainPenalty(env, [p, q], hasFly, keywords);
}

/** ChargePhase._detour_charge_cost: the cheapest of 24 final positions on the engagement ring around the target model. */
export function detourChargeCost(env: MoveEnv, model: Dict, targetModel: Dict, hasFly: boolean, keywords: unknown[], budgetInches: number): number {
  const a = chargeModelPos(model);
  const b = chargeModelPos(targetModel);
  const edge = distIn(model, targetModel);
  const required = Math.max(0.0, edge - ENGAGEMENT_RANGE_INCHES);
  if (required <= 0.0) return 0.0;
  const centre = dist(a, b);
  const ringPx = Math.max(0.0, centre - required * PX_PER_INCH);
  if (ringPx <= 0.0) return required + chargePathTerrainPenalty(env, [a, b], hasFly, keywords);
  const budgetPx = budgetInches * PX_PER_INCH;
  let best = Infinity;
  const RING_SAMPLES = 24;
  for (let i = 0; i < RING_SAMPLES; i++) {
    const ang = (TAU * i) / RING_SAMPLES;
    const fin = add(b, mulS(vec(Math.cos(ang), Math.sin(ang)), ringPx));
    if (dist(a, fin) > budgetPx + 1.0) continue;
    best = Math.min(best, segmentCost(env, a, fin, hasFly, keywords));
    if (best <= budgetInches) break;
  }
  return best;
}

/**
 * ChargePhase._is_charge_roll_sufficient(unit_id, rolled): some model of the
 * Attached unit can reach engagement range of some declared target model
 * (direct approach, then the detour pass for the 4 closest penalised pairs).
 * `targetIds` is `pending_charges[unit_id].targets`.
 */
export function isChargeRollSufficient(env: MoveEnv, unitId: string, rolled: number, targetIds: readonly unknown[]): boolean {
  const state = env.state;
  if (isEmpty(unitAt(state, unitId))) return false;
  if (targetIds.length === 0) return false;
  const kws = chargeTerrainKeywords(state, unitId);
  const hasFly = kws.includes('FLY');
  const detour: Array<{ model: Dict; target_model: Dict; required: number }> = [];
  for (const model of chargeUnitModels(unitId, state)) {
    if (!alive(model)) continue;
    for (const tid of targetIds) {
      const target = unitAt(state, str(tid));
      if (isEmpty(target)) continue;
      for (const tm of modelsOf(target)) {
        if (!alive(tm)) continue;
        const direct = directChargeCost(env, model, tm, hasFly, kws);
        if (direct.cost <= rolled + MOVEMENT_CAP_EPSILON) return true;
        if (direct.required <= rolled + MOVEMENT_CAP_EPSILON) detour.push({ model, target_model: tm, required: direct.required });
      }
    }
  }
  // StableSort.sort(.., a.required < b.required): JS sort is stable.
  detour.sort((x, y) => (x.required < y.required ? -1 : y.required < x.required ? 1 : 0));
  let tried = 0;
  for (const cand of detour) {
    if (tried >= 4) break;
    tried++;
    const around = detourChargeCost(env, cand.model, cand.target_model, hasFly, kws, rolled);
    env.ctx.logger.info(() => gdFormat('ChargePhase: charge feasibility detour cost %.2f" (roll %d", required %.2f")', [around, rolled, cand.required]));
    if (around <= rolled + MOVEMENT_CAP_EPSILON) return true;
  }
  return false;
}

export interface TargetRequirement {
  required: number;
  cost: number;
  reachable: boolean;
  name: unknown;
}

/** ChargePhase._per_target_charge_requirements */
export function perTargetChargeRequirements(env: MoveEnv, unitId: string, targetIds: readonly unknown[], rolled: number): { [targetId: string]: TargetRequirement } {
  const out: { [targetId: string]: TargetRequirement } = {};
  const state = env.state;
  if (isEmpty(unitAt(state, unitId))) return out;
  const kws = chargeTerrainKeywords(state, unitId);
  const hasFly = kws.includes('FLY');
  for (const tid of targetIds) {
    const target = unitAt(state, str(tid));
    if (isEmpty(target)) continue;
    let bestRequired = Infinity;
    let bestCost = Infinity;
    for (const model of chargeUnitModels(unitId, state)) {
      if (!alive(model)) continue;
      for (const tm of modelsOf(target)) {
        if (!alive(tm)) continue;
        const direct = directChargeCost(env, model, tm, hasFly, kws);
        bestRequired = Math.min(bestRequired, direct.required);
        bestCost = Math.min(bestCost, direct.cost);
        if (direct.cost > direct.required + MOVEMENT_CAP_EPSILON && direct.required <= rolled + MOVEMENT_CAP_EPSILON) {
          bestCost = Math.min(bestCost, detourChargeCost(env, model, tm, hasFly, kws, rolled));
        }
      }
    }
    out[str(tid)] = { required: bestRequired, cost: bestCost, reachable: bestCost <= rolled + MOVEMENT_CAP_EPSILON, name: get(get(target, 'meta', {}), 'name', tid) };
  }
  return out;
}

/** ChargePhase._target_names_array */
export function targetNames(state: State, targetIds: readonly unknown[]): string[] {
  return targetIds.map((t) => unitName(state, str(t)));
}

// ── Heroic Intervention ───────────────────────────────────────────────

/** ChargePhase._hi_group_models: every model of the Attached unit (the unit's own when it leads nobody). */
export function hiGroupModels(state: State, unitId: string): Dict[] {
  const out: Dict[] = [];
  for (const gid of groupIds(unitId, state)) out.push(...modelsOf(unitAt(state, gid)));
  return out;
}

/** ChargePhase._closest_hi_target_11e: the closest enemy unit within max_range (edge to edge), LEAP TO DEFEND: charged this turn only. */
export function closestHiTarget11e(state: State, unitId: string, player: number, maxRange: number, requireCharged: boolean): string {
  const group = hiGroupModels(state, unitId);
  let bestId = '';
  let bestPx = Infinity;
  const rangePx = maxRange * PX_PER_INCH;
  const units = unitsOf(state);
  for (const otherId of Object.keys(units)) {
    const other = units[otherId];
    if (ownerInt(other) === player) continue;
    if (requireCharged && !truthy(get(flagsOf(other), 'charged_this_turn', false))) continue;
    if (!modelsOf(other).some((em) => alive(em) && positioned(em))) continue;
    for (const m of group) {
      if (!alive(m) || !positioned(m)) continue;
      for (const em of modelsOf(other)) {
        if (!alive(em) || !positioned(em)) continue;
        const d = distPx(m, em);
        if (d <= rangePx && d < bestPx) {
          bestPx = d;
          bestId = otherId;
        }
      }
    }
  }
  return bestId;
}

/** ChargePhase._is_heroic_intervention_roll_sufficient (11e: the target must be within the roll, then a model must reach 2"). */
export function isHeroicInterventionRollSufficient(env: MoveEnv, unitId: string, rolled: number, targetIds: readonly unknown[]): boolean {
  const state = env.state;
  if (isEmpty(unitAt(state, unitId))) return false;
  let nearest = Infinity;
  const group = hiGroupModels(state, unitId);
  for (const model of group) {
    if (!alive(model) || !positioned(model)) continue;
    for (const tid of targetIds) {
      for (const tm of modelsOf(unitAt(state, str(tid)))) {
        if (!alive(tm) || !positioned(tm)) continue;
        nearest = Math.min(nearest, distIn(model, tm));
      }
    }
  }
  if (nearest > rolled + MOVEMENT_CAP_EPSILON) {
    env.ctx.logger.info(() => gdFormat('ChargePhase: HI target %.2f" away is beyond the %d" roll — not within the maximum distance (15.11 / 11.04)', [nearest, rolled]));
    return false;
  }
  const kws = chargeTerrainKeywords(state, unitId);
  const hasFly = kws.includes('FLY');
  for (const model of group) {
    if (!alive(model)) continue;
    const mp = chargeModelPos(model);
    for (const tid of targetIds) {
      const target = unitAt(state, str(tid));
      if (isEmpty(target)) continue;
      for (const tm of modelsOf(target)) {
        if (!alive(tm)) continue;
        const d = distIn(model, tm);
        const toClose = d - ENGAGEMENT_RANGE_INCHES;
        const penalty = chargePathTerrainPenalty(env, [mp, chargeModelPos(tm)], hasFly, kws);
        const effective = toClose + penalty;
        if (penalty > 0.0) env.ctx.logger.info(() => gdFormat('ChargePhase: HI model terrain penalty: %.1f" (FLY=%s), effective distance: %.1f"', [penalty, str(hasFly), effective]));
        if (effective <= rolled) return true;
      }
    }
  }
  return false;
}

// ── re-roll source name (OA-23) ───────────────────────────────────────

/** ChargePhase._get_charge_reroll_ability_name: which ability granted the charge re-roll (display only). */
export function chargeRerollAbilityName(ctx: EngineContext, state: State, unitId: string): string {
  for (const entry of uamState(state).active_ability_effects) {
    if (get(entry, 'target_unit_id', '') === unitId) {
      for (const effect of (get(entry, 'effects', []) ?? []) as Dict[]) if (get(effect, 'type', '') === 'reroll_charge') return str(get(entry, 'ability_name', 'ability'));
    }
  }
  // Prey rule: FactionAbilityManager.unit_has_prey_charge_reroll is false at 11e.
  const unit = unitAt(state, unitId);
  const src = ctx.codex.first('charge_reroll_source', { ctx, state }, unit);
  if (typeof src === 'string' && src !== '') return src;
  return 'ability';
}

/**
 * The charge-roll re-roll a unit's abilities grant: EffectPrimitives
 * has_effect_reroll_charge, the Prey rule (10e: false at 11e) and
 * FactionAbilityManager.unit_has_detachment_charge_reroll (11e: a codex
 * charge_reroll_source; the hook covers every registered source).
 */
export function hasAbilityChargeReroll(ctx: EngineContext, state: State, unit: Dict): boolean {
  const env = { ctx, state };
  if (hasEffectRerollCharge(unit, env)) return true;
  const src = ctx.codex.first('charge_reroll_source', env, unit);
  return typeof src === 'string' && src !== '';
}

/** FactionAbilityManager.boarding_ramps_charge_bonus (Rollin' Deff): +1 after disembarking from the WAGON bearing it. */
export function boardingRampsChargeBonus(state: State, unit: Dict): number {
  if (!truthy(get(unit, 'disembarked_this_phase', false))) return 0;
  const fromId = str(get(unit, 'disembarked_from', ''));
  if (fromId === '') return 0;
  const transport = unitAt(state, fromId);
  if (isEmpty(transport)) return 0;
  const toCheck: Dict[] = [transport];
  for (const cid of (get(get(transport, 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[]) {
    const ch = unitAt(state, str(cid));
    if (!isEmpty(ch)) toCheck.push(ch);
  }
  const norm = (s: string): string => s.replaceAll('’', "'");
  for (const u of toCheck) {
    for (const enh of (get(get(u, 'meta', {}), 'enhancements', []) ?? []) as unknown[]) {
      const n = typeof enh === 'string' ? enh : enh !== null && typeof enh === 'object' ? str(get(enh, 'name', '')) : '';
      if (norm(n) === "Boarding Ramps") return 1;
    }
  }
  return 0;
}

/** ChargePhase._unit_has_spiked_ram (OA-50, Trukk). */
export function unitHasSpikedRam(unit: Dict): boolean {
  for (const a of (get(get(unit, 'meta', {}), 'abilities', []) ?? []) as unknown[]) {
    const n = typeof a === 'string' ? a : a !== null && typeof a === 'object' ? str(get(a, 'name', '')) : '';
    if (n === 'Spiked Ram') return true;
  }
  return false;
}
