// The shared reactive_normal_move follow-up executor of MovementPhase.gd
// (session Z4, assigned by the coordinator; Z1 / Y3 told). "Your unit can make
// a normal move of up to X": Ork SCARPER! / WHIRLIGIG EVASION / WHILE THEIR
// BACKS ARE TURNED, Custodes SWIFT AS THE EAGLE, and any other codex row whose
// handler returns {type: "reactive_normal_move", unit_id, max_inches, source, ...}.
//
//   _ork11e_setup_reactive_active_move     MovementPhase.gd:6375-6410 (record: codex/orks/phases/movement.ts)
//   _ork11e_begin_reactive_normal_move     :6416-6438
//   _ork11e_auto_reactive_move             :6444-6504 (search: codex/orks/phases/movement.ts)
//   _ork11e_auto_move_target               :6506-6537 (codex/orks/phases/movement.ts)
//   _ork11e_translation_legal              :6542-6574
//   CONFIRM_UNIT_MOVE reactive tail        :3786-3808
//   RESET_UNIT_MOVE re-setup               :3376-3380
//   _ork11e_followup_gate (reactive half)  :5949-5962
//
// Human decider: the phase pauses (`true`) until the owner's CONFIRM_UNIT_MOVE
// ends the move, which finishes the follow-up (_finish_window_followup). AI
// decider: the unit is translated rigidly now and CONFIRM_UNIT_MOVE's diffs
// are applied and merged into the window answer (_window_sync_diffs).
// GameEventLog lines go through core gameLog (logger line kept byte-identical, plus a
// game_log event); _ork11e_refresh_board_visuals is UI (logged only).

import type { Change } from '../../core/diff.ts';
import type { V } from '../../compat/f32.ts';
import { add, divS, length, vec } from '../../compat/f32.ts';
import { str as gdStr } from '../../compat/format.ts';
import { autoMoveTarget, autoReactiveTranslation, reactiveActiveMove } from '../../codex/orks/phases/movement.ts';
import { finishWindowFollowup } from '../../engine/windows/queue.ts';
import { missionState } from '../../missions/state.ts';
import { pivotValueForUnit } from '../../rules/movement.ts';
import { modelsOverlapPx } from '../setup/placement.ts';
import { getUnit, isUnitDestroyedCheck } from '../base.ts';
import { gameLog } from '../../core/game-log.ts';
import { logPhase, result } from './context.ts';
import type { MCtx } from './context.ts';
import type { ProcessResult } from '../../core/registry.ts';
import {
  MOVEMENT_CAP_EPSILON,
  checkDenseTerrainGate,
  checkEngagementRangeAtPosition,
  distanceInches,
  getModelInUnit,
  isTouchingWithinTolerance,
  modelPos,
  movementTerrainPenaltyMp,
  overlapsWallAt,
  pathCrossesEnemyBases,
  pathCrossesMonsterVehicleBases,
  posDict,
  positionIntersectsTerrain,
  positionOutsideBoardBounds,
  terrainRuleKeywords,
  toV,
  unitHasFly,
} from './geometry.ts';
import { processConfirmUnitMove } from './moves.ts';
import { appendDiceLog, eraseMove, getMove, ml, putMove, setMl } from './local.ts';
import type { Dict } from './local.ts';
import { cloneStructured } from '../../core/structured-clone.ts';

/** Movement actions a reactive normal move is made with (MovementPhase._REACTIVE_MOVE_ACTIONS). */
export const REACTIVE_MOVE_ACTIONS: readonly string[] = [
  'SET_MODEL_DEST',
  'STAGE_MODEL_MOVE',
  'UNDO_LAST_MODEL_MOVE',
  'RESET_UNIT_MOVE',
  'CONFIRM_UNIT_MOVE',
  'APPLY_PIVOT_COST',
  'SET_TAKE_TO_SKIES',
  'LOCK_MOVEMENT_MODE',
];

const isEmptyDict = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'object' && Object.keys(v as object).length === 0);

/** "%.1f" / "%.0f". */
const fmt = (n: number, d: number): string => n.toFixed(d);

