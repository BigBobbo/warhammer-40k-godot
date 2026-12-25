// Engine events (plan §2.3 rule 6): what Godot announces with signals comes
// back as data in the dispatch result (DispatchResult.events), in the order
// Godot would have emitted it. UI and AI read them; nothing subscribes.
//
// Two groups:
//   * CoreEvent: emitted today by src/core (pipeline, phase machine, turn order).
//   * RulesEvent: the rule-level signals of the Godot phases and managers, typed
//     now so Phase 2 handlers emit them through tx.emit() with these shapes.
//     Each cites the Godot signal it replaces. Pure UI signals (path previews,
//     drag requests, visuals: e.g. MovementPhase.model_drop_preview,
//     ShootingPhase.ai_shooting_visual) are not engine events.
// Positions are board px and phases are GameStateData.Phase ints (plan §10.4).

// ---------------------------------------------------------------- core (emitted)

export type CoreEvent =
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
  /** Anything a phase handler or hook reports that has no typed event yet (e.g. PhaseManager.turn_ending). */
  | { type: 'phase_signal'; name: string; data?: unknown }
  /** GameEventLog.add_player_entry(player, text): a player-facing Game Log line (core/game-log.ts gameLog; not state, not hashed).
   *  entry_type 'ability': GameEventLog.add_ability_entry (core/game-log.ts gameLogAbility), the passive-ability lines
   *  UnitAbilityManager.on_phase_start logs (GameLogPanel's 'Abilities' filter); absent: an add_player_entry line. */
  | { type: 'game_log'; player: number; text: string; entry_type?: 'ability' }
  /**
   * GameEventLog's lines without a player prefix (add_combat_header / add_combat_detail / add_combat_result /
   * add_info_entry): the text as Godot adds it (core/game-log.ts gameLogEntry; not state, not hashed).
   */
  | { type: 'game_log_entry'; entry: GameLogEntryType; text: string };

/** GameEventLog entry types of the lines that carry no player prefix. */
export type GameLogEntryType = 'combat_header' | 'combat_detail' | 'combat_result' | 'info';

// ---------------------------------------------------------------- rules (typed for Phase 2)

/** A decision a player (human or AI) must make before the game can go on: Godot's *_opportunity / *_required / *_available signals. */
export type DecisionKind =
  /** BasePhase.stratagem_window_opened (phases/BasePhase.gd:30) */
  | 'stratagem_window'
  /** ShootingPhase/MovementPhase/FightPhase.saves_required (ShootingPhase.gd:19, MovementPhase.gd:28, FightPhase.gd:35) */
  | 'saves'
  /** command_reroll_opportunity (CommandPhase.gd:26, MovementPhase.gd:16, ChargePhase.gd:26, ShootingPhase.gd:26, FightPhase.gd:23) */
  | 'command_reroll'
  /** ChargePhase.ability_reroll_opportunity (ChargePhase.gd:33) */
  | 'ability_reroll'
  /** overwatch_opportunity / fire_overwatch_opportunity (MovementPhase.gd:18-20, ChargePhase.gd:27-30) */
  | 'fire_overwatch'
  /** MovementPhase.rapid_ingress_opportunity (MovementPhase.gd:21) */
  | 'rapid_ingress'
  /** MovementPhase.krump_and_run_opportunity (MovementPhase.gd:23) */
  | 'krump_and_run'
  /** MovementPhase.scatter_opportunity (MovementPhase.gd:24) */
  | 'scatter'
  /** ChargePhase.heroic_intervention_opportunity (ChargePhase.gd:29) */
  | 'heroic_intervention'
  /** ChargePhase.tank_shock_opportunity (ChargePhase.gd:31) */
  | 'tank_shock'
  /** ShootingPhase.reactive_stratagem_opportunity (ShootingPhase.gd:24) */
  | 'reactive_stratagem'
  /** ShootingPhase.weapon_order_required / next_weapon_confirmation_required (ShootingPhase.gd:20, 22) */
  | 'weapon_order'
  /** ShootingPhase.throat_slittas_available (ShootingPhase.gd:29) */
  | 'throat_slittas'
  /** FightPhase.fight_selection_required (FightPhase.gd:27) */
  | 'fight_selection'
  /** FightPhase.pile_in_required / pile_in_step_required (FightPhase.gd:28, 39) */
  | 'pile_in'
  /** FightPhase.attack_assignment_required (FightPhase.gd:29) */
  | 'attack_assignment'
  /** FightPhase.consolidate_required / consolidation_step_required (FightPhase.gd:31, 38) */
  | 'consolidate'
  /** FightPhase.epic_challenge_opportunity (FightPhase.gd:33) */
  | 'epic_challenge'
  /** FightPhase.counter_offensive_opportunity (FightPhase.gd:34) */
  | 'counter_offensive'
  /** FightPhase.sweeping_advance_available (FightPhase.gd:36) */
  | 'sweeping_advance'
  /** FightPhase.acrobatic_escape_available / ScoringPhase.acrobatic_escape_vanish_available (FightPhase.gd:37, ScoringPhase.gd:34) */
  | 'acrobatic_escape'
  /** ScoringPhase.end_turn_redeploy_available (ScoringPhase.gd:49) */
  | 'end_turn_redeploy'
  /** ScoringPhase.coherency_removal_required (ScoringPhase.gd:59) */
  | 'coherency_removal'
  /** ScoringPhase.card_action_choice_required (ScoringPhase.gd:70) */
  | 'card_action'
  /** SecondaryMissionManager.when_drawn_requires_interaction / missions_drawn_for_review (SecondaryMissionManager.gd:16-17) */
  | 'secondary_interaction'
  /** codex reactive moves: ork11e_reactive_move_started (ShootingPhase.gd:5310, FightPhase.gd:56), cus11e_*_ready (MovementPhase.gd:4147, FightPhase.gd:4128) */
  | 'codex_reactive_move';

