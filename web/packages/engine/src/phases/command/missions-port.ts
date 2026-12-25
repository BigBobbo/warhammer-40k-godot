// The secondary / primary mission calls the Command phase makes
// (SecondaryMissionManager, and MissionManager's 11e primary half), as an
// injected port. Checklist 2.10 (session Y1, src/missions/{secondary,primary,
// actions}*) owns the implementations; a method not wired here throws
// UnportedRuleError naming that item, so a replay stops with a clear reason
// instead of guessing.
//
// Method names and argument order are Godot's; every method takes the engine
// context and the live state first (Godot read GameState globally), and the
// mutators take the Tx their diffs go through (Godot mutated the managers in
// place; here the manager dumps live in state.secondary_missions and
// state.mission_manager and are written by diffs, applied when the call
// returns, so the next call reads them — as in Godot).
//
// The mission-core half of MissionManager (check_all_objectives,
// snapshot_alive_units, reset_round_kills, apply_sticky_objectives,
// count_destroyed_units_this_round; item 2.3) is NOT here: the phase calls
// src/missions directly.
//
// Wiring (`commandMissionsOf`): ctx.services.CommandMissions (a Partial), over
// PRIMARY_COMMAND_MISSIONS (Y1's src/missions/primary) and
// SECONDARY_COMMAND_MISSIONS (Y1's src/missions/secondary), over the unported
// defaults (none left once both are wired).

import type { Tx } from '../../core/tx.ts';
import type { EngineContext } from '../../engine/context.ts';
import { unported } from '../unported.ts';
import {
  beaconEligibleUnits,
  dismissGuardPromptTx,
  drawMissionsToHandTx,
  getActiveMissions,
  getDeckSize,
  isFixedMode,
  isInitialized,
  missionById,
  onTurnStartTx,
  replaceDrawnMissionTx,
  resolveBeaconUnitTx,
  resolveBurdenGuardsTx,
  resolveMarkedForDeathTx,
  resolveTemptingTargetTx,
  setupTacticalDeckTx,
  useNewOrdersTx,
} from '../../missions/secondary/index.ts';
import { opponentUnitsOnBattlefield } from '../../missions/zones.ts';
import {
  dismissCondemnPrompt11e,
  dismissRelicSetup11e,
  getPendingCondemnChoice11e,
  getPendingRelicSetup11e,
  getVpSummary,
  onTurnStart11e,
  resolveCondemnChoice11e,
  resolveRelicSetup11e,
  scorePrimaryObjectives11e,
} from '../../missions/primary/index.ts';

type Dict = { [key: string]: any };
type State = { [key: string]: any };

/** The owner of every default below (port-inventory §4 row 2.10, session brief ownership). */
export const MISSIONS_ITEM = '2.10 secondary / primary missions (session Y1)';

export interface CommandMissionsPort {
  // ── SecondaryMissionManager ─────────────────────────────────────────────
  /** SecondaryMissionManager.is_initialized(player). */
  is_initialized(ctx: EngineContext, state: State, player: number): boolean;
  /** SecondaryMissionManager.setup_tactical_deck(player). */
  setup_tactical_deck(ctx: EngineContext, state: State, tx: Tx, player: number): void;
  /** SecondaryMissionManager.is_fixed_mode(player). */
  is_fixed_mode(ctx: EngineContext, state: State, player: number): boolean;
  /** SecondaryMissionManager.on_turn_start(player): start-of-turn snapshot (before check_all_objectives). */
  on_turn_start(ctx: EngineContext, state: State, tx: Tx, player: number): void;
  /** SecondaryMissionManager.draw_missions_to_hand(player): the cards drawn ({id, name, ...}). */
  draw_missions_to_hand(ctx: EngineContext, state: State, tx: Tx, player: number): Dict[];
  /** SecondaryMissionManager.get_active_missions(player) (_player_state[p].active). */
  get_active_missions(ctx: EngineContext, state: State, player: number): Dict[];
  /** SecondaryMissionManager.get_deck_size(player). */
  get_deck_size(ctx: EngineContext, state: State, player: number): number;
  /** SecondaryMissionManager.replace_drawn_mission(player, mission_index): {success, replaced, drawn, ...}. */
  replace_drawn_mission(ctx: EngineContext, state: State, tx: Tx, player: number, missionIndex: number): Dict;
  /** SecondaryMissionManager.use_new_orders(player, mission_index): {success, discarded, drawn, ...}. */
  use_new_orders(ctx: EngineContext, state: State, tx: Tx, player: number, missionIndex: number): Dict;
  /** SecondaryMissionManager.resolve_marked_for_death(player, alpha_targets, gamma_target). */
  resolve_marked_for_death(ctx: EngineContext, state: State, tx: Tx, player: number, alphaTargets: unknown[], gammaTarget: string): void;
  /** SecondaryMissionManager.resolve_tempting_target(player, objective_id). */
  resolve_tempting_target(ctx: EngineContext, state: State, tx: Tx, player: number, objectiveId: string): void;
  /** SecondaryMissionManager._get_opponent_units_on_battlefield(player). */
  _get_opponent_units_on_battlefield(ctx: EngineContext, state: State, player: number): string[];
  /** SecondaryMissionManager.get_beacon_eligible_units(player): [{unit_id, ...}]. */
  get_beacon_eligible_units(ctx: EngineContext, state: State, player: number): Dict[];
  /** SecondaryMissionManager.resolve_beacon_unit(player, unit_id). */
  resolve_beacon_unit(ctx: EngineContext, state: State, tx: Tx, player: number, unitId: string): void;
  /** SecondaryMissionManager.resolve_burden_guards(player, guards): {success, guards | error}. */
  resolve_burden_guards(ctx: EngineContext, state: State, tx: Tx, player: number, guards: Dict): Dict;
  /** SecondaryMissionManager.dismiss_guard_prompt(player). */
  dismiss_guard_prompt(ctx: EngineContext, state: State, tx: Tx, player: number): void;
  /** SecondaryMissionData.get_mission_by_id(id) (static card data; {} when unknown). */
  get_mission_by_id(ctx: EngineContext, missionId: string): Dict;

