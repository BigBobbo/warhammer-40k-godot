// Move characteristic and pivot rules (checklist 2.7) — ONE copy:
//   unitMove                MovementPhase.get_unit_movement (MovementPhase.gd:204-268).
//                           MovementController.get_unit_movement (:167-195) is a
//                           UI duplicate of it and is NOT ported (delete it with
//                           the Godot UI); it also differed (no Bionik Workshop,
//                           effect_plus_move, move_bonus_inches, Machine Spirit).
//   pivotValueForUnit       MovementPhase.get_pivot_value_for_unit (:164): 0" at 11e.
//   fightPivotCostForModel  FightPhase._fight_pivot_cost_for_model (:6366)
//   fightBaseMoveCap        FightPhase._fight_base_move_cap (:6399)
//   fightEffectiveMoveCap   FightPhase._fight_effective_move_cap (:6382)
//   fightRotationForKey     FightPhase._fight_rotation_for_key
//   movementDragBudget      RulesEngine.movement_drag_budget (:18415)
// The FightController pivot helpers (_model_can_pivot / _pivot_cost_inches,
// FightController.gd:4096-4120) and MovementController._model_can_pivot are UI
// copies of these and are not ported.
//
// GODOT DEFECT (.llm/godot-defects-copied.md R1): FightPhase charges the 10e
// 2" pivot cost on pile-in / consolidation moves at 11e (no edition gate),
// while the Movement phase rotates for free at 11e (11e has no pivot cost).
// Copied as-is.
//
// Codex call sites: move_bonus_inches (CustodesDetachments :241,
// SWDetachments11e :246, SMDetachmentsA :251; Godot adds each only when > 0 —
// the hook sums them, identical while every implementation returns >= 0),
// move_modifier (OrkAbilities11e + CustodesAbilities :258),
// ignores_move_penalties (SMCodex11e :260), fight_move_cap (CustodesDetachments).

import { truthy } from '../core/queries.ts';
import { godotDefect } from '../engine/defects.ts';
import { str } from '../compat/format.ts';
import type { HookEnv } from '../codex/hooks.ts';

type Dict = { [key: string]: any };

