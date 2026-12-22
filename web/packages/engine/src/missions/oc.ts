// Objective Control (11e 14.02): one model's OC characteristic, battle-shock of
// the Attached unit, and each player's level of control over an objective
// (autoloads/MissionManager.gd:650-877; AttackSequence.group_battle_shocked,
// scripts/rules/AttackSequence.gd:271-314; RulesEngine.attached_unit_target_id,
// autoloads/RulesEngine.gd:4263-4277).
//
// Codex OC rules are reached only through ctx.codex hooks (no-op until Phase 3):
//   oc_bonus  (sum)  MissionManager.gd:670-678, 701 — CustodesDetachments,
//                    SMDetachmentsB, SMCodexB (inside the "already has OC" gate)
//   oc_bonus_ungated (sum) MissionManager.gd:685 — SWArmyRules11e Curse of the
//                    Wulfen, outside the gate (split off by gen-codex-hooks SPLITS).
//   model_oc  (fold) MissionManager.gd:689-693 — SWAbilities11e, SMAbilitiesB,
//                    SMAbilitiesC, threaded in that order.

import type { EngineContext } from '../engine/context.ts';
import type { HookEnv } from '../codex/hooks.ts';
import { attachedUnitComponentIds } from '../data/loadout/stamping.ts';
import { getModelEffectiveStats } from '../rules/model-stats.ts';
import { UnitStatus } from '../state/schema.ts';
import { arrOf, dictOf, gdIntOf, get, gdStr, hasAliveModel, isAlive, truthy } from './util.ts';
import type { Dict } from './util.ts';
import { modelInRangeOfHosts, objectiveHostAreas11e, objectivePosPx } from './objectiveRange.ts';
import type { HostArea } from './objectiveRange.ts';
import type { TerrainPiece } from '../geometry/terrain.ts';

/** EffectPrimitivesData.FLAG_PLUS_OC (autoloads/EffectPrimitives.gd:240). */
export const FLAG_PLUS_OC = 'effect_plus_oc';
/** OA-46 Da Boss Iz Watchin' et al.: SETS the OC of the models of the flagged unit dict. */
export const FLAG_OC_OVERRIDE = 'effect_oc_override';

export const OC_BONUS_NOTE =
  'SWArmyRules11e.oc_bonus (MissionManager.gd:685) sits OUTSIDE the oc > 0 gate and only when effect_oc_override == 0: it is the oc_bonus_ungated hook (gen-codex-hooks SPLITS).';

/** Everything the mission core needs from the engine context. */
export type MissionCtx = EngineContext;

function env(ctx: MissionCtx, state: Dict): HookEnv {
  return { ctx, state };
}

/**
 * The model's OC characteristic (MissionManager.gd:663-666): meta.stats when
 * the model has no model_type, else RulesEngine.get_model_effective_stats
 * (src/rules/model-stats.ts: the model profile's stats_override merged over
 * meta.stats).
 */
export function getModelOC(unit: Dict, model: Dict): number {
  if (gdStr(get<unknown>(model, 'model_type', '')) === '') return gdIntOf(get(dictOf(get(dictOf(get(unit, 'meta', {})), 'stats', {})), 'objective_control', 0));
  return gdIntOf(get(getModelEffectiveStats(unit, model), 'objective_control', 0));
}