/** MovementPhase._ork11e_setup_reactive_active_move(unit_id, max_inches, source). */
export function setupReactiveActiveMove(m: MCtx, unitId: string, maxInches: number, source: string): void {
  const rec = reactiveActiveMove(m.state, unitId, maxInches, source, pivotValueForUnit(getUnit(m.state, unitId)), (mm) => posDict(modelPos(mm)));
  putMove(m.tx, unitId, rec);
}

/** MovementPhase._get_unit_center: the float32 mean of the alive positioned models (null: none). */
export function unitCenter(unit: Dict): V | null {
  const positions: V[] = [];
  for (const model of (unit.models ?? []) as Dict[]) {
    if ((model.alive ?? true) && model.position !== null && model.position !== undefined) positions.push(toV(model.position));
  }
  if (positions.length === 0) return null;
  let c = vec(0, 0);
  for (const p of positions) c = add(c, p);
  return divS(c, positions.length);
}

/** MovementPhase._ork11e_begin_reactive_normal_move(player, followup): true = paused for the human's move. */
export function beginReactiveNormalMove(m: MCtx, player: number, followup: Dict): boolean {
  const unitId = gdStr(followup.unit_id ?? '');
  const cap = Number(followup.max_inches ?? 0.0);
  const source = gdStr(followup.source ?? 'reactive move');
  const unit = getUnit(m.state, unitId);
  if (isEmptyDict(unit) || isUnitDestroyedCheck(unit) || cap <= 0.0) {
    logPhase(m, () => `${source}: no reactive move for ${unitId} (unit gone or 0")`);
    return false;
  }
  const unitName = gdStr(unit.meta?.name ?? unitId);
  const roll = Math.trunc(Number(followup.roll ?? 0));
  appendDiceLog(m.state, m.tx, {
    unit_id: unitId,
    unit_name: unitName,
    type: source,
    roll,
    result: roll > 0 ? `D6 = ${roll} — normal move up to ${roll}"` : `normal move up to ${fmt(cap, 0)}"`,
  });
  if (m.ctx.seats.isAi(player)) {
    const aiDiffs = autoReactiveMove(m, player, unitId, cap, source, followup);
    m.w.run.syncDiffs.push(...aiDiffs);
    return false;
  }
  setMl(m.tx, '_ork11e_reactive_move', { player, unit_id: unitId, max_inches: cap, source });
  setMl(m.tx, '_reactive_move_owner', player);
  setupReactiveActiveMove(m, unitId, cap, source);
  logPhase(m, () => `${source}: Player ${player}'s ${unitId} makes a normal move of up to ${fmt(cap, 1)}" — waiting for the move`);
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_begun', data: { unit_id: unitId, mode: 'NORMAL' } });
  return true;
}

interface Entry {
  uid: string;
  model: Dict;
  pos: V;
}

/**
 * MovementPhase._ork11e_auto_reactive_move: translate the whole (Attached)
 * unit rigidly — away from the enemy that triggered it, or towards the
 * nearest objective the player does not control — until every model's
 * destination passes the normal-move checks. Returns the applied diffs ([] =
 * no legal move; the unit stays where it is).
 */
