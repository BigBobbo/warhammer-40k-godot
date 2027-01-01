// NetworkManager.validate_action layers 1-3 (autoloads/NetworkManager.gd:2766-2924):
//   1 schema      the action has a type
//   2 authority   the claimed player is the submitting seat (an action without
//                 `player` is attributed to the seat)
//   3 turn        the claimed player is the active player — unless the action
//                 type is exempt (reactive / alternating / roll-off / window
//                 actions) or the phase vouches for it (allows_cross_turn_action:
//                 the decider of a pending stratagem window / follow-up)
// Layer 4 (game rules) is the engine's own phase validation, run by dispatch.
// The host-only auto_timeout bypass (:2777) is the Room's `system` submit.

import type { Action, EngineContext, State } from '@w40k/engine/core';
import { allowsCrossTurnAction, getPendingStratagemWindowDecider } from '@w40k/engine/engine/windows';
import { Phase } from '@w40k/engine/state';
import type { Dict } from './protocol.ts';

/** validate_action's exempt_actions (:2784-2877): turn validation skipped, authority still enforced. */
export const TURN_EXEMPT_ACTIONS: ReadonlySet<string> = new Set([
  'END_DEPLOYMENT', 'END_PHASE', 'EMBARK_UNITS_DEPLOYMENT', 'PLACE_IN_RESERVES', 'APPLY_SAVES',
  'CHOOSE_DEPLOYMENT', 'CONFIRM_FIRST_TURN', 'APPLY_MELEE_SAVES',
  'DECLARE_LEADER_ATTACHMENT', 'DECLARE_TRANSPORT_EMBARKATION', 'DECLARE_RESERVES',
  'UNDECLARE_LEADER_ATTACHMENT', 'UNDECLARE_TRANSPORT_EMBARKATION', 'UNDECLARE_RESERVES',
  'SW11E_SPLIT_UNIT', 'CONFIRM_FORMATIONS', 'END_FORMATIONS',
  'SELECT_FIGHTER', 'SELECT_MELEE_WEAPON', 'PILE_IN', 'ASSIGN_ATTACKS', 'CONFIRM_AND_RESOLVE_ATTACKS', 'BATCH_FIGHT_ACTIONS',
  'ROLL_DICE', 'CONSOLIDATE', 'END_CONSOLIDATION', 'END_PILE_IN', 'SKIP_UNIT', 'HEROIC_INTERVENTION',
  'USE_HEROIC_INTERVENTION', 'DECLINE_HEROIC_INTERVENTION', 'HEROIC_INTERVENTION_CHARGE_ROLL',
  'APPLY_HEROIC_INTERVENTION_MOVE', 'ABORT_HEROIC_INTERVENTION_MOVE', 'END_FIGHT',
  'USE_EPIC_CHALLENGE', 'DECLINE_EPIC_CHALLENGE', 'USE_COUNTER_OFFENSIVE', 'DECLINE_COUNTER_OFFENSIVE',
  'USE_FIRE_OVERWATCH', 'DECLINE_FIRE_OVERWATCH', 'USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL',
  'USE_REACTIVE_STRATAGEM', 'DECLINE_REACTIVE_STRATAGEM', 'USE_WINDOW_STRATAGEM', 'DECLINE_WINDOW_STRATAGEM',
  'ORK11E_REACTIVE_MOVE_STAGE', 'ORK11E_REACTIVE_MOVE_AUTO', 'ORK11E_REACTIVE_MOVE_RESET',
  'ORK11E_REACTIVE_MOVE_REROLL', 'ORK11E_REACTIVE_MOVE_CONFIRM', 'ORK11E_REACTIVE_MOVE_SKIP',
  'REMOVE_MODEL_FOR_COHERENCY', 'ACROBATIC_ESCAPE_VANISH', 'DECLINE_ACROBATIC_ESCAPE_VANISH',
  'END_TURN_REDEPLOY', 'DECLINE_END_TURN_REDEPLOY',
]);

/**
 * The Fight phase's staged attack steps (engine fight/staged.ts — a TS addition: Godot's
 * FightPhase has no CONTINUE_* actions, so its exempt list cannot name them). Fights
 * alternate, so the fighter's owner is often not the active player: they are allowed from
 * the owner of the active fighter only (stricter than an exemption).
 */
