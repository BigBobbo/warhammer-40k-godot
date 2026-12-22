// AIDecisionMaker.decide(phase, snapshot, available_actions, player)
// (AIDecisionMaker.gd:3289-3475): profile rule context, per-decision buffer
// resets, phase-keyed cache invalidation (order of calls matters: it is keyed
// on the phase argument), the phase dispatch, and the hand-off of thinking
// steps / decision records / board-link context on the result.
//
// Built-in deciders: FORMATIONS, DEPLOYMENT, REDEPLOYMENT, SCOUT, ROLL_OFF,
// FIRST_TURN_ROLLOFF. COMMAND..SCORING (MOVEMENT: phases/movement.ts, AI3) go through the per-phase plug-in
// registry (src/phases/registry.ts, src/driver/interfaces.ts); a phase with
// no registered plug-in throws AiNotPortedError naming its owner.

import { dist, gdFormat, str, vec } from '@w40k/engine/compat';
import { Phase } from '@w40k/engine/state';
import type { AiContext } from './context.ts';
import type { AiMemory } from './memory.ts';
import { logf } from './memory.ts';
import { evaluateRules, type RuleContext } from './params.ts';
import { gdFloat, gdInt, get, has, isEmpty, type Dict } from './gd.ts';
import { getRoundStrategyModifiers, getArmyStrategyModifiers } from './eval/strategy.ts';
import { unitHasModelInControlRange } from './eval/objectives.ts';
import { getUnitCentroid } from './eval/damage.ts';
import { decideDeployment, decideRedeployment } from './phases/deployment.ts';
import { decideFirstTurnRollOff, decideRollOff } from './phases/rolloff.ts';
import { decideScout } from './phases/scout.ts';
import { decideFormations } from './phases/formations.ts';
import { PIXELS_PER_INCH, getEnemyUnits, getObjectives, isMeleeFocusedUnit } from './util.ts';
import { phasePlugin } from './phases/registry.ts';
import { PHASE_OWNERS, registerAll } from './phases/register.ts';
import { AiNotPortedError } from './errors.ts';
import { cloneStructured } from '@w40k/engine/core';

export { AiNotPortedError };

const PHASE_RULE_NAMES = new Map<number, string>([
  [Phase.FORMATIONS, 'FORMATIONS'],
  [Phase.DEPLOYMENT, 'DEPLOYMENT'],
  [Phase.SCOUT, 'SCOUT'],
  [Phase.COMMAND, 'COMMAND'],
  [Phase.MOVEMENT, 'MOVEMENT'],
  [Phase.SHOOTING, 'SHOOTING'],
  [Phase.CHARGE, 'CHARGE'],
  [Phase.FIGHT, 'FIGHT'],
  [Phase.SCORING, 'SCORING'],
]);

/** _get_vp_diff */
export function getVpDiff(snapshot: Dict, player: number): number {
  const players = get(snapshot, 'players', {});
  let p1 = 0, p2 = 0;
  if (players !== null && typeof players === 'object' && (has(players, '1') || has(players, '2'))) {
    p1 = gdInt(get(get(players, '1', {}), 'vp', 0));
    p2 = gdInt(get(get(players, '2', {}), 'vp', 0));
  } else {
    const meta = get(snapshot, 'meta', {});
    p1 = gdInt(get(meta, 'player1_vp', 0));
    p2 = gdInt(get(meta, 'player2_vp', 0));
  }
  return player === 1 ? p1 - p2 : p2 - p1;
}

/** _get_units_remaining_pct (reads unit.player / unit.alive / unit.destroyed, as Godot does). */
export function getUnitsRemainingPct(snapshot: Dict, player: number): number {
  const units = get(snapshot, 'units', {}) as Dict;
  let total = 0, alive = 0;
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (get(u, 'player', 0) === player) {
      total += 1;
      if (get(u, 'alive', true) && !get(u, 'destroyed', false)) alive += 1;
    }
  }
  if (total === 0) return 100.0;
  return (alive / total) * 100.0;
}