export function autoReactiveMove(m: MCtx, player: number, unitId: string, cap: number, source: string, followup: Dict): Change[] {
  setMl(m.tx, '_reactive_move_owner', player);
  setupReactiveActiveMove(m, unitId, cap, source);
  const md = getMove(m.state, unitId);
  const entries: Entry[] = [];
  const groupIds = new Set<string>();
  for (const key of Object.keys(md.original_positions ?? {})) {
    const parts = key.split(':');
    const gid = parts[0];
    const mid = parts[parts.length - 1];
    const model = getModelInUnit(m.state, gid, mid);
    const pos = md.original_positions[key];
    if (isEmptyDict(model) || pos === null || pos === undefined) continue;
    entries.push({ uid: gid, model, pos: toV(pos) });
    groupIds.add(gid);
  }
  if (entries.length === 0) {
    eraseMove(m.state, m.tx, unitId);
    setMl(m.tx, '_reactive_move_owner', 0);
    return [];
  }
  let centroid = vec(0, 0);
  for (const e of entries) centroid = add(centroid, e.pos);
  centroid = divS(centroid, entries.length);
  const objectiveControl = (missionState(m.state).objective_control_state ?? {}) as Dict;
  const target = autoMoveTarget(m.state, player, centroid, followup, objectiveControl, unitCenter, isUnitDestroyedCheck);
  const chosen = autoReactiveTranslation(entries, player, cap, followup, target, (v) => translationLegal(m, unitId, md, entries, groupIds, v, cap));
  if (chosen === null) {
    logPhase(m, () => `${source}: AI found no legal normal move for ${unitId} — it stays where it is`);
    eraseMove(m.state, m.tx, unitId);
    setMl(m.tx, '_reactive_move_owner', 0);
    return [];
  }
  const movedIn = length(chosen) / 40.0;
  for (const e of entries) {
    const dest = add(e.pos, chosen);
    const mid = gdStr(e.model.id ?? '');
    md.staged_moves.push({
      model_id: mid,
      model_source_unit_id: e.uid,
      from: posDict(e.pos),
      dest: posDict(dest),
      rotation: e.model.rotation ?? 0.0,
      distance: movedIn,
      total_distance: movedIn,
      crosses_enemy: false,
    });
    md.model_distances[`${e.uid}:${mid}`] = movedIn;
  }
  putMove(m.tx, unitId, md);
  setMl(m.tx, '_ork11e_auto_moving', true);
  const res = processConfirmUnitMove(m, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: unitId, payload: {} });
  setMl(m.tx, '_ork11e_auto_moving', false);
  const diffs = ((res.changes ?? []) as Change[]).slice();
  if (diffs.length > 0) m.tx.apply('window_followup', diffs);
  const name = gdStr(getUnit(m.state, unitId).meta?.name ?? unitId);
  const text = `${source}: ${name} made a normal move of ${fmt(movedIn, 1)}"`;
  gameLog(m.ctx, player, text, () => `[7][INFO] [GameEventLog P${player}] ${text}`);
  logPhase(m, () => `${source}: AI moved ${unitId} ${fmt(movedIn, 1)}" (cap ${fmt(cap, 1)}")`);
  return diffs;
}

/**
 * MovementPhase._ork11e_translation_legal: the normal-move legality of a rigid
 * translation `v` of every model in `entries` (STAGE_MODEL_MOVE's checks
 * minus overlaps inside the moving unit).
 */
export function translationLegal(m: MCtx, unitId: string, md: Dict, entries: readonly Entry[], groupIds: ReadonlySet<string>, v: V, cap: number): boolean {
  const fly = unitHasFly(m.state, unitId);
  const kws = terrainRuleKeywords(m.state, unitId, md);
  const allUnits = (m.state.units ?? {}) as Dict;
  for (const e of entries) {
    const model = e.model;
    const from = e.pos;
    const dest = add(from, v);
    const d = distanceInches(from, dest) + movementTerrainPenaltyMp(m.ctx, m.state, from, dest, unitId, false);
    if (d > cap + MOVEMENT_CAP_EPSILON) return false;
    if (!checkDenseTerrainGate(m.ctx, m.state, unitId, md, from, dest, model).valid) return false;
    if (!checkEngagementRangeAtPosition(m.state, e.uid, gdStr(model.id ?? ''), dest, 'NORMAL').valid) return false;
    if (!fly && pathCrossesEnemyBases(m.ctx, m.state, from, dest, unitId, model)) return false;
    if (!fly && pathCrossesMonsterVehicleBases(m.ctx, m.state, from, dest, unitId, model)) return false;
    if (positionIntersectsTerrain(m.state, dest, model)) return false;
    if (positionOutsideBoardBounds(m.state, dest, model)) return false;
    const atDest = { ...cloneStructured(model), position: posDict(dest) };
    if (overlapsWallAt(m.ctx, m.state, atDest, dest, kws)) return false;
    for (const oid of Object.keys(allUnits)) {
      if (groupIds.has(oid)) continue;
      for (const om of (allUnits[oid]?.models ?? []) as Dict[]) {
        if (!(om.alive ?? true) || om.position === null || om.position === undefined) continue;
        if (modelsOverlapPx(atDest, om) && !isTouchingWithinTolerance(atDest, om)) return false;
      }
    }
  }
  return true;
}

