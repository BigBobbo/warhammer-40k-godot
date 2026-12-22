// AIPlayer movement execution (AIPlayer.gd:1646-1793, 2735-2983, 2985-3084) — AI4:
// the decided per-model destinations become STAGE_MODEL_MOVE / CONFIRM_UNIT_MOVE
// (or SET_SCOUT_MODEL_DEST / CONFIRM_SCOUT_MOVE) actions, with Godot's retry
// chain (re-plan at 75 / 50 / 25 % of M, Desperate Escape, REMAIN_STATIONARY).
// The re-plan itself is AIDecisionMaker._compute_movement_toward_target, owned
// by the MOVEMENT plug-in (AI3) and reached through its `helpers`.

import { add, divS, dist, length, mulS, normalized, sub, vec, type V } from '@w40k/engine/compat';
import { Phase } from '@w40k/engine/state';
import { NotPortedError } from '../context.ts';
import { gdFloat, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getUnitCentroid } from '../eval/damage.ts';
import { getObjectives } from '../util.ts';
import { phasePlugin } from '../phases/registry.ts';
import { registerAll } from '../phases/register.ts';
import type { DriverHandle } from './interfaces.ts';

const ACCEPT_FLAG = '_ai_accept_suggestion';

/** The live driver surface movement needs beyond DriverHandle (counters, logs). */
export interface MovementDriver extends DriverHandle {
  bumpActions(): void;
  unitName(unitId: string): string;
  logThinking(player: number, text: string): void;
}

function unitOf(drv: DriverHandle, unitId: string): Dict {
  return (get(get(drv.state, 'units', {}), unitId, {}) as Dict) ?? {};
}

/** AIDecisionMaker.clear_movement_intent(player, unit_id) */
export function clearMovementIntent(drv: DriverHandle, player: number, unitId: string): void {
  drv.c.mem.caches.movementIntents.get(player)?.delete(unitId);
}

function computeMovementTowardTarget(drv: DriverHandle, ...args: unknown[]): Dict {
  registerAll();
  const fn = phasePlugin(Phase.MOVEMENT)?.helpers?.computeMovementTowardTarget as unknown as ((...a: unknown[]) => Dict) | undefined;
  if (fn === undefined) throw new NotPortedError('R (movement / terrain movement / engagement)', 'AIDecisionMaker._compute_movement_toward_target (MOVEMENT plug-in helper, AI3)');
  return fn(drv.c, ...args);
}

/** _get_enemies_for_recompute */
export function enemiesForRecompute(player: number, snapshot: Dict): Dict {
  const out: Dict = {};
  const units = get(snapshot, 'units', {}) as Dict;
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (Math.trunc(gdFloat(get(u, 'owner', 0))) !== player && !truthy(get(u, 'destroyed', false))) out[uid] = u;
  }
  return out;
}

