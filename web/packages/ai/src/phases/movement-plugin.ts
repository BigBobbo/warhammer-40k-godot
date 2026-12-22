// AI3's MOVEMENT phase plug-in (src/driver/interfaces.ts):
//   decide     AIDecisionMaker._decide_movement (phases/movement.ts)
//   followUps  AIPlayer._execute_next_action success branch for moves
//              (AIPlayer.gd:2704-2720 -> driver/movement.ts afterMovementBegin:
//              staging, CONFIRM, the RESET / re-begin / Desperate Escape chain)
//   failures   AIPlayer._execute_next_action failure branch (AIPlayer.gd:2630-2672):
//              a rejected BEGIN_* becomes REMAIN_STATIONARY (intent cleared), a
//              rejected PLACE_REINFORCEMENT runs _handle_failed_reinforcement, a
//              rejected CONFIRM_DISEMBARK marks the unit failed.
// The reactive half (USE/DECLINE_COMMAND_REROLL on an Advance roll, then
// _on_unit_move_begun -> driver/movement.ts onUnitMoveBegun; Rapid Ingress ->
// phases/movement-reactive.ts rapidIngressSequence) is called by the driver's
// window handling (AI4).

import { Phase } from '@w40k/engine/state';
import type { DriverHandle, PhasePlugin, SubmitResult } from '../driver/interfaces.ts';
import { afterMovementBegin, type MoveDriverIo, type RouteResult } from '../driver/movement.ts';
import { handleFailedReinforcement } from '../driver/reinforcement-fallback.ts';
import { clearMovementIntent } from '../eval/turn-plan.ts';
import { gdFloat, get, type Dict } from '../gd.ts';
import { str } from '@w40k/engine/compat';
import { decideMovement } from './movement.ts';

/** route_action's answer as driver/movement.ts reads it. */
function routeResult(r: SubmitResult): RouteResult {
  const res = r.result ?? {};
  const out: RouteResult = { success: r.success, error: r.error, errors: r.errors };
  if (get(res, 'awaiting_reroll', false)) out.awaiting_reroll = true;
  if (Object.hasOwn(res, 'stratagem_window_opened')) out.stratagem_window_opened = res.stratagem_window_opened;
  return out;
}

/** The driver handle as the movement executor's io. */
export function moveIo(drv: DriverHandle): MoveDriverIo {
  return { submit: (a) => routeResult(drv.submit(a)), snapshot: () => drv.snapshot() };
}

/** MovementPhase.active_moves[unit].move_cap_inches, mirrored in the unit's flags.move_cap_inches. */
export function moveCapOf(drv: DriverHandle): (unitId: string) => number {
  return (unitId) => gdFloat(get(get(get(get(drv.state, 'units', {}), unitId, {}), 'flags', {}), 'move_cap_inches', 0.0));
}

const moveFollowUp = (drv: DriverHandle, player: number, decision: Dict, result: SubmitResult): void => {
  afterMovementBegin(drv.c, player, decision, routeResult(result), moveIo(drv), moveCapOf(drv));
};

/** AIPlayer._get_unit_name (AIPlayer.gd:3739): meta.name, else the id (not the Alpha/Beta display name). */
function aiPlayerUnitName(state: Dict, unitId: string): string {
  if (unitId === '') return 'Unknown';
  return str(get(get(get(get(state, 'units', {}), unitId, {}), 'meta', {}), 'name', unitId));
}

const moveFailure = (drv: DriverHandle, player: number, decision: Dict, result: SubmitResult): void => {
  const uid = String(get(decision, 'actor_unit_id', ''));
  if (uid === '') return;
  const name = aiPlayerUnitName(drv.state, uid);
  drv.c.log(`AIPlayer: Movement failed for ${uid} (${str(result.error ?? '')}), using REMAIN_STATIONARY instead`);
  clearMovementIntent(drv.c, player, uid);
  drv.c.mem.driver.currentPhaseActions += 1;
  drv.submit({ type: 'REMAIN_STATIONARY', actor_unit_id: uid, player, _ai_description: `${name} remained stationary — movement failed` });
};

export const movementPlugin: PhasePlugin = {
  phase: Phase.MOVEMENT,
  owner: 'AI3',
  decide: (c, snapshot, available, player) => decideMovement(c, snapshot, available, player),
  followUps: {
    BEGIN_NORMAL_MOVE: moveFollowUp,
    BEGIN_ADVANCE: moveFollowUp,
    BEGIN_FALL_BACK: moveFollowUp,
  },
  failures: {
    BEGIN_NORMAL_MOVE: moveFailure,
    BEGIN_ADVANCE: moveFailure,
    BEGIN_FALL_BACK: moveFailure,
    PLACE_REINFORCEMENT: (drv, player, decision) => {
      handleFailedReinforcement(drv.c, drv.snapshot(), player, decision, (a) => drv.submit(a));
    },
    CONFIRM_DISEMBARK: (drv, _player, decision) => {
      const uid = String(get(decision, 'actor_unit_id', ''));
      if (uid !== '' && !drv.c.mem.caches.failedDisembarkUnitIds.includes(uid)) drv.c.mem.caches.failedDisembarkUnitIds.push(uid);
    },
  },
};
