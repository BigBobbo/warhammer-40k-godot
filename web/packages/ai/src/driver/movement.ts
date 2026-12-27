// AIPlayer's movement execution (AIPlayer.gd:1646-1793, 2704-2720, 2735-2984):
// turns a BEGIN_NORMAL_MOVE / BEGIN_ADVANCE / BEGIN_FALL_BACK decision with
// `_ai_model_destinations` into STAGE_MODEL_MOVE actions + CONFIRM_UNIT_MOVE,
// with Godot's recovery chain: RESET + re-begin at 75% / 50% / 25% of M
// (recomputed toward the original heading), Desperate Escape for a fall back,
// then REMAIN_STATIONARY. After an Advance roll the destinations are re-planned
// for the real cap when it differs from the M+2" estimate.
//
// The engine is reached only through `io` (route_action + a fresh snapshot),
// so the same code drives the live engine, a sim, or a recorded game.
//
//   _on_unit_move_begun / _execute_pending_advance_move :1646-1696  executePendingAdvanceMove
//   recompute_destinations_for_cap                     :1698       recomputeDestinationsForCap
//   _get_enemies_for_recompute                          :1741       enemiesForRecompute
//   _get_target_pos_for_unit                            :1751       targetPosForUnit
//   _advance_heading_target                             :1761       advanceHeadingTarget
//   success branch of _execute_next_action for moves    :2704-2720  afterMovementBegin
//   _execute_ai_movement                                :2735       executeAiMovement
//   _scale_destinations                                 :2871       scaleDestinations
//   _try_stage_and_confirm                              :2883       tryStageAndConfirm
// Not ported: _show_ai_movement_paths (UI; its AI-RNG node-name draw was removed
// from Godot before the bundles were recorded, plan §10.2a).

import { godotDefect } from '@w40k/engine/engine';
import { add, dist, divS, gdFormat, mulS, normalized, length, str, sub, vec, type V } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, has, isEmpty, type Dict } from '../gd.ts';
import { getObjectives, PIXELS_PER_INCH } from '../util.ts';
import { getUnitCentroid } from '../eval/damage.ts';
import { clearMovementIntent } from '../eval/turn-plan.ts';
import type { DmCall } from './decision-maker.ts';
import { nearestObjectivePos } from '../eval/shoot-range.ts';
import { computeMovementTowardTarget } from '../move/compute.ts';
import { routeTargetOf } from '../move/route.ts';
import { attachMoveWaypoints } from '../decide.ts';

/**
 * The counter / skip-list resets of AIPlayer._on_phase_changed (:1074-1088):
 * the phase action counter and the failed deploy / reinforcement / transport /
 * disembark lists start empty in every phase. (The thinking / signal wiring of
 * that handler is UI and driver-loop plumbing.)
 */
export function onPhaseChangedResets(m: AiContext['mem']): void {
  m.driver.currentPhaseActions = 0;
  m.driver.failedDeployUnitIds.length = 0;
  m.driver.failedReinforcementUnitIds.length = 0;
  m.driver.failedTransportIds.length = 0;
  m.caches.failedDisembarkUnitIds.length = 0;
}

/** NetworkIntegration.route_action result as the driver reads it. */
export interface RouteResult {
  success: boolean;
  error?: unknown;
  errors?: unknown;
  awaiting_reroll?: boolean;
  stratagem_window_opened?: unknown;
}

export interface MoveDriverIo {
  /** NetworkIntegration.route_action(action) */
  submit(action: Dict): RouteResult;
  /** GameState.create_snapshot(false) of the CURRENT state */
  snapshot(): Dict;
  /** AIPlayer._dm(player) (AB-SEAT, src/driver/decision-maker.ts); absent: the current decision maker. */
  dm?(player: number): DmCall;
}

/** AIPlayer.ACCEPT_FLAG */
export const ACCEPT_FLAG = '_accepted_suggestion';

type Dests = Dict;

/** _get_enemies_for_recompute: every unit not owned by `player` and not destroyed (snapshot order). */
export function enemiesForRecompute(_c: AiContext, player: number, snapshot: Dict): Dict {
  const out: Dict = {};
  const units = get(snapshot, 'units', {}) as Dict;
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    if (gdInt(get(u, 'owner', 0)) !== player && !get(u, 'destroyed', false)) out[uid] = u;
  }
  return out;
}

/** _get_target_pos_for_unit: nearest objective to the unit's centroid. */
export function targetPosForUnit(c: AiContext, unit: Dict, snapshot: Dict): V | null {
  const centroid = getUnitCentroid(unit);
  if (centroid === null) return null;
  const objs = getObjectives(snapshot);
  if (objs.length === 0) return null;
  return nearestObjectivePos(c, centroid, objs);
}