/** _get_nearest_enemy_for_charge: nearest enemy by centroid distance + terrain charge penalty. */
export function getNearestEnemyForCharge(c: AiContext, unit: Dict, enemies: Dict): Dict {
  const centroid = getUnitCentroid(unit);
  if (centroid === null) return {};
  const kw = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  const hasFly = kw.includes('FLY');
  let bestEff = Infinity, bestRaw = Infinity, bestId = '';
  let bestUnit: Dict = {};
  let bestCentroid = null as ReturnType<typeof getUnitCentroid>;
  for (const eid of Object.keys(enemies)) {
    const enemy = enemies[eid] as Dict;
    const ec = getUnitCentroid(enemy);
    if (ec === null) continue;
    const raw = dist(centroid, ec);
    const eff = raw / PIXELS_PER_INCH + c.terrain.calculateChargeTerrainPenalty(centroid, ec, hasFly, kw);
    if (eff < bestEff) {
      bestEff = eff;
      bestRaw = raw;
      bestId = eid;
      bestUnit = enemy;
      bestCentroid = ec;
    }
  }
  if (bestId === '') return {};
  return { enemy_id: bestId, enemy_unit: bestUnit, distance_inches: bestRaw / PIXELS_PER_INCH, effective_distance_inches: bestEff, centroid: bestCentroid };
}

/** _attach_move_waypoints: give a move decision the waypoints its destinations were planned with. */
export function attachMoveWaypoints(c: AiContext, result: Dict): void {
  const log = c.mem.persist.moveWaypointLog;
  if (isEmpty(result) || log.size === 0) return;
  const dests = get(result, '_ai_model_destinations', null);
  const uid = str(get(result, 'actor_unit_id', ''));
  if (dests === null || typeof dests !== 'object' || Array.isArray(dests) || !log.has(uid)) return;
  const wps: Dict = {};
  for (const e of log.get(uid) as Dict[]) {
    const mid = str(e.model_id);
    if (!has(dests, mid)) continue;
    const p = (dests as Dict)[mid];
    const to = Array.isArray(p) ? vec(gdFloat(p[0]), gdFloat(p[1])) : vec(gdFloat(get(p, 'x', 0)), gdFloat(get(p, 'y', 0)));
    const ed = e.dest as { x: number; y: number };
    if (dist(to, ed) < 0.5) {
      const wp = e.wp as { x: number; y: number };
      wps[mid] = [wp.x, wp.y];
    }
  }
  if (Object.keys(wps).length > 0) result._ai_model_waypoints = wps;
}

/**
 * The phase-keyed cache invalidation decide() runs before dispatching
 * (AIDecisionMaker.gd:3362-3431). Exported because Godot runs it on EVERY
 * decide() call, including phases whose deciders other sessions port: a
 * harness that only decides some phases calls this at every phase entry so
 * the per-phase / per-round caches age exactly as in Godot.
 */
export function invalidatePhaseCaches(m: AiMemory, phase: number, snapshot: Dict, player: number): void {
  const caches = m.caches;
  const currentRound = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
  if (phase !== Phase.SHOOTING) {
    if (caches.focusFirePlanBuilt) {
      caches.focusFirePlanBuilt = false;
      caches.focusFirePlan.clear();
    }
    caches.grenadeEvaluated = false;
    caches.focusFirePlanLogged = false;
  }
  if (phase !== Phase.FIGHT) {
    if (caches.fightOrderPlanBuilt.size > 0) {
      caches.fightOrderPlanBuilt.clear();
      caches.fightOrderPlan.clear();
    }
    caches.fightOrderLogged = false;
    caches.fightAttackRetryCount.clear();
  }
  if (phase === Phase.CHARGE) {
    if (caches.chargeCoordinationRound !== currentRound) {
      caches.chargeCoordination.clear();
      caches.chargeCoordinationRound = currentRound;
    }
  } else if (caches.chargeCoordination.size > 0) {
    caches.chargeCoordination.clear();
  }
  if (phase !== Phase.MOVEMENT) {
    caches.movementPlanLogged = false;
    if (caches.turnMovementPlan.size > 0) caches.turnMovementPlan.clear();
  }
  if (caches.phasePlanRound !== currentRound) {
    caches.phasePlan.clear();
    caches.phasePlanBuilt.clear();
    caches.phasePlanRound = currentRound;
    caches.movementIntents.clear();
    caches.movementRecordedUnits.clear();
    caches.turnMovementPlan.clear();
  }
  if (player === 1) {
    if (caches.secondaryAwarenessRoundP1 !== currentRound) {
      caches.secondaryAwarenessP1 = {};
      caches.secondaryAwarenessRoundP1 = currentRound;
    }
    if (caches.primaryAwarenessRoundP1 !== currentRound) caches.primaryAwarenessP1 = {};
  } else {
    if (caches.secondaryAwarenessRoundP2 !== currentRound) {
      caches.secondaryAwarenessP2 = {};
      caches.secondaryAwarenessRoundP2 = currentRound;
    }
    if (caches.primaryAwarenessRoundP2 !== currentRound) caches.primaryAwarenessP2 = {};
  }
}