const has = (d: unknown, k: string): boolean => d !== null && typeof d === 'object' && !Array.isArray(d) && Object.hasOwn(d as Dict, k);
const get = (d: unknown, k: string, dflt: unknown): any => (has(d, k) ? (d as Dict)[k] : dflt);
const gdInt = (v: unknown): number => {
  const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
const nameOf = (unit: Dict): string => str(get(get(unit, 'meta', {}), 'name', '?'));

/** FUNGUS-FUEL INJECTION flag (OrkCodexMovement.FLAG_PLUS_MOVE). */
export const FLAG_ORK11E_PLUS_MOVE = 'ork11e_plus_move';

/** MovementPhase.get_unit_movement: the unit's Move for this phase, every modifier applied. */
export function unitMove(env: HookEnv, unit: Dict): number {
  const log = env.ctx.logger;
  let movement = 6.0;
  const stats = get(get(unit, 'meta', {}), 'stats', {});
  if (has(unit, 'meta') && has(unit.meta, 'stats') && has(stats, 'move')) {
    movement = Number(stats.move);
  } else {
    log.warn(`Unit ${str(get(get(unit, 'meta', {}), 'name', 'Unknown'))} missing movement stat, using default: 6`);
  }
  const flags = get(unit, 'flags', {});
  if (get(flags, 'bionik_workshop_bonus', '') === 'move') {
    movement += 1.0;
    log.info(`MovementPhase: Bionik Workshop — movement ${Math.trunc(movement - 1)} → ${Math.trunc(movement)} (+1")`);
  }
  const plusMove = gdInt(get(flags, 'effect_plus_move', 0));
  if (plusMove > 0) {
    const old = movement;
    movement += plusMove;
    log.info(`MovementPhase: effect_plus_move — movement ${Math.trunc(old)} → ${Math.trunc(movement)} (+${plusMove}") for ${nameOf(unit)}`);
  }
  const ffi = gdInt(get(flags, FLAG_ORK11E_PLUS_MOVE, 0));
  if (ffi > 0) {
    movement += ffi;
    log.info(`MovementPhase: FUNGUS-FUEL INJECTION — movement ${Math.trunc(movement - ffi)} → ${Math.trunc(movement)} (+${ffi}") for ${nameOf(unit)}`);
  }
  const bonus = env.ctx.codex.sum('move_bonus_inches', env, unit);
  if (bonus > 0.0) {
    movement += bonus;
    log.info(`MovementPhase: codex move bonus — movement +${bonus.toFixed(0)}" for ${nameOf(unit)}`);
  }
  let o6 = env.ctx.codex.sum('move_modifier', env, unit);
  if (o6 < 0.0 && env.ctx.codex.any('ignores_move_penalties', env, unit)) {
    log.info(`MovementPhase: Might of the Machine Spirit — ignoring a ${o6.toFixed(0)}" M modifier for ${nameOf(unit)}`);
    o6 = 0.0;
  }
  if (o6 !== 0.0) {
    const pre = movement;
    movement = Math.max(0.0, movement + o6);
    log.info(`MovementPhase: [WP-O6] Ork datasheet move modifier ${o6 >= 0 ? '+' : ''}${o6.toFixed(0)}" — movement ${Math.trunc(pre)} → ${Math.trunc(movement)} for ${nameOf(unit)}`);
  }
  return movement;
}

/**
 * 03.01.01: "if different models in the moving unit have different M characteristics, the maximum distance for that move
 * will be different for those models". Inches the models of `part` (a leader) may go further than `unit`'s, or less.
 */
export function ownMoveDifference(env: HookEnv, unit: Dict, part: Dict): number {
  if (unit === part || Object.keys(unit).length === 0 || Object.keys(part).length === 0) return 0.0;
  const own = (u: Dict): number => Number(get(get(get(u, 'meta', {}), 'stats', {}), 'move', 6)) + env.ctx.codex.sum('move_bonus_inches', env, u);
  return own(part) - own(unit);
}

/** MovementPhase.get_pivot_value_for_unit at 11e: rotating is free for every base (the 2" rule is 10e only). */
export function pivotValueForUnit(_unit: Dict): number {
  return 0.0;
}

/**
 * FightPhase._fight_pivot_cost_for_model(unit, model): 2" for a non-round
 * base, or a round base > 32 mm with a flying stem on a VEHICLE; AIRCRAFT 0".
 * GODOT DEFECT R1: applied at 11e too (see the header).
 */
export function fightPivotCostForModel(unit: Dict, model: Dict): number {
  const kw = (get(get(unit, 'meta', {}), 'keywords', []) ?? []) as unknown[];
  if (kw.includes('AIRCRAFT')) return 0.0;
  if (get(model, 'base_type', 'circular') !== 'circular') return 2.0;
  const baseMm = gdInt(get(model, 'base_mm', 32));
  if (baseMm > 32 && truthy(get(model, 'flying_stem', false)) && kw.includes('VEHICLE')) return 2.0;
  return 0.0;
}

/** FightPhase._fight_base_move_cap(unit_id, base): 3" (or the step's base) through the fight_move_cap codex hook. */
export function fightBaseMoveCap(env: HookEnv, unitId: string, base = 3.0): number {
  if (unitId === '') return base;
  return Number(env.ctx.codex.fold('fight_move_cap', env, unitId, base));
}

/** FightPhase._fight_rotation_for_key: the new facing keyed by index or model id (undefined: not rotated). */
export function fightRotationForKey(rotations: Dict, key: unknown): unknown {
  if (has(rotations, key as string)) return rotations[key as string];
  if (has(rotations, str(key))) return rotations[str(key)];
  return undefined;
}

/** FightPhase._fight_effective_move_cap: base cap minus the pivot cost when the action turns the model (> 0.001 rad), floored at 0. */
export function fightEffectiveMoveCap(env: HookEnv, unit: Dict, model: Dict, rotations: Dict, key: unknown, baseCap = 3.0): number {
  let cap = fightBaseMoveCap(env, str(get(unit, 'id', '')), baseCap);
  const newRot = fightRotationForKey(rotations, key);
  if (newRot !== undefined && newRot !== null) {
    const oldRot = Number(get(model, 'rotation', 0.0));
    // GODOT DEFECT R1 fixed: no pivot cost at 11e (03.01: rotating a model does not count towards its move)
    if (godotDefect(env.ctx, 'R1') && Math.abs(Number(newRot) - oldRot) > 0.001) cap -= fightPivotCostForModel(unit, model); // GODOT DEFECT R1
  }
  return Math.max(0.0, cap);
}

/** RulesEngine.ADVANCE_DIE_MAX_INCHES */
export const ADVANCE_DIE_MAX_INCHES = 6.0;

export interface DragBudget {
  move: number;
  advance: number;
  total: number;
}

/** RulesEngine.movement_drag_budget(move_data): the green (move) / yellow (advance) budget of a Movement-phase drag. */
export function movementDragBudget(moveData: Dict): DragBudget {
  const cap = Math.max(0.0, Number(get(moveData, 'move_cap_inches', 0.0)));
  const mode = str(get(moveData, 'mode', ''));
  let moveIn = cap;
  let advanceIn = 0.0;
  if (mode === 'ADVANCE') {
    advanceIn = Math.min(Math.max(Number(get(moveData, 'advance_roll', 0)), 0.0), cap);
    moveIn = cap - advanceIn;
  } else if (mode === 'NORMAL' && !truthy(get(moveData, 'is_reactive_move', false))) {
    advanceIn = ADVANCE_DIE_MAX_INCHES;
  }
  return { move: moveIn, advance: advanceIn, total: moveIn + advanceIn };
}