/** _advance_heading_target: a point well past the cap along the pre-roll destinations' heading. */
export function advanceHeadingTarget(_c: AiContext, unit: Dict, origDests: Dict, moveCapInches: number): V | null {
  if (isEmpty(origDests)) return null;
  const origin = getUnitCentroid(unit);
  if (origin === null) return null;
  let sum = vec(0, 0);
  let counted = 0;
  for (const mid of Object.keys(origDests)) {
    const d = origDests[mid];
    if (Array.isArray(d) && d.length >= 2) {
      sum = add(sum, vec(gdFloat(d[0]), gdFloat(d[1])));
      counted += 1;
    }
  }
  if (counted === 0) return null;
  const heading = sub(divS(sum, counted), origin);
  if (length(heading) < 1.0) return null;
  // Measurement.inches_to_px(x) = x * 40.0 (double).
  const reachPx = moveCapInches * PIXELS_PER_INCH + 6.0 * PIXELS_PER_INCH;
  return add(origin, mulS(normalized(heading), reachPx));
}

/** recompute_destinations_for_cap */
export function recomputeDestinationsForCap(c: AiContext, player: number, unitId: string, unit: Dict, decision: Dict, moveCapInches: number, snapshot: Dict): Dests {
  const enemies = enemiesForRecompute(c, player, snapshot);
  const objectives = get(get(snapshot, 'board', {}), 'objectives', []) as unknown[];
  let target = advanceHeadingTarget(c, unit, get(decision, '_ai_model_destinations', {}) as Dict, moveCapInches);
  target = routeTargetOf(c, unitId) ?? target; // GODOT DEFECT AI5-ROUTE: the way round a ruin is not a heading
  if (target === null) target = targetPosForUnit(c, unit, snapshot);
  // GODOT: `objectives` here is the raw board array (dicts), passed where the planner expects positions.
  return computeMovementTowardTarget(c, unit, unitId, target, moveCapInches, snapshot, enemies, 0.0, [], objectives as V[]);
}

/**
 * _execute_next_action's success branch for a move decision (:2704-2720).
 * `beginResult` is route_action's answer to the BEGIN_* action.
 */
export function afterMovementBegin(c: AiContext, player: number, decision: Dict, beginResult: RouteResult, io: MoveDriverIo, moveCapOf: (unitId: string) => number): void {
  const type = str(get(decision, 'type', ''));
  if (!['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK'].includes(type) || !has(decision, '_ai_model_destinations')) return;
  const unitId = str(get(decision, 'actor_unit_id', ''));
  if (get(beginResult, 'awaiting_reroll', false) || has(beginResult, 'stratagem_window_opened')) {
    c.log(`AIPlayer: ${type} for ${unitId} paused (${has(beginResult, 'stratagem_window_opened') ? 'stratagem window' : 'awaiting reroll'}) — deferring movement staging`);
    c.mem.driver.pendingAdvanceMoves.set(unitId, { decision, player });
    return;
  }
  if (type === 'BEGIN_NORMAL_MOVE' && normalMoveCapRaised(c, unitId, io, moveCapOf)) {
    executePendingAdvanceMove(c, player, decision, unitId, io, moveCapOf(unitId));
    return;
  }
  // GODOT DEFECT AI3-ADV-CAP (copied): an Advance whose roll resolved at once (no re-roll pause)
  // stages the destinations planned for M+2", whatever was rolled; a low roll is refused
  // ("would exceed movement cap") and the retries shrink the move to a fraction of M.
  // Fixed: re-plan for the rolled cap, as the deferred (re-roll / window) path does.
  if (type === 'BEGIN_ADVANCE' && !godotDefect(c.engine, 'AI3-ADV-CAP')) {
    executePendingAdvanceMove(c, player, decision, unitId, io, moveCapOf(unitId));
    return;
  }
  executeAiMovement(c, player, decision, io);
}

/** _normal_move_cap_raised: FUNGUS-FUEL INJECTION (ork11e_plus_move) raised the cap above M. */
function normalMoveCapRaised(_c: AiContext, unitId: string, io: MoveDriverIo, moveCapOf: (unitId: string) => number): boolean {
  if (unitId === '') return false;
  const unit = get(get(io.snapshot(), 'units', {}), unitId, {}) as Dict;
  if (gdInt(get(get(unit, 'flags', {}), 'ork11e_plus_move', 0)) <= 0) return false;
  const cap = moveCapOf(unitId);
  const m = gdFloat(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 0));
  return m > 0.0 && cap > m + 0.1;
}