/** _nearest_objective_pos */
function nearestObjectivePos(pos: V, objectives: readonly V[]): V | null {
  let best: V | null = null;
  let bestD = Infinity;
  for (const o of objectives) {
    const d = dist(pos, o);
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return best;
}

/** _get_target_pos_for_unit */
function targetPosForUnit(unit: Dict, snapshot: Dict): V | null {
  const cen = getUnitCentroid(unit);
  if (cen === null) return null;
  const objs = getObjectives(snapshot);
  if (objs.length === 0) return null;
  return nearestObjectivePos(cen, objs);
}

/** _advance_heading_target */
function advanceHeadingTarget(unit: Dict, orig: Dict, moveCapInches: number): V | null {
  if (isEmpty(orig)) return null;
  const oc = getUnitCentroid(unit);
  if (oc === null) return null;
  let sum = vec(0, 0);
  let n = 0;
  for (const mid of Object.keys(orig)) {
    const d = orig[mid];
    if (Array.isArray(d) && d.length >= 2) {
      sum = add(sum, vec(gdFloat(d[0]), gdFloat(d[1])));
      n += 1;
    }
  }
  if (n === 0) return null;
  const heading = sub(divS(sum, n), oc);
  if (length(heading) < 1.0) return null;
  const reach = moveCapInches * 40.0 + 6.0 * 40.0;
  return add(oc, mulS(normalized(heading), reach));
}

/** recompute_destinations_for_cap */
export function recomputeDestinationsForCap(drv: DriverHandle, player: number, unitId: string, unit: Dict, decision: Dict, capInches: number): Dict {
  const snapshot = drv.snapshot();
  const enemies = enemiesForRecompute(player, snapshot);
  const objectives = get(get(snapshot, 'board', {}), 'objectives', []);
  let target = advanceHeadingTarget(unit, get(decision, '_ai_model_destinations', {}) as Dict, capInches);
  if (target === null) target = targetPosForUnit(unit, snapshot);
  return computeMovementTowardTarget(drv, unit, unitId, target, capInches, snapshot, enemies, 0.0, [], objectives);
}

/** _try_stage_and_confirm -> "success" | "staging_failed" | "confirm_failed" */
export function tryStageAndConfirm(drv: MovementDriver, player: number, unitId: string, destinations: Dict, description: string, waypoints: Dict = {}): string {
  let staged = 0;
  let failed = 0;
  for (const mid of Object.keys(destinations)) {
    const dest = destinations[mid];
    if (Object.hasOwn(waypoints, mid)) {
      drv.bumpActions();
      const wr = drv.submit({ type: 'STAGE_MODEL_MOVE', actor_unit_id: unitId, player, payload: { model_id: mid, dest: waypoints[mid], rotation: 0.0 } });
      if (wr.success) drv.c.log(`AIPlayer: [TWO-LEG] ${mid} staged via waypoint ${JSON.stringify(waypoints[mid])}`);
      else drv.c.log(`AIPlayer: [TWO-LEG] waypoint stage failed for ${mid} (${String(wr.errors ?? wr.error ?? '?')}) — trying the straight line`);
    }
    drv.bumpActions();
    const r = drv.submit({ type: 'STAGE_MODEL_MOVE', actor_unit_id: unitId, player, payload: { model_id: mid, dest, rotation: 0.0 } });
    if (r.success) staged += 1;
    else {
      failed += 1;
      const msg = Array.isArray(r.errors) && r.errors.length > 0 ? r.errors[0] : String(r.error ?? 'unknown');
      drv.c.log(`AIPlayer: Failed to stage model ${mid}: ${msg}`);
    }
  }
  if (staged === 0) {
    drv.bumpActions();
    drv.submit({ type: 'RESET_UNIT_MOVE', actor_unit_id: unitId, player });
    return 'staging_failed';
  }
  if (failed > 0) drv.c.log(`AIPlayer: ${failed}/${staged + failed} models failed staging for ${unitId}, confirming partial move`);
  drv.bumpActions();
  const cr = drv.submit({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: unitId, player });
  if (cr.success) {
    drv.c.log(`AIPlayer: Confirmed movement for ${unitId} (${staged} models staged)`);
    void description;
    return 'success';
  }
  drv.c.log(`AIPlayer: Confirm failed for ${unitId}: ${String(cr.error ?? cr.errors ?? '')}, resetting`);
  drv.bumpActions();
  drv.submit({ type: 'RESET_UNIT_MOVE', actor_unit_id: unitId, player });
  return 'confirm_failed';
}

/** _execute_ai_movement(player, decision) */
export function executeAiMovement(drv: MovementDriver, player: number, decision: Dict): boolean {
  const unitId = String(get(decision, 'actor_unit_id', ''));
  const destinations = get(decision, '_ai_model_destinations', {}) as Dict;
  const description = String(get(decision, '_ai_description', 'AI movement'));
  const unitName = drv.unitName(unitId);
  if (unitId === '' || isEmpty(destinations)) {
    drv.c.log('AIPlayer: AI movement called with no unit or destinations');
    return false;
  }
  drv.c.log(`AIPlayer: Executing AI movement for ${unitId} — staging ${Object.keys(destinations).length} models`);
  const moveType = String(get(decision, 'type', 'BEGIN_NORMAL_MOVE'));
  let result = tryStageAndConfirm(drv, player, unitId, destinations, description, get(decision, '_ai_model_waypoints', {}) as Dict);
  if (result === 'success') return true;
  const fresh = structuredClone(unitOf(drv, unitId));
  const moveStat = gdFloat(get(get(get(fresh, 'meta', {}), 'stats', {}), 'move', 6));
  for (const scale of [0.75, 0.5, 0.25]) {
    drv.bumpActions();
    const rebegin = drv.submit({ type: moveType, actor_unit_id: unitId, player });
    if (!rebegin.success) break;
    if (truthy(get(rebegin.result ?? {}, 'awaiting_reroll', false))) {
      drv.bumpActions();
      const dec = drv.submit({ type: 'DECLINE_COMMAND_REROLL', actor_unit_id: unitId, player, _ai_description: `${unitName} keeps its advance roll (movement retry)` });
      if (!dec.success) break;
    } else if (Object.hasOwn(rebegin.result ?? {}, 'stratagem_window_opened')) break;
    const snapshot = drv.snapshot();
    const enemies = enemiesForRecompute(player, snapshot);
    const objs = getObjectives(snapshot);
    let target = advanceHeadingTarget(fresh, destinations, moveStat);
    if (target === null) target = targetPosForUnit(fresh, snapshot);
    const nd = computeMovementTowardTarget(drv, fresh, unitId, target, moveStat * scale, snapshot, enemies, 0.0, [], objs);
    if (isEmpty(nd)) continue;
    result = tryStageAndConfirm(drv, player, unitId, nd, description);
    if (result === 'success') {
      drv.c.log(`AIPlayer: Movement succeeded at recomputed ${Math.round(scale * 100)}% scale for ${unitId}`);
      return true;
    } else if (result !== 'staging_failed') break;
  }
  if (truthy(get(decision, ACCEPT_FLAG, false))) return false;
  if (moveType === 'BEGIN_FALL_BACK') {
    const du = unitOf(drv, unitId);
    const alive = (get(du, 'models', []) as Dict[]).filter((m) => truthy(get(m, 'alive', true))).length;
    drv.logThinking(player, `${unitName}: Ordered Retreat found no clear path — trying Desperate Escape (through enemies, ~${(alive / 3.0).toFixed(1)} of ${alive} models at risk to hazard rolls)`);
    drv.bumpActions();
    const de = drv.submit({ type: 'BEGIN_FALL_BACK', actor_unit_id: unitId, player, payload: { fall_back_mode: 'desperate_escape' } });
    if (de.success && tryStageAndConfirm(drv, player, unitId, destinations, description + ' (Desperate Escape)') === 'success') {
      drv.c.log(`AIPlayer: Desperate Escape fall back succeeded for ${unitId}`);
      return true;
    }
  }
  drv.c.log(`AIPlayer: All movement attempts failed for ${unitId}, remaining stationary`);
  clearMovementIntent(drv, player, unitId);
  drv.bumpActions();
  drv.submit({ type: 'REMAIN_STATIONARY', actor_unit_id: unitId, player, _ai_description: `${unitName} remains stationary (all move attempts failed)` });
  return false;
}

/** _normal_move_cap_raised(unit_id) */
export function normalMoveCapRaised(drv: DriverHandle, unitId: string): boolean {
  if (unitId === '') return false;
  const unit = unitOf(drv, unitId);
  if (Math.trunc(gdFloat(get(get(unit, 'flags', {}), 'ork11e_plus_move', 0))) <= 0) return false;
  const am = get(get(get(drv.state, 'phase_state', {}), 'movement', {}), 'active_moves', {});
  const cap = gdFloat(get(get(am, unitId, {}), 'move_cap_inches', 0.0));
  const m = gdFloat(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 0));
  return m > 0.0 && cap > m + 0.1;
}