/** MissionManager.model_oc(unit, model): one model's OC (>= 0). `model` = {} gives the statline value. */
export function modelOc(unit: Dict, model: Dict, ctx: MissionCtx, state: Dict): number {
  const flags = dictOf(get(unit, 'flags', {}));
  let oc = gdIntOf(get(flags, FLAG_OC_OVERRIDE, 0));
  if (oc === 0) oc = getModelOC(unit, model);
  if (oc > 0) {
    oc += gdIntOf(get(flags, FLAG_PLUS_OC, 0));
    // Custodes Moritoi Ancients, SM Immovable Conquerors, SM FOR THE EMPEROR!
    oc += gdIntOf(ctx.codex.sum('oc_bonus', env(ctx, state), unit));
  }
  // SW Curse of the Wulfen (MissionManager.gd:684-685): OUTSIDE the oc > 0 gate,
  // only without an OC override (the Wulfen print OC 0; the curse gives them OC).
  if (gdIntOf(get(flags, FLAG_OC_OVERRIDE, 0)) === 0) oc += gdIntOf(ctx.codex.sum('oc_bonus_ungated', env(ctx, state), unit));
  // SW Hunting Hounds, SM Lord of the Pyroclasts, SM Terror Troops / Honour of the Company / Seeker of the Unfound.
  oc = gdIntOf(ctx.codex.fold('model_oc', env(ctx, state), unit, model, oc));
  return Math.max(oc, 0);
}

const OC_EMPTY: Dict = Object.freeze({}) as Dict;
const OC_EMPTY_ARR: readonly unknown[] = Object.freeze([]);
function ocHasOwnKey(d: object): boolean {
  for (const k in d) if (Object.prototype.hasOwnProperty.call(d, k)) return true;
  return false;
}

/** RulesEngine.attached_unit_target_id: the bodyguard heading the Attached unit `unitId` belongs to (itself when none). */
export function attachedUnitTargetId(unitId: string, units: Dict): string {
  // Allocation-free reads (perf, not in Godot): the loop is only reached when `units` is a dict
  // (else `unit` is {} and we returned), where for...in + own filter = Object.keys order; the
  // frozen OC_EMPTY / OC_EMPTY_ARR defaults replace per-call `{}` / `[]` literals that are only read.
  const unit = dictOf(get(units, unitId, OC_EMPTY));
  if (!ocHasOwnKey(unit)) return unitId;
  const back = get<unknown>(unit, 'attached_to', null);
  if (back !== null && back !== undefined && gdStr(back) !== '' && hasAliveModel(get(units, gdStr(back), OC_EMPTY))) return gdStr(back);
  for (const otherId in units) {
    if (!Object.prototype.hasOwnProperty.call(units, otherId) || otherId === unitId) continue;
    const chars = arrOf(get(dictOf(get(dictOf(units[otherId]), 'attachment_data', OC_EMPTY)), 'attached_characters', OC_EMPTY_ARR));
    if (chars.includes(unitId) && hasAliveModel(units[otherId])) return otherId;
  }
  return unitId;
}

/**
 * AttackSequence.group_battle_shocked: a battle_shocked flag on ANY component of
 * the Attached unit `unitId` belongs to shocks all of it (19.01, 01.07). The
 * RulesEngine branch (always taken in the game) is ported.
 */
export function groupBattleShocked(unitId: string, units: Dict): boolean {
  if (truthy(get(dictOf(get(dictOf(get(units, unitId, {})), 'flags', {})), 'battle_shocked', false))) return true;
  const group = attachedUnitComponentIds(attachedUnitTargetId(unitId, units), { units });
  for (const gid of group) {
    if (truthy(get(dictOf(get(dictOf(get(units, gdStr(gid), {})), 'flags', {})), 'battle_shocked', false))) return true;
  }
  return false;
}

/** Per-recompute memo of each unit's per-model OC (MissionManager._oc_memo; a cache, never state). */
export type OcMemo = Map<string, { peak: number; per: number[]; shocked?: boolean }>;

function unitOcMemo(unitId: string, unit: Dict, ctx: MissionCtx, state: Dict, memo: OcMemo): { peak: number; per: number[]; shocked?: boolean } {
  let m = memo.get(unitId);
  if (m === undefined) {
    const models = arrOf(get(unit, 'models', []));
    const per = models.map((model) => (isAlive(model) ? modelOc(unit, dictOf(model), ctx, state) : 0));
    let best = -1;
    models.forEach((model, i) => {
      if (isAlive(model)) best = Math.max(best, per[i]);
    });
    m = { peak: best >= 0 ? best : modelOc(unit, {}, ctx, state), per };
    memo.set(unitId, m);
  }
  return m;
}