/**
 * _on_unit_move_begun -> _execute_pending_advance_move: the move now exists
 * (the Advance roll / window was answered). Re-plan for the real cap when it
 * differs from the planned M+2" (or M), then execute.
 */
export function onUnitMoveBegun(c: AiContext, unitId: string, io: MoveDriverIo, moveCapOf: (unitId: string) => number): boolean {
  const pending = c.mem.driver.pendingAdvanceMoves.get(unitId);
  if (pending === undefined) return false;
  c.mem.driver.pendingAdvanceMoves.delete(unitId);
  c.log(`AIPlayer: Advance roll resolved for ${unitId} — executing pending movement`);
  executePendingAdvanceMove(c, gdInt(get(pending, 'player', 0)), get(pending, 'decision', {}) as Dict, unitId, io, moveCapOf(unitId));
  return true;
}

/** _execute_pending_advance_move (actualMoveCap = the phase's active_moves[unit].move_cap_inches). */
export function executePendingAdvanceMove(c: AiContext, player: number, decision: Dict, unitId: string, io: MoveDriverIo, actualMoveCap: number): void {
  if (actualMoveCap <= 0) {
    c.log(`AIPlayer: Pending advance for ${unitId} has no move cap — skipping`);
    return;
  }
  const snapshot = io.snapshot();
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
  const moveInches = gdFloat(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 6));
  let estimated = moveInches + 2.0;
  if (str(get(decision, 'type', '')) !== 'BEGIN_ADVANCE') estimated = moveInches;
  if (Math.abs(actualMoveCap - estimated) > 0.1) {
    c.log(gdFormat('AIPlayer: Advance actual cap %.1f" differs from estimate %.1f" — recomputing destinations for %s', [actualMoveCap, estimated, unitId]));
    const nd = recomputeDestinationsForCap(c, player, unitId, unit, decision, actualMoveCap, snapshot);
    if (isEmpty(nd)) {
      c.log(gdFormat('AIPlayer: Recomputed destinations empty for %s with actual cap %.1f" — trying with original destinations', [unitId, actualMoveCap]));
    } else {
      decision._ai_model_destinations = nd;
      c.log(gdFormat('AIPlayer: Recomputed %d model destinations for %s', [Object.keys(nd).length, unitId]));
      // GODOT DEFECT AI3-REPLAN-WAYPOINTS (copied): Godot replaces the destinations only (AIPlayer.gd:1688-1693), so a
      // re-plan that doglegs round a solid feature (TWO-LEG) is staged as a straight line through it (13.06 refused)
      // and an old plan's waypoints stay with the new destinations. Fixed: the re-plan's own waypoints go with it.
      if (!godotDefect(c.engine, 'AI3-REPLAN-WAYPOINTS')) decision._ai_model_waypoints = replanWaypoints(c, unitId, nd);
    }
  }
  executeAiMovement(c, player, decision, io);
}

/** AI3-REPLAN-WAYPOINTS (fixed): the TWO-LEG waypoints computeMovementTowardTarget logged for these destinations. */
function replanWaypoints(c: AiContext, unitId: string, dests: Dict): Dict {
  const r: Dict = { actor_unit_id: unitId, _ai_model_destinations: dests };
  attachMoveWaypoints(c, r);
  return (get(r, '_ai_model_waypoints', {}) as Dict);
}