  // ── MissionManager, 11e primary half ────────────────────────────────────
  /** MissionManager.on_turn_start_11e(player). */
  on_turn_start_11e(ctx: EngineContext, state: State, tx: Tx, player: number): void;
  /** MissionManager.score_primary_objectives() (end of the Command phase). */
  score_primary_objectives(ctx: EngineContext, state: State, tx: Tx): void;
  /** MissionManager.get_pending_condemn_choice_11e(player): {} when none. */
  get_pending_condemn_choice_11e(ctx: EngineContext, state: State, player: number): Dict;
  /** MissionManager.resolve_condemn_choice_11e(player, unit_ids): {success, condemned | error}. */
  resolve_condemn_choice_11e(ctx: EngineContext, state: State, tx: Tx, player: number, unitIds: unknown[]): Dict;
  /** MissionManager.dismiss_condemn_prompt_11e(player): {condemned}. */
  dismiss_condemn_prompt_11e(ctx: EngineContext, state: State, tx: Tx, player: number): Dict;
  /**
   * MissionManager.get_pending_relic_setup_11e(player): {} when none. Godot's
   * query clears _relic_setup_prompt_pending when a sweep already removed a
   * marker (GODOT DEFECT PM2): pass `tx` where Godot's call can write.
   */
  get_pending_relic_setup_11e(ctx: EngineContext, state: State, player: number, tx?: Tx): Dict;
  /** MissionManager.resolve_relic_setup_11e(player, feature_ids): {success, markers | error}. */
  resolve_relic_setup_11e(ctx: EngineContext, state: State, tx: Tx, player: number, featureIds: unknown[]): Dict;
  /** MissionManager.dismiss_relic_setup_11e(player): {markers}. */
  dismiss_relic_setup_11e(ctx: EngineContext, state: State, tx: Tx, player: number): Dict;
  /** MissionManager.get_vp_summary() (log only): {player1: {total, primary, secondary}, player2: ...}. */
  get_vp_summary(ctx: EngineContext, state: State): Dict;
}

const sm = (name: string): never => unported(MISSIONS_ITEM, `SecondaryMissionManager.${name}`);
const mm = (name: string): never => unported(MISSIONS_ITEM, `MissionManager.${name}`);

