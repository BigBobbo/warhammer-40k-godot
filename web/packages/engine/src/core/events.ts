// Engine events (web migration plan §2.3 rule 6): what Godot announces with
// signals comes back as data in the action result, in the order Godot would
// have emitted it. UI and AI read them; nothing subscribes.

export type EngineEvent =
  /** BasePhase.action_taken / PhaseManager.phase_action_taken (after the action's diffs and the turn-order switch). */
  | { type: 'action_taken'; actionType: string; player: number; phase: number }
  /** PhaseManager.phase_completed(completed_phase), before the transition. */
  | { type: 'phase_completed'; phase: number }
  /** PhaseManager.phase_changed(new_phase), after the new phase was entered. */
  | { type: 'phase_changed'; phase: number; from: number }
  /** PhaseManager.battle_round_started (entering COMMAND in a new round). */
  | { type: 'battle_round_started'; battleRound: number }
  /** PhaseManager.turn_started (entering COMMAND). */
  | { type: 'turn_started'; player: number }
  /** TurnManager.deployment_side_changed (also emitted for every TurnManager seat change). */
  | { type: 'active_player_changed'; player: number; reason: string }
  /** PhaseManager._handle_game_end. */
  | { type: 'game_ended'; winner: number }
  /** Phase completion that Godot holds (plan editor, a phase-end stratagem window, a pending window). */
  | { type: 'phase_completion_held'; phase: number; reason: string }
  /** Anything a phase handler or hook reports (Godot signals that phases emit). */
  | { type: 'phase_signal'; name: string; data?: unknown };

export type EngineEventType = EngineEvent['type'];