/** MissionManager._unit_peak_model_oc: highest model_oc among the alive models (the statline value when none is alive). */
export function unitPeakModelOc(unit: Dict, ctx: MissionCtx, state: Dict): number {
  let best = -1;
  for (const model of arrOf(get(unit, 'models', []))) if (isAlive(model)) best = Math.max(best, modelOc(unit, dictOf(model), ctx, state));
  return best >= 0 ? best : modelOc(unit, {}, ctx, state);
}

/**
 * MissionManager._unit_oc_in_range: the OC this unit dict adds to its owner's
 * level of control over `objective` (14.02 per-model sum of the alive models in
 * range). 0 when the unit has no OC, is battle-shocked (group-aware), undeployed
 * or in Reserves.
 */
export function unitOcInRange(
  unitId: string,
  unit: Dict,
  objective: Dict,
  hosts: readonly HostArea[],
  units: Dict,
  ctx: MissionCtx,
  state: Dict,
  memo?: OcMemo,
): number {
  // Godot's order is: no OC -> 0, battle-shocked -> 0, undeployed / in Reserves -> 0, then the
  // per-model sum over the models in range. Every early exit gives 0, so the cheap tests run
  // first and the model OC (codex hooks: queries, no writes) is computed only for a unit with
  // a model in range — the same value, without the hooks for units nowhere near the marker.
  const status = get<unknown>(unit, 'status', UnitStatus.UNDEPLOYED);
  if (status === UnitStatus.UNDEPLOYED) return 0;
  if (status === UnitStatus.IN_RESERVES) return 0;
  const objPx = objectivePosPx(objective);
  const models = arrOf(get(unit, 'models', []));
  let inRange: number[] | null = null;
  for (let i = 0; i < models.length; i++) {
    const model = dictOf(models[i]);
    if (!isAlive(model)) continue;
    if (get<unknown>(model, 'position', null) === null) continue;
    if (modelInRangeOfHosts(model, objPx, hosts)) (inRange ??= []).push(i);
  }
  if (inRange === null) return 0;
  const m = memo ? unitOcMemo(unitId, unit, ctx, state, memo) : null;
  const ocValue = m ? m.peak : unitPeakModelOc(unit, ctx, state);
  if (ocValue <= 0) return 0;
  // Objective-independent (flags of the Attached group): computed once per recompute when memoised.
  if (m) {
    m.shocked ??= groupBattleShocked(unitId, units);
    if (m.shocked) return 0;
  } else if (groupBattleShocked(unitId, units)) return 0;
  let total = 0;
  for (const i of inRange) total += m ? m.per[i] : modelOc(unit, dictOf(models[i]), ctx, state);
  return total;
}

/** Totals per player as Godot's `{1: int, 2: int}`. */
export interface LevelOfControl {
  1: number;
  2: number;
}

/**
 * MissionManager.get_level_of_control(objective, units): each player's level
 * of control over `objective` (11e: 14.01 host areas apply). Empty `units`
 * reads state.units, as Godot reads GameState.
 */
export function getLevelOfControl(objective: Dict, state: Dict, ctx: MissionCtx, features: readonly TerrainPiece[], units?: Dict, memo?: OcMemo): LevelOfControl {
  let us = units ?? {};
  if (Object.keys(us).length === 0) us = dictOf(get(state, 'units', {}));
  const hosts = objectiveHostAreas11e(objective, features);
  const totals: LevelOfControl = { 1: 0, 2: 0 };
  for (const unitId of Object.keys(us)) {
    const unit = dictOf(us[unitId]);
    const owner = gdIntOf(get(unit, 'owner', 0));
    if (owner !== 1 && owner !== 2) continue;
    totals[owner] += unitOcInRange(unitId, unit, objective, hosts, us, ctx, state, memo);
  }
  return totals;
}
