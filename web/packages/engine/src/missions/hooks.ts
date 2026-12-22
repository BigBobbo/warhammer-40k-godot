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
import { getVpSummary, scorePrimaryEog11e } from './primary/index.ts';

/** MissionManager.check_all_objectives(phase_end = true), applied as one batch plus its events. */
export function applyObjectiveCheck(ctx: EngineContext, state: State, tx: Tx, source: string): void {
  const r = checkAllObjectives(state, ctx, { phaseEnd: true });
  tx.apply(source, r.changes);
  for (const e of r.events) tx.emit(e);
}

/**
 * The one winner function (ScoringPhase._determine_winner ==
 * PhaseManager._determine_vp_winner): MissionManager.get_vp_summary totals,
 * higher wins, 0 = draw. Main._determine_vp_winner is not ported.
 */
export function determineVpWinner(state: State): number {
  const vp = getVpSummary(state) as { [k: string]: any };
  const p1 = Math.trunc(Number(vp.player1?.total ?? 0));
  const p2 = Math.trunc(Number(vp.player2?.total ?? 0));
  return p1 > p2 ? 1 : p2 > p1 ? 2 : 0;
}

/** The mission core's core-pipeline listeners. Merge into createContext({ hooks }). */
export function missionCoreHooks(): Pick<CoreHooks, 'onPhaseCompleted' | 'onTurnEnding' | 'onGameEnd' | 'determineWinner'> {
  return {
    // PhaseManager._handle_game_end: score_end_of_game_burn_bonus is 10e only;
    // the 11e primary EOG scoring is idempotent (ScoringPhase usually ran it first).
    onGameEnd(ctx, state, tx): void {
      scorePrimaryEog11e(ctx, state, tx);
    },
    determineWinner(_ctx, state): number {
      return determineVpWinner(state);
    },
    onPhaseCompleted(ctx, state, _phase, tx): void {
      applyObjectiveCheck(ctx, state, tx, 'phase_completed');
    },
    onTurnEnding(ctx, state, _player, tx): void {
      applyObjectiveCheck(ctx, state, tx, 'turn_ending');
    },
  };
}