/** _execute_pending_advance_move(player, decision, unit_id) */
export function executePendingAdvanceMove(drv: MovementDriver, player: number, decision: Dict, unitId: string): void {
  const am = get(get(get(drv.state, 'phase_state', {}), 'movement', {}), 'active_moves', {});
  const cap = gdFloat(get(get(am, unitId, {}), 'move_cap_inches', 0.0));
  if (cap <= 0) {
    drv.c.log(`AIPlayer: Pending advance for ${unitId} has no move cap — skipping`);
    return;
  }
  const unit = structuredClone(unitOf(drv, unitId));
  const move = gdFloat(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 6));
  let est = move + 2.0;
  if (String(get(decision, 'type', '')) !== 'BEGIN_ADVANCE') est = move;
  if (Math.abs(cap - est) > 0.1) {
    drv.c.log(`AIPlayer: Advance actual cap ${cap.toFixed(1)}" differs from estimate ${est.toFixed(1)}" — recomputing destinations for ${unitId}`);
    const nd = recomputeDestinationsForCap(drv, player, unitId, unit, decision, cap);
    if (isEmpty(nd)) drv.c.log(`AIPlayer: Recomputed destinations empty for ${unitId} with actual cap ${cap.toFixed(1)}" — trying with original destinations`);
    else {
      decision._ai_model_destinations = nd;
      drv.c.log(`AIPlayer: Recomputed ${Object.keys(nd).length} model destinations for ${unitId}`);
    }
  }
  executeAiMovement(drv, player, decision);
}

/** _execute_ai_scout_movement(player, decision) */
export function executeAiScoutMovement(drv: MovementDriver, player: number, decision: Dict): void {
  const unitId = String(get(decision, 'unit_id', ''));
  const destinations = get(decision, '_ai_scout_destinations', {}) as Dict;
  const unitName = drv.unitName(unitId);
  if (unitId === '' || isEmpty(destinations)) {
    drv.c.log('AIPlayer: AI scout movement called with no unit or destinations');
    return;
  }
  let staged = 0;
  let failed = 0;
  const reasons: string[] = [];
  for (const mid of Object.keys(destinations)) {
    const d = destinations[mid] as unknown[];
    drv.bumpActions();
    const r = drv.submit({ type: 'SET_SCOUT_MODEL_DEST', unit_id: unitId, model_id: mid, player, destination: { x: d[0], y: d[1] } });
    if (r.success) staged += 1;
    else {
      failed += 1;
      reasons.push(Array.isArray(r.errors) && r.errors.length > 0 ? String(r.errors[0]) : String(r.error ?? 'unknown'));
    }
  }
  if (staged > 0) {
    drv.bumpActions();
    const cr = drv.submit({ type: 'CONFIRM_SCOUT_MOVE', unit_id: unitId, player });
    if (!cr.success) {
      const em = String(cr.error ?? cr.errors ?? '');
      drv.bumpActions();
      drv.submit({ type: 'SKIP_SCOUT_MOVE', unit_id: unitId, player, _ai_description: `${unitName} scout move skipped (confirm failed: ${em})` });
    } else drv.c.log(`AIPlayer: Confirmed scout movement for ${unitId} (${staged}/${staged + failed} models staged)`);
  } else {
    drv.bumpActions();
    drv.submit({ type: 'SKIP_SCOUT_MOVE', unit_id: unitId, player, _ai_description: `${unitName} scout move skipped (staging failed: ${reasons[0] ?? 'unknown'})` });
  }
}