/**
 * The Codex: Orks (11e) reactive-normal-move tail of CONFIRM_UNIT_MOVE
 * (MovementPhase.gd:3786-3808): clear the reactive state and continue the
 * stratagem-window flow the follow-up paused (AI: the caller applies the diffs).
 */
export function confirmOrk11eReactiveMove(m: MCtx, unitId: string, md: Dict, changes: Change[]): ProcessResult {
  setMl(m.tx, '_reactive_move_owner', 0);
  const rmSource = gdStr(md.ork11e_source ?? 'reactive move');
  const rm = (ml(m.state)._ork11e_reactive_move ?? {}) as Dict;
  const rmPlayer = Math.trunc(Number(Object.hasOwn(rm, 'player') ? rm.player : (getUnit(m.state, unitId).owner ?? 0)));
  setMl(m.tx, '_ork11e_reactive_move', {});
  md.completed = true;
  putMove(m.tx, unitId, md);
  let rmMax = 0.0;
  for (const d of Object.values((md.model_distances ?? {}) as Dict)) rmMax = Math.max(rmMax, Number(d));
  logPhase(m, () => `${rmSource}: reactive normal move completed for ${unitId} (${fmt(rmMax, 1)}" of ${fmt(Number(md.move_cap_inches), 1)}")`);
  const autoMoving = !!ml(m.state)._ork11e_auto_moving;
  if (!autoMoving) {
    const name = gdStr(getUnit(m.state, unitId).meta?.name ?? unitId);
    const text = `${rmSource}: ${name} made a normal move of ${fmt(rmMax, 1)}"`;
    gameLog(m.ctx, rmPlayer, text, () => `[7][INFO] [GameEventLog P${rmPlayer}] ${text}`);
  }
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_confirmed', data: { unit_id: unitId, mode: 'NORMAL', models_moved: (md.model_moves ?? []).length } });
  if (autoMoving) return result(true, changes);
  return finishWindowFollowup(m.w, changes);
}

/** RESET_UNIT_MOVE of the reactive follow-up's unit keeps the move available (same cap). */
export function resetKeepsReactiveMove(m: MCtx, unitId: string): void {
  const rm = (ml(m.state)._ork11e_reactive_move ?? {}) as Dict;
  if (gdStr(rm.unit_id ?? '') !== unitId) return;
  setupReactiveActiveMove(m, unitId, Number(rm.max_inches ?? 0.0), gdStr(rm.source ?? ''));
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_begun', data: { unit_id: unitId, mode: 'NORMAL' } });
}

/**
 * The reactive half of MovementPhase._ork11e_followup_gate: while a human
 * reactive normal move owns the phase, only its own actions (from its owner)
 * are accepted. null = no reactive move in progress (or a DEBUG_ action).
 */
export function reactiveMoveGate(state: Dict, action: Dict): { valid: boolean; errors: string[] } | null {
  const t = gdStr(action.type ?? '');
  if (t.startsWith('DEBUG_')) return null;
  const rm = (ml(state)._ork11e_reactive_move ?? {}) as Dict;
  if (isEmptyDict(rm)) return null;
  const rmUid = gdStr(rm.unit_id ?? '');
  const rmOwner = Math.trunc(Number(rm.player ?? 0));
  const src = gdStr(rm.source ?? 'reactive');
  if (REACTIVE_MOVE_ACTIONS.includes(t) && gdStr(action.actor_unit_id ?? '') === rmUid) {
    if (Object.hasOwn(action, 'player') && Math.trunc(Number(action.player ?? 0)) !== rmOwner) {
      return { valid: false, errors: [`Player ${rmOwner} is making this ${src} move, not Player ${Math.trunc(Number(action.player ?? 0))}`] };
    }
    return { valid: true, errors: [] };
  }
  const name = gdStr(getUnit(state, rmUid).meta?.name ?? rmUid);
  return { valid: false, errors: [`Finish ${name}'s ${src} move first`] };
}