/** _execute_ai_movement */
export function executeAiMovement(c: AiContext, player: number, decision: Dict, io: MoveDriverIo): boolean {
  const drv = c.mem.driver;
  const unitId = str(get(decision, 'actor_unit_id', ''));
  const destinations = get(decision, '_ai_model_destinations', {}) as Dests;
  const description = str(get(decision, '_ai_description', 'AI movement'));
  const snap0 = io.snapshot();
  const unitData = get(get(snap0, 'units', {}), unitId, {}) as Dict;
  const unitName = str(get(get(unitData, 'meta', {}), 'name', unitId));
  if (unitId === '' || isEmpty(destinations)) {
    c.log('AIPlayer: AI movement called with no unit or destinations');
    return false;
  }
  c.log(`AIPlayer: Executing AI movement for ${unitId} — staging ${Object.keys(destinations).length} models`);
  const origin = new Map<string, V>();
  for (const model of get(unitData, 'models', []) as Dict[]) {
    const mid = str(get(model, 'id', ''));
    if (has(destinations, mid) && get(model, 'alive', true)) {
      const pos = get(model, 'position', null);
      if (pos !== null && typeof pos === 'object') origin.set(mid, vec(gdFloat(get(pos, 'x', 0)), gdFloat(get(pos, 'y', 0))));
    }
  }
  // GODOT DEFECT AI3-MOVE-DEAD (copied): the unit can be destroyed by its own move (a battle-shocked
  // Fall Back's Desperate Escape tests at BEGIN); Godot still re-begins it, tries Desperate Escape and
  // REMAIN_STATIONARY, and the engine refuses each ("unit not on the battlefield").
  // Fixed: a destroyed unit stops here.
  const destroyedFix = !godotDefect(c.engine, 'AI3-MOVE-DEAD');
  const destroyed = (unit?: Dict): boolean => {
    if (!destroyedFix) return false;
    for (const m of get(unit ?? get(get(io.snapshot(), 'units', {}), unitId, {}), 'models', []) as Dict[]) if (get(m, 'alive', true)) return false;
    c.log(`AIPlayer: ${unitId} was destroyed during its move — no further movement attempts`);
    const dmc = io.dm?.(player);
    if (dmc === undefined) clearMovementIntent(c, player, unitId);
    else dmc.dm.clearMovementIntent(dmc.c, player, unitId);
    return true;
  };
  if (destroyed(unitData)) return false;
  const moveType = str(get(decision, 'type', 'BEGIN_NORMAL_MOVE'));
  let result = tryStageAndConfirm(c, player, unitId, destinations, description, origin, unitName, get(decision, '_ai_model_waypoints', {}) as Dict, io);
  if (result === 'success') return true;

  if (destroyed()) return false;

  // Held across the re-begin submits below (Godot reads its snapshot copy): copy the unit (driver snapshots may be live views).
  const unitFresh = structuredClone(get(get(io.snapshot(), 'units', {}), unitId, {})) as Dict;
  const moveStat = gdFloat(get(get(get(unitFresh, 'meta', {}), 'stats', {}), 'move', 6));
  for (const scale of [0.75, 0.5, 0.25]) {
    drv.currentPhaseActions += 1;
    const rebegin = io.submit({ type: moveType, actor_unit_id: unitId, player });
    if (!rebegin.success) break;
    if (get(rebegin, 'awaiting_reroll', false)) {
      // GODOT DEFECT AI4-REROLL-DOUBLE (copied): the re-begin's command_reroll_opportunity has
      // already queued the reactive handler's deferred answer; this synchronous decline answers
      // first, so the deferred one is refused later ("Not awaiting a Command Re-roll decision").
      drv.currentPhaseActions += 1;
      const declined = io.submit({ type: 'DECLINE_COMMAND_REROLL', actor_unit_id: unitId, player, _ai_description: `${unitName} keeps its advance roll (movement retry)` });
      if (!declined.success) break;
    } else if (has(rebegin, 'stratagem_window_opened')) break;
    const snapshot = io.snapshot();
    const enemies = enemiesForRecompute(c, player, snapshot);
    const objs = getObjectives(snapshot);
    // GODOT: heading from unit_fresh (positions before this phase's move), same as the pending-advance recompute.
    let target = advanceHeadingTarget(c, unitFresh, get(decision, '_ai_model_destinations', {}) as Dict, moveStat);
    if (target === null) target = targetPosForUnit(c, unitFresh, snapshot);
    const scaled = moveStat * scale;
    const nd = computeMovementTowardTarget(c, unitFresh, unitId, target, scaled, snapshot, enemies, 0.0, [], objs);
    if (isEmpty(nd)) continue;
    // GODOT DEFECT AI3-REPLAN-WAYPOINTS (copied): the retry stages straight lines only; fixed: with the retry's waypoints.
    const ndWps = godotDefect(c.engine, 'AI3-REPLAN-WAYPOINTS') ? {} : replanWaypoints(c, unitId, nd);
    result = tryStageAndConfirm(c, player, unitId, nd, description, origin, unitName, ndWps, io);
    if (result === 'success') {
      c.log(gdFormat('AIPlayer: Movement succeeded at recomputed %.0f%% scale for %s', [scale * 100, unitId]));
      return true;
    } else if (result !== 'staging_failed') break;
    if (destroyed()) return false;
  }
  if (destroyed()) return false;
  if (get(decision, ACCEPT_FLAG, false)) {
    c.log(`AIPlayer: ACCEPT-SUGGESTION movement for ${unitId} could not be staged — leaving it for the player`);
    return false;
  }
  if (moveType === 'BEGIN_FALL_BACK') {
    const deUnit = get(get(io.snapshot(), 'units', {}), unitId, {}) as Dict;
    let alive = 0;
    for (const m of get(deUnit, 'models', []) as Dict[]) if (get(m, 'alive', true)) alive += 1;
    c.log(gdFormat('%s: Ordered Retreat found no clear path — trying Desperate Escape (through enemies, ~%.1f of %d models at risk to hazard rolls)', [unitName, alive / 3.0, alive]));
    drv.currentPhaseActions += 1;
    const de = io.submit({ type: 'BEGIN_FALL_BACK', actor_unit_id: unitId, player, payload: { fall_back_mode: 'desperate_escape' } });
    if (de.success) {
      const r = tryStageAndConfirm(c, player, unitId, destinations, description + ' (Desperate Escape)', origin, unitName, {}, io);
      if (r === 'success') {
        c.log(`AIPlayer: Desperate Escape fall back succeeded for ${unitId}`);
        return true;
      }
    }
  }
  c.log(`AIPlayer: All movement attempts failed for ${unitId}, remaining stationary`);
  const dmc = io.dm?.(player);
  if (dmc === undefined) clearMovementIntent(c, player, unitId);
  else dmc.dm.clearMovementIntent(dmc.c, player, unitId);
  drv.currentPhaseActions += 1;
  io.submit({ type: 'REMAIN_STATIONARY', actor_unit_id: unitId, player, _ai_description: `${unitName} remains stationary (all move attempts failed)` });
  return false;
}