export type RulesEvent =
  /** A player must decide (see DecisionKind); `data` is the Godot signal's payload. */
  | { type: 'decision_required'; kind: DecisionKind; player: number; data: { [key: string]: unknown } }
  /** BasePhase.stratagem_window_closed (phases/BasePhase.gd:31) */
  | { type: 'stratagem_window_closed'; player: number; windowId: string; used: boolean }
  /** PhaseManager.ai_window_decision (BasePhase._ai_decide_window): an AI seat answered a stratagem window inside an action (bundle v2 ai_window_decisions). */
  | { type: 'ai_window_decision'; player: number; windowId: string; phaseType: number; offers: unknown[]; ctx: { [key: string]: unknown }; decision: { [key: string]: unknown } }
  /** BasePhase -> AIPlayer.record_window_stratagem_use: an AI seat used a stratagem window inside the phase (its action log entry). */
  | { type: 'ai_window_stratagem_used'; player: number; windowId: string; stratagemId: string; stratagemName: string; targetUnitId: string; secondaryId: string; cpCost: number; phaseType: number }
  /** StratagemManager.stratagem_used (autoloads/StratagemManager.gd:14) */
  | { type: 'stratagem_used'; player: number; stratagemId: string; targetUnitId: string }
  /** BasePhase event detection (_ev_destroyed_open, phases/BasePhase.gd:52-59): a unit was destroyed; `by` = the attacking unit, if any. */
  | { type: 'unit_destroyed'; unitId: string; player: number; by: string | null }
  /** BasePhase.unit_acted_in_phase (phases/BasePhase.gd:16) */
  | { type: 'unit_acted_in_phase'; unitId: string }
  /** dice_rolled (ChargePhase.gd:25, FightPhase.gd:22, ShootingPhase.gd:18): the dice record also stored in the phase's dice_log. */
  | { type: 'dice_rolled'; phase: number; dice: { [key: string]: unknown } }
  /** CommandPhase.battle_shock_test_resolved (CommandPhase.gd:33) */
  | { type: 'battle_shock_test_resolved'; unitId: string; passed: boolean; result: { [key: string]: unknown } }
  /** RollOffPhase / FirstTurnRollOffPhase.roll_off_result (RollOffPhase.gd:27, FirstTurnRollOffPhase.gd:26) */
  | { type: 'roll_off_result'; p1Roll: number; p2Roll: number; winner: number; tied: boolean }
  /** ChargePhase.charge_resolved (ChargePhase.gd:22) */
  | { type: 'charge_resolved'; unitId: string; success: boolean; result: { [key: string]: unknown } }
  /** ShootingPhase.shooting_resolved / FightPhase.attacks_resolved (ShootingPhase.gd:17, FightPhase.gd:20) */
  | { type: 'attacks_resolved'; unitId: string; targetId: string; melee: boolean; result: { [key: string]: unknown } }
  /** FightPhase.subphase_transition (FightPhase.gd:32): START_OF_FIGHT_PHASE -> PILE_IN -> FIGHT, <subphase> -> CONSOLIDATE */
  | { type: 'subphase_transition'; from: string; to: string }
  /** PhaseManager.turn_ending (autoloads/PhaseManager.gd:25; today core emits it as phase_signal 'turn_ending') */
  | { type: 'turn_ending'; player: number }
  /** PhaseManager.battle_round_ending (autoloads/PhaseManager.gd:27) */
  | { type: 'battle_round_ending'; battleRound: number }
  /** MissionManager.objective_control_changed (autoloads/MissionManager.gd:7) */
  | { type: 'objective_control_changed'; objectiveId: string; controller: number; oldController: number }
  /** MissionManager.victory_points_scored / SecondaryMissionManager.secondary_vp_scored (MissionManager.gd:8, SecondaryMissionManager.gd:14) */
  | { type: 'victory_points_scored'; player: number; points: number; reason: string; missionId?: string }
  /** MissionManager objective_removed / objective_burned (MissionManager.gd:12-15) */
  | { type: 'objective_changed'; objectiveId: string; change: 'removed' | 'burn_started' | 'burned' | 'burn_completed'; player?: number }
  /** SecondaryMissionManager mission_drawn / mission_achieved / mission_discarded / deck_depleted (SecondaryMissionManager.gd:11-15) */
  | { type: 'secondary_mission'; player: number; change: 'drawn' | 'achieved' | 'discarded' | 'deck_depleted'; missionId?: string; vp?: number; reason?: string };

/** Everything DispatchResult.events can hold. */
export type EngineEvent = CoreEvent | RulesEvent;

export type EngineEventType = EngineEvent['type'];