/** Every method throws UnportedRuleError naming item 2.10, until Y1's API is wired. */
export const UNPORTED_COMMAND_MISSIONS: CommandMissionsPort = Object.freeze({
  is_initialized: () => sm('is_initialized'),
  setup_tactical_deck: () => sm('setup_tactical_deck'),
  is_fixed_mode: () => sm('is_fixed_mode'),
  on_turn_start: () => sm('on_turn_start'),
  draw_missions_to_hand: () => sm('draw_missions_to_hand'),
  get_active_missions: () => sm('get_active_missions'),
  get_deck_size: () => sm('get_deck_size'),
  replace_drawn_mission: () => sm('replace_drawn_mission'),
  use_new_orders: () => sm('use_new_orders'),
  resolve_marked_for_death: () => sm('resolve_marked_for_death'),
  resolve_tempting_target: () => sm('resolve_tempting_target'),
  _get_opponent_units_on_battlefield: () => sm('_get_opponent_units_on_battlefield'),
  get_beacon_eligible_units: () => sm('get_beacon_eligible_units'),
  resolve_beacon_unit: () => sm('resolve_beacon_unit'),
  resolve_burden_guards: () => sm('resolve_burden_guards'),
  dismiss_guard_prompt: () => sm('dismiss_guard_prompt'),
  get_mission_by_id: () => unported(MISSIONS_ITEM, 'SecondaryMissionData.get_mission_by_id'),
  on_turn_start_11e: () => mm('on_turn_start_11e'),
  score_primary_objectives: () => mm('score_primary_objectives'),
  get_pending_condemn_choice_11e: () => mm('get_pending_condemn_choice_11e'),
  resolve_condemn_choice_11e: () => mm('resolve_condemn_choice_11e'),
  dismiss_condemn_prompt_11e: () => mm('dismiss_condemn_prompt_11e'),
  get_pending_relic_setup_11e: () => mm('get_pending_relic_setup_11e'),
  resolve_relic_setup_11e: () => mm('resolve_relic_setup_11e'),
  dismiss_relic_setup_11e: () => mm('dismiss_relic_setup_11e'),
  get_vp_summary: () => mm('get_vp_summary'),
});

/**
 * SecondaryMissionManager, wired to item 2.10's port (src/missions/secondary,
 * session Y1). The 11e primary half (MissionManager.on_turn_start_11e,
 * score_primary_objectives, Condemn / relic prompts, get_vp_summary) is not
 * there yet: it stays UNPORTED_COMMAND_MISSIONS.
 */
export const SECONDARY_COMMAND_MISSIONS: Partial<CommandMissionsPort> = Object.freeze({
  is_initialized: (_ctx: EngineContext, state: State, player: number) => isInitialized(state, player),
  setup_tactical_deck: (ctx: EngineContext, state: State, tx: Tx, player: number) => setupTacticalDeckTx(ctx, state, tx, player),
  is_fixed_mode: (_ctx: EngineContext, state: State, player: number) => isFixedMode(state, player),
  on_turn_start: (ctx: EngineContext, state: State, tx: Tx, player: number) => onTurnStartTx(ctx, state, tx, player),
  draw_missions_to_hand: (ctx: EngineContext, state: State, tx: Tx, player: number) => drawMissionsToHandTx(ctx, state, tx, player) as unknown as Dict[],
  // getActiveMissions already returns a fresh deep copy (Godot's duplicate(true)): no second copy.
  get_active_missions: (_ctx: EngineContext, state: State, player: number) => getActiveMissions(state, player) as unknown as Dict[],
  get_deck_size: (_ctx: EngineContext, state: State, player: number) => getDeckSize(state, player),
  replace_drawn_mission: (ctx: EngineContext, state: State, tx: Tx, player: number, i: number) => replaceDrawnMissionTx(ctx, state, tx, player, i) as Dict,
  use_new_orders: (ctx: EngineContext, state: State, tx: Tx, player: number, i: number) => useNewOrdersTx(ctx, state, tx, player, i) as Dict,
  resolve_marked_for_death: (ctx: EngineContext, state: State, tx: Tx, player: number, alpha: unknown[], gamma: string) => resolveMarkedForDeathTx(ctx, state, tx, player, alpha, gamma),
  resolve_tempting_target: (ctx: EngineContext, state: State, tx: Tx, player: number, objectiveId: string) => resolveTemptingTargetTx(ctx, state, tx, player, objectiveId),
  _get_opponent_units_on_battlefield: (_ctx: EngineContext, state: State, player: number) => opponentUnitsOnBattlefield(state, player),
  get_beacon_eligible_units: (_ctx: EngineContext, state: State, player: number) => beaconEligibleUnits(state, player) as Dict[],
  resolve_beacon_unit: (ctx: EngineContext, state: State, tx: Tx, player: number, unitId: string) => resolveBeaconUnitTx(ctx, state, tx, player, unitId),
  resolve_burden_guards: (ctx: EngineContext, state: State, tx: Tx, player: number, guards: Dict) => resolveBurdenGuardsTx(ctx, state, tx, player, guards) as Dict,
  dismiss_guard_prompt: (ctx: EngineContext, state: State, tx: Tx, player: number) => dismissGuardPromptTx(ctx, state, tx, player),
  get_mission_by_id: (ctx: EngineContext, missionId: string) => missionById(ctx, missionId),
});