/** decide(phase, snapshot, available_actions, player) */
export function decide(c: AiContext, phase: number, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  const m = c.mem;
  const caches = m.caches;
  caches.currentPlayer = player;
  if (m.config.playerProfiles.has(player)) {
    const round = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
    const ctx: RuleContext = {
      phase: PHASE_RULE_NAMES.get(phase) ?? 'UNKNOWN',
      round,
      vp_diff: getVpDiff(snapshot, player),
      units_remaining_pct: getUnitsRemainingPct(snapshot, player),
      on_objective: false,
      nearest_enemy_inches: 999.0,
      is_melee_unit: false,
      is_vehicle: false,
      unit_points: 0,
    };
    let activeUid = '';
    for (const a of available) {
      const uid = get(a, 'actor_unit_id', get(a, 'unit_id', '')) as string;
      if (uid !== '') {
        activeUid = uid;
        break;
      }
    }
    if (activeUid !== '') {
      const au = get(get(snapshot, 'units', {}), activeUid, {}) as Dict;
      if (!isEmpty(au)) {
        ctx.is_melee_unit = isMeleeFocusedUnit(au);
        ctx.is_vehicle = (get(get(au, 'meta', {}), 'keywords', []) as unknown[]).includes('VEHICLE');
        ctx.unit_points = gdInt(get(get(au, 'meta', {}), 'points', 0));
        if (getUnitCentroid(au) !== null) {
          for (const op of getObjectives(snapshot)) {
            if (unitHasModelInControlRange(c, au, op)) {
              ctx.on_objective = true;
              break;
            }
          }
        }
        const nearest = getNearestEnemyForCharge(c, au, getEnemyUnits(snapshot, player));
        if (!isEmpty(nearest)) ctx.nearest_enemy_inches = get(nearest, 'distance_inches', 999.0);
      }
    }
    evaluateRules(m, player, ctx);
  }
  caches.thinkingSteps.length = 0;
  caches.decisionRecords.length = 0;
  m.persist.moveWaypointLog = new Map();
  caches.paramReads.clear();
  m.persist.thinkingContext = {};

  const currentRound = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
  const strategy = getRoundStrategyModifiers(c, currentRound);
  const army = getArmyStrategyModifiers(c, snapshot, player);
  logf(c.log, () => gdFormat('AIDecisionMaker: Deciding for phase %d, player %d, %d available actions (round=%d, strategy=%s, archetype=%s)', [phase, player, available.length, currentRound, strategy.label, army.label]));
  for (const a of available) logf(c.log, () => `  Available: ${str(get(a, 'type', '?'))}`);

  invalidatePhaseCaches(m, phase, snapshot, player);

  let result: Dict = {};
  switch (phase) {
    case Phase.FORMATIONS: result = decideFormations(c, snapshot, available, player); break;
    case Phase.DEPLOYMENT: result = decideDeployment(c, snapshot, available, player); break;
    case Phase.REDEPLOYMENT: result = decideRedeployment(available); break;
    case Phase.SCOUT: result = decideScout(c, snapshot, available, player); break;
    case Phase.ROLL_OFF: result = decideRollOff(available); break;
    case Phase.FIRST_TURN_ROLLOFF: result = decideFirstTurnRollOff(available); break;
    case Phase.COMMAND:
    case Phase.MOVEMENT:
    case Phase.SHOOTING:
    case Phase.CHARGE:
    case Phase.FIGHT:
    case Phase.SCORING: {
      // Per-phase plug-ins (src/driver/interfaces.ts, registered in src/phases/register.ts).
      registerAll();
      const plugin = phasePlugin(phase);
      if (plugin === undefined) throw new AiNotPortedError(phase, `_decide_${PHASE_RULE_NAMES.get(phase)!.toLowerCase()} (owner ${PHASE_OWNERS.get(phase) ?? '?'})`);
      result = plugin.decide(c, snapshot, available, player);
      break;
    }
    default:
      for (const a of available) {
        const t = str(get(a, 'type', ''));
        if (t.startsWith('END_')) {
          result = { type: t, _ai_description: 'End phase (fallback)' };
          break;
        }
      }
  }

  attachMoveWaypoints(c, result);
  if (caches.thinkingSteps.length > 0 && !isEmpty(result)) result._ai_thinking_steps = caches.thinkingSteps.slice();
  if (caches.decisionRecords.length > 0 && !isEmpty(result)) result._ai_decision_records = cloneStructured(caches.decisionRecords);
  if (!isEmpty(m.persist.thinkingContext) && !isEmpty(result)) {
    result._ai_thinking_context = cloneStructured(m.persist.thinkingContext);
    m.persist.thinkingContext = {};
  }
  caches.thinkingSteps.length = 0;
  return result;
}
