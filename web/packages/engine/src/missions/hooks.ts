// MissionManager's PhaseManager listeners (autoloads/MissionManager.gd:115-134):
// ISS-055 (11e 14.02) "At the end of each phase and turn, determine each
// player's level of control over every objective". MissionManager._ready
// connects
//   PhaseManager.phase_completed -> _on_phase_completed_11e -> check_all_objectives()
//   PhaseManager.turn_ending     -> _on_turn_ending_11e     -> check_all_objectives()
// (edition >= 11; the engine is 11th edition only). Autoload order puts the
// connection after TurnManager's (project.godot: TurnManager before
// MissionManager), so the core calls CoreHooks.onPhaseCompleted after its own
// TurnManager step (core/phase-machine.ts completePhase / handleGameEnd) and
// onTurnEnding after the End-of-Turn hooks (core/hooks.ts).
//
// Not reproduced (no game-state effect): the OBJ-CACHE signature skip (the
// recompute is idempotent), visual refresh, logging.

import type { CoreHooks, EngineContext, State } from '../core/registry.ts';
import type { Tx } from '../core/tx.ts';
import { checkAllObjectives } from './control.ts';

/** MissionManager.check_all_objectives(phase_end = true), applied as one batch plus its events. */
export function applyObjectiveCheck(ctx: EngineContext, state: State, tx: Tx, source: string): void {
  const r = checkAllObjectives(state, ctx, { phaseEnd: true });
  tx.apply(source, r.changes);
  for (const e of r.events) tx.emit(e);
}

/** The mission core's core-pipeline listeners. Merge into createContext({ hooks }). */
export function missionCoreHooks(): Pick<CoreHooks, 'onPhaseCompleted' | 'onTurnEnding'> {
  return {
    onPhaseCompleted(ctx, state, _phase, tx): void {
      applyObjectiveCheck(ctx, state, tx, 'phase_completed');
    },
    onTurnEnding(ctx, state, _player, tx): void {
      applyObjectiveCheck(ctx, state, tx, 'turn_ending');
    },
  };
}