export const FIGHT_STAGED_ACTIONS: ReadonlySet<string> = new Set(['CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'USE_FIGHT_REROLL']);

/** Fight steps of one fighter's activation: only its owner sends them (checked in FIGHT, before the turn rule). */
/** ... and those naming a unit (unit_id / actor_unit_id): only that unit's owner sends them. */
export const UNIT_OWNED_FIGHT_ACTIONS: ReadonlySet<string> = new Set(['ASSIGN_ATTACKS', 'SELECT_FIGHTER', 'SELECT_MELEE_WEAPON', 'PILE_IN', 'CONSOLIDATE', 'SKIP_UNIT']);
// BATCH_FIGHT_ACTIONS: the AttackAssignmentDialog's confirm (FightController sends ASSIGN_ATTACKS × n,
// CONFIRM_AND_RESOLVE_ATTACKS, ROLL_DICE as one batch): the active fighter's owner's, as its sub-actions are.
export const FIGHTER_OWNED_ACTIONS: ReadonlySet<string> = new Set(['CONFIRM_AND_RESOLVE_ATTACKS', 'ROLL_DICE', 'BATCH_FIGHT_ACTIONS', ...FIGHT_STAGED_ACTIONS, ...UNIT_OWNED_FIGHT_ACTIONS]);

function unitOwner(state: State, unitId: string): number {
  return unitId === '' ? -1 : Math.trunc(Number((state.units as Dict | undefined)?.[unitId]?.owner ?? -1));
}

/**
 * AIPlayer._staged_melee_reveal_defender: while an AI seat's melee attack waits on its staged
 * reveal (hits / wounds pending), Godot's AI stands aside for a HUMAN defender, whose dialog
 * continues it. The defender seat in that case, else 0.
 */
export function stagedRevealDefender(ctx: EngineContext, state: State): number {
  if (Number(state.meta?.phase) !== Phase.FIGHT) return 0;
  const staged = (state.phase_state as Dict | undefined)?.fight?.staged_fight_state as Dict | undefined;
  if (!staged || !['hits_pending', 'wounds_pending'].includes(String(staged.stage ?? ''))) return 0;
  const assignments = Array.isArray(staged.assignments) ? (staged.assignments as Dict[]) : [];
  const a = assignments[Math.trunc(Number(staged.current_index ?? 0))];
  if (!a) return 0;
  const attacker = unitOwner(state, String(a.attacker ?? ''));
  const defender = unitOwner(state, String(a.target ?? ''));
  return attacker > 0 && defender > 0 && ctx.seats.isAi(attacker) && !ctx.seats.isAi(defender) ? defender : 0;
}

/**
 * The owner of a reactive Normal move made in the opponent's Movement phase (MovementPhase._reactive_move_owner:
 * SWIFT AS THE EAGLE, Krump and Run, Scatter! ... — set while the move is open, 0 once it is confirmed or reset),
 * when that is not the active player, else 0. Godot's get_pending_stratagem_window_decider (:5910) names only
 * the _ork11e_reactive_move follow-up and NetworkManager waits on the active player otherwise; Godot has no
 * hot-seat cover, so this is the web room's own rule (Z3: SWIFT AS THE EAGLE left the cover on P1, whose screen
 * said "Waiting for Player 2 to finish the move").
 */
export function reactiveMoveOwner(state: State): number {
  if (Number(state.meta?.phase) !== Phase.MOVEMENT) return 0;
  const owner = Math.trunc(Number((state.phase_state as Dict | undefined)?.movement?._reactive_move_owner ?? 0)) || 0;
  return owner > 0 && owner !== Math.trunc(Number(state.meta?.active_player ?? 0)) ? owner : 0;
}

function activeFighterOwner(state: State): number {
  return unitOwner(state, String((state.phase_state as Dict | undefined)?.fight?.active_fighter_id ?? ''));
}

/**
 * A phase handler may vouch for an out-of-turn action beyond the window rule
 * (Godot overrides: MovementPhase.allows_cross_turn_action — Rapid Ingress and
 * reactive moves, :5930). Optional duck-typed hook on the PhaseHandler.
 */
interface CrossTurnHandler {
  allowsCrossTurnAction?(ctx: EngineContext, state: State, action: Dict): boolean;
}

/**
 * The seat a pending stratagem window / human follow-up waits on, as Godot asks the phase instance
 * (NetworkManager:3103-3116, 3176): the phase's get_pending_stratagem_window_decider override when it
 * has one (ShootingPhase :5492, MovementPhase :5910 — the player of a human reactive move in progress,
 * with no window open), else BasePhase's. Duck-typed PhaseHandler hook `pendingStratagemWindowDecider`
 * (Z4-3); 0 = nobody.
 */
export function windowDecider(ctx: EngineContext, state: State): number {
  const h = ctx.registry.get(Number(state.meta?.phase)) as { pendingStratagemWindowDecider?(ctx: EngineContext, state: State): number } | undefined;
  if (typeof h?.pendingStratagemWindowDecider === 'function') return Math.trunc(Number(h.pendingStratagemWindowDecider(ctx, state)) || 0);
  return getPendingStratagemWindowDecider(state);
}

export interface SeatValidation {
  valid: boolean;
  reason?: string;
  /** The action with `player` filled in (layer 2). */
  action: Dict;
}

/** Layers 1-3 for an action submitted by `seat`. */
export function validateSeatAction(ctx: EngineContext, state: State, action: Dict, seat: number, o: { skipTurn?: boolean } = {}): SeatValidation {
  if (action === null || typeof action !== 'object' || Array.isArray(action) || !('type' in action)) {
    return { valid: false, reason: 'Invalid action schema - missing type', action: {} };
  }
  const a: Dict = { ...action };
  const type = String(a.type ?? '');
  if (!('player' in a)) a.player = seat;
  const claimed = Math.trunc(Number(a.player ?? -1));
  if (claimed !== seat) return { valid: false, reason: `Player ID mismatch (claimed=${claimed}, expected=${seat})`, action: a };
  // FIGHT: the active fighter's attack steps and actions naming a unit belong to that unit's owner when
  // the owner is a HUMAN seat (Godot's exempt list lets either seat send them — fights alternate, the
  // engine does not check who resolves whose attacks — and its single AIPlayer acts for either AI seat:
  // kept for AI-owned units, so AI-vs-AI games replay as Godot plays them).
  if (Number(state.meta?.phase) === Phase.FIGHT && FIGHTER_OWNED_ACTIONS.has(type)) {
    const uid = String(a.unit_id ?? a.actor_unit_id ?? '');
    const owner = UNIT_OWNED_FIGHT_ACTIONS.has(type) ? (uid === '' ? -1 : unitOwner(state, uid)) : activeFighterOwner(state);
    if (owner > 0 && owner !== claimed && !ctx.seats.isAi(owner)) return { valid: false, reason: `Player ${owner}'s ${UNIT_OWNED_FIGHT_ACTIONS.has(type) ? 'unit' : 'fighter'}`, action: a };
  }
  // Unit-coherency removal (end of turn): networked, each seat removes models from its OWN units (Godot networked
  // ScoringController filters _coherency_removal_pending by entry.player; the action is turn-exempt).
  // A human owner's units are refused to the other seat; AI-owned units stay open, as for the fight.
  // Not networked (hot-seat): Godot's one dialog on the shared screen lists both players' units — no owner check.
  if (type === 'REMOVE_MODEL_FOR_COHERENCY' && (ctx.seats.networked !== false || ctx.seats.apart === true)) {
    const uid = String(a.unit_id ?? '');
    const owner = uid === '' ? -1 : unitOwner(state, uid);
    if (owner > 0 && owner !== claimed && !ctx.seats.isAi(owner)) return { valid: false, reason: `Player ${owner}'s unit`, action: a };
  }
  if (TURN_EXEMPT_ACTIONS.has(type) || o.skipTurn === true) return { valid: true, action: a };
  if (FIGHT_STAGED_ACTIONS.has(type) && Number(state.meta?.phase) === Phase.FIGHT && (claimed === activeFighterOwner(state) || claimed === stagedRevealDefender(ctx, state))) return { valid: true, action: a };
  const active = Math.trunc(Number(state.meta?.active_player ?? -1));
  if (claimed !== active) {
    const handler = ctx.registry.get(Number(state.meta?.phase)) as (CrossTurnHandler & object) | undefined;
    const vouched = allowsCrossTurnAction(state, a as Action) || handler?.allowsCrossTurnAction?.(ctx, state, a) === true;
    if (!vouched) return { valid: false, reason: 'Not your turn', action: a };
  }
  return { valid: true, action: a };
}
