// The AI driver's plug-in interfaces (Phase 4.1, AI4). Every per-phase AI
// session (AI1 shooting, AI2 charge + fight, AI3 movement, V setup) conforms
// to these; the driver (src/driver/loop.ts) never imports a phase decider
// directly — it goes through the registry in src/phases/registry.ts.
//
// Godot mapping:
//   PhaseDecider        = AIDecisionMaker._decide_<phase>(snapshot, available_actions, player)
//                         (AIDecisionMaker.gd:3436-3460 dispatch). decide() (src/decide.ts) does
//                         the shared prologue (profile rules, buffer resets, phase-keyed cache
//                         invalidation) and epilogue (waypoints, thinking steps, records) exactly as
//                         Godot, then calls the registered PhaseDecider. A decider must NOT repeat
//                         that prologue.
//   PhaseFollowUp       = the success branch of AIPlayer._execute_next_action (AIPlayer.gd:2644-2732):
//                         what the driver does after the engine ACCEPTED the decision (movement
//                         staging STAGE_MODEL_MOVE / CONFIRM_UNIT_MOVE, scout staging, ...). It may
//                         submit further actions through `drv.submit`.
//   PhaseFailure        = the failure branch (AIPlayer.gd:2422-2643): what the driver submits when the
//                         engine REJECTED the decision (SKIP_UNIT, REMAIN_STATIONARY, ...). Each
//                         return value is submitted in order.
//   AvailableActionsFn  = PhaseManager.get_available_actions() -> <Phase>.get_available_actions().
//
// Rules for deciders (plan §2.3, brief): pure over (c, snapshot, available, player) plus the
// explicit AiMemory in `c.mem`; no globals, no timers, no wall clock; AI noise only from
// src/rng.ts (c.mem.rng) in Godot's draw order; engine rules through engine query APIs or
// AiContext ports (never a copy of engine logic); a not-yet-ported query throws NotPortedError
// (src/context.ts) / AiNotPortedError (src/decide.ts) naming its owner.

import type { DispatchResult, EngineContext, State } from '@w40k/engine/core';
import type { AiContext } from '../context.ts';
import type { Dict } from '../gd.ts';

/** AIDecisionMaker._decide_<phase>(snapshot, available_actions, player) -> action Dictionary ({} = no decision). */
export type PhaseDecider = (c: AiContext, snapshot: Dict, available: readonly Dict[], player: number) => Dict;

/** PhaseManager.get_available_actions() for one phase (the phase handler's get_available_actions). */
export type AvailableActionsFn = (engine: EngineContext, state: State) => Dict[];

/** What one submit through the engine returned (NetworkIntegration.route_action's result). */
export interface SubmitResult {
  success: boolean;
  error?: string;
  errors?: string[];
  /** The phase handler's own result fields (awaiting_reroll, stratagem_window_opened, dice, ...). */
  result?: Dict;
  /** The full engine dispatch result (events, changes), when the action reached the engine. */
  dispatch?: DispatchResult;
}

/** The driver as a follow-up / failure handler sees it (AIPlayer instance methods). */
export interface DriverHandle {
  readonly c: AiContext;
  readonly engine: EngineContext;
  /** The live game state (GameState.state). Read-only for handlers: change it only through submit. */
  readonly state: State;
  /** NetworkIntegration.route_action(action): validate + process + apply through the engine pipeline. */
  submit(action: Dict): SubmitResult;
  /** GameState.create_snapshot(false): a deep copy of the live state. */
  snapshot(): Dict;
  /** PhaseManager.get_available_actions() for the current phase. */
  available(): Dict[];
  /** AIPlayer._request_evaluation(): nothing to do in a synchronous loop (the loop re-evaluates); kept for call-site parity. */
  requestEvaluation(): void;
}

/** AIPlayer._execute_next_action success branch for one decision type. */
export type PhaseFollowUp = (drv: DriverHandle, player: number, decision: Dict, result: SubmitResult) => void;

/** AIPlayer._execute_next_action failure branch for one decision type. */
export type PhaseFailure = (drv: DriverHandle, player: number, decision: Dict, result: SubmitResult) => void;

/** One phase's plug-ins. Only `decide` is required. */
export interface PhasePlugin {
  /** GameStateData.Phase int. */
  phase: number;
  /** Owning session, for NotPorted messages and the coverage report ("AI1", "AI2", ...). */
  owner: string;
  decide: PhaseDecider;
  /** Per decision type (decision.type) follow-ups after success. */
  followUps?: { [decisionType: string]: PhaseFollowUp };
  /** Per decision type failure handlers (otherwise the driver's generic SOAK-2 re-evaluate). */
  failures?: { [decisionType: string]: PhaseFailure };
  /** The phase's get_available_actions, if the engine package does not expose one the driver knows. */
  available?: AvailableActionsFn;
  /**
   * Decider internals the DRIVER calls (AIPlayer reaches into AIDecisionMaker for
   * these). Names the driver uses today (MOVEMENT plug-in, AI3):
   *   computeMovementTowardTarget(c, unit, unitId, targetPos, moveInches, snapshot, enemies, minAdvance=0, extraObstacles=[], objectives)
   *     = AIDecisionMaker._compute_movement_toward_target -> {model_id: [x, y]} ({} = none)
   *   getEnemyModelPositionsFromSnapshot(snapshot, player), getReinforcementZoneBounds(c, reserveType, player, snapshot, round),
   *   isValidReinforcementPosition(c, pos, baseMm, enemyPositions, reserveType, bounds, snapshot, player, round),
   *   checkFormationCoherency(positions, baseMm), formationReallyOverlaps(c, positions, baseMm, baseType, baseDims, deployed)
   *     = the reserves helpers AIPlayer._handle_failed_reinforcement calls.
   * FIGHT plug-in (AI2): fightStepOver(state) = FightSequencer.step_over; fightPassAvailable(state, player) =
   *   FightPhase.get_end_fight_status (not step_over and can_pass and selecting_player == player).
   */
  helpers?: { [name: string]: (...args: never[]) => unknown };
}