/** _scale_destinations */
export function scaleDestinations(_c: AiContext, destinations: Dests, origin: ReadonlyMap<string, V>, scale: number): Dests {
  const out: Dests = {};
  for (const mid of Object.keys(destinations)) {
    const dest = destinations[mid] as number[];
    const o = origin.get(mid);
    if (o !== undefined) {
      const delta = mulS(vec(dest[0] - o.x, dest[1] - o.y), scale);
      out[mid] = [o.x + delta.x, o.y + delta.y];
    } else out[mid] = dest;
  }
  return out;
}

/** _try_stage_and_confirm -> 'success' | 'staging_failed' | 'confirm_failed' */
export function tryStageAndConfirm(c: AiContext, player: number, unitId: string, destinations: Dests, description: string,
  _origin: ReadonlyMap<string, V>, _unitName: string, waypoints: Dict, io: MoveDriverIo): string {
  const drv = c.mem.driver;
  let staged = 0;
  let failed = 0;
  for (const mid of Object.keys(destinations)) {
    const dest = destinations[mid];
    if (has(waypoints, mid)) {
      drv.currentPhaseActions += 1;
      const wp = io.submit({ type: 'STAGE_MODEL_MOVE', actor_unit_id: unitId, player, payload: { model_id: mid, dest: waypoints[mid], rotation: 0.0 } });
      if (wp.success) c.log(`AIPlayer: [TWO-LEG] ${mid} staged via waypoint ${str(waypoints[mid])}`);
      else c.log(`AIPlayer: [TWO-LEG] waypoint stage failed for ${mid} (${str(get(wp, 'errors', get(wp, 'error', '?')))}) — trying the straight line`);
    }
    drv.currentPhaseActions += 1;
    const r = io.submit({ type: 'STAGE_MODEL_MOVE', actor_unit_id: unitId, player, payload: { model_id: mid, dest, rotation: 0.0 } });
    if (r.success) staged += 1;
    else {
      failed += 1;
      const errs = get(r, 'errors', []);
      const msg = Array.isArray(errs) && errs.length > 0 ? str(errs[0]) : str(get(r, 'error', 'unknown'));
      c.log(`AIPlayer: Failed to stage model ${mid}: ${msg}`);
    }
  }
  if (staged === 0) {
    drv.currentPhaseActions += 1;
    io.submit({ type: 'RESET_UNIT_MOVE', actor_unit_id: unitId, player });
    return 'staging_failed';
  }
  if (failed > 0) c.log(`AIPlayer: ${failed}/${staged + failed} models failed staging for ${unitId}, confirming partial move`);
  drv.currentPhaseActions += 1;
  const conf = io.submit({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: unitId, player });
  if (conf.success) {
    c.log(`AIPlayer: Confirmed movement for ${unitId} (${staged} models staged)`);
    drv.actionLog.push({ phase: gdInt(get(get(io.snapshot(), 'meta', {}), 'phase', 0)), action_type: 'CONFIRM_UNIT_MOVE', description: `${description} (moved ${staged} models)`, player });
    return 'success';
  }
  c.log(`AIPlayer: Confirm failed for ${unitId}: ${str(get(conf, 'error', get(conf, 'errors', '')))}, resetting`);
  drv.currentPhaseActions += 1;
  io.submit({ type: 'RESET_UNIT_MOVE', actor_unit_id: unitId, player });
  return 'confirm_failed';
}

// dist kept for parity helpers that compare origin->dest in callers.
export { dist };