/** MissionManager's 11e primary half, wired to item 2.10's port (src/missions/primary, session Y1). */
export const PRIMARY_COMMAND_MISSIONS: Partial<CommandMissionsPort> = Object.freeze({
  on_turn_start_11e: (ctx: EngineContext, state: State, tx: Tx, player: number) => onTurnStart11e(ctx, state, tx, player),
  score_primary_objectives: (ctx: EngineContext, state: State, tx: Tx) => scorePrimaryObjectives11e(ctx, state, tx),
  get_pending_condemn_choice_11e: (ctx: EngineContext, state: State, player: number) => getPendingCondemnChoice11e(ctx, state, player) as Dict,
  resolve_condemn_choice_11e: (ctx: EngineContext, state: State, tx: Tx, player: number, unitIds: unknown[]) => resolveCondemnChoice11e(ctx, state, tx, player, unitIds) as Dict,
  dismiss_condemn_prompt_11e: (ctx: EngineContext, state: State, tx: Tx, player: number) => dismissCondemnPrompt11e(ctx, state, tx, player) as Dict,
  get_pending_relic_setup_11e: (ctx: EngineContext, state: State, player: number, tx?: Tx) => getPendingRelicSetup11e(ctx, state, player, tx) as Dict,
  resolve_relic_setup_11e: (ctx: EngineContext, state: State, tx: Tx, player: number, featureIds: unknown[]) => resolveRelicSetup11e(ctx, state, tx, player, featureIds) as Dict,
  dismiss_relic_setup_11e: (ctx: EngineContext, state: State, tx: Tx, player: number) => dismissRelicSetup11e(ctx, state, tx, player) as Dict,
  get_vp_summary: (_ctx: EngineContext, state: State) => getVpSummary(state) as Dict,
});

/**
 * AIPlayer._on_secondary_requires_interaction (AIPlayer.gd:3434-3550): Godot's
 * AI answers a when-drawn interaction synchronously, inside the draw (signal
 * SecondaryMissionManager.when_drawn_requires_interaction), with no action
 * recorded: it calls resolve_marked_for_death / resolve_tempting_target /
 * resolve_beacon_unit itself. The engine calls the injected responder right
 * after the call that drew the card (the Command entry's draw, the 1CP
 * replace, New Orders) when the seat that must answer is an AI seat; the
 * choice itself is AI code (Phase 4, session AI4). A human seat answers with
 * the RESOLVE_* actions (dialog), as in Godot.
 */
export type SecondaryInteractionResponder = (ctx: EngineContext, state: State, tx: Tx, drawer: number, mission: Dict) => void;

/** The seat that answers a when-drawn interaction first (AIPlayer.gd:3453-3545): the opponent picks objectives / alpha targets, the drawer picks a Beacon unit. */
export function interactionResponder(interactionType: string, drawer: number): number {
  const opponent = drawer === 1 ? 2 : 1;
  return interactionType === 'drawer_selects_unit' ? drawer : opponent;
}

/**
 * Default responder. With ctx.decider the draw already asked it
 * (src/missions/secondary/deck.ts answerInteraction, inside the draw as
 * Godot's signal handler): a card still pending means the AI found no
 * candidate (AIPlayer._pick_* returned "" / no eligible units), and Godot
 * leaves it pending and the game goes on — so nothing to do. Without a
 * decider, an AI seat that must answer stops here (Phase 4); a human seat
 * answers by action (RESOLVE_*).
 */
export const UNPORTED_INTERACTION_RESPONDER: SecondaryInteractionResponder = (ctx, _state, _tx, drawer, mission) => {
  if (ctx.decider !== null) return;
  const type = String(mission.interaction_type ?? '');
  if (ctx.seats.isAi(interactionResponder(type, drawer))) unported('4 AI (session AI4)', 'AIPlayer._on_secondary_requires_interaction', `${String(mission.id ?? '?')} (${type}) drawn by P${drawer}`);
};

/** ctx.services.SecondaryInteractionResponder, else the default. */
export function interactionResponderOf(ctx: EngineContext): SecondaryInteractionResponder {
  return ctx.services.SecondaryInteractionResponder ?? UNPORTED_INTERACTION_RESPONDER;
}

/** The port the Command phase uses: ctx.services.CommandMissions over the wired 2.10 functions over the defaults. */
export function commandMissionsOf(ctx: EngineContext): CommandMissionsPort {
  const given = ctx.services.CommandMissions;
  return { ...UNPORTED_COMMAND_MISSIONS, ...SECONDARY_COMMAND_MISSIONS, ...PRIMARY_COMMAND_MISSIONS, ...(given ?? {}) };
}
