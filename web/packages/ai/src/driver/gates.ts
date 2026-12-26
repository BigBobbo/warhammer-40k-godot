// AIPlayer's acting-player gates (AIPlayer.gd:356-630) as pure reads of the
// state (plan §2.3 rule 1: Godot's live phase-instance fields are
// state.phase_state.<section> in the TS engine, same field names). AI4.
//
// In AI-vs-AI every "human" gate is false (the human gates are at the end); what matters is WHO acts:
//   _get_fight_phase_selecting_player  (pile-in / consolidate halves, the 12.04 sequencer)
//   _get_pending_reactive_window_player (Charge-phase HI / Fire Overwatch windows)

import type { EngineContext, State } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import { hasEligible, peekSelection } from '@w40k/engine/rules/fight-sequencer';
import { engagementDeps, createTargetingMemo } from '@w40k/engine/targeting';
import { getPendingStratagemWindowDecider } from '@w40k/engine/engine/windows';
import { phaseSection } from '@w40k/engine/phases/state';
import { answerableInteractions } from '@w40k/engine/missions/secondary';
import { godotDefect } from '@w40k/engine/engine';
import type { Dict } from '../gd.ts';

/** FightPhase.ConsolidationStep11e / PileInStep11e: ACTIVE = 1. */
const STEP_ACTIVE = 1;

function section(state: State, name: string): Dict | null {
  const ps = state.phase_state;
  if (ps === null || typeof ps !== 'object') return null;
  const s = (ps as Dict)[name];
  return s !== null && typeof s === 'object' ? (s as Dict) : null;
}

function moveEnv(engine: EngineContext, state: State) {
  return { ctx: engine, state, eng: engagementDeps({ memo: createTargetingMemo(), env: { ctx: engine, state } }) };
}

/**
 * FightPhase._forced_fights_pending_11e. GODOT DEFECT Y6-7 fixed (as the engine's flow.ts): a running activation is a
 * pending forced fight, so its owner acts (cf_g01 desktop fixed seq 581: P1's Custodian Guard D, engaged by P2's
 * consolidation, selected and then idle — the gate named P2, the consolidating player).
 */
function forcedFightsPending(engine: EngineContext, state: State, fp: Dict): boolean {
  if (Number(fp.consolidation_step_11e ?? 0) !== STEP_ACTIVE) return false;
  if (!godotDefect(engine, 'Y6-7') && String(fp.active_fighter_id ?? '') !== '') return true;
  return fp.sequencer_11e !== null && fp.sequencer_11e !== undefined && hasEligible(moveEnv(engine, state), fp.sequencer_11e as never, state);
}

/** AIPlayer._get_fight_phase_selecting_player (-1 outside the Fight phase). */
export function fightSelectingPlayer(engine: EngineContext, state: State): number {
  if (Number(state.meta?.phase) !== Phase.FIGHT) return -1;
  const fp = section(state, 'fight');
  if (fp === null) return -1;
  if (Number(fp.consolidation_step_11e ?? 0) === STEP_ACTIVE && Number(fp.consolidating_player_11e ?? 0) > 0 && !forcedFightsPending(engine, state, fp)) {
    return Number(fp.consolidating_player_11e);
  }
  if (Number(fp.pile_in_step_11e ?? 0) === STEP_ACTIVE && Number(fp.piling_in_player_11e ?? 0) > 0) return Number(fp.piling_in_player_11e);
  if (fp.sequencer_11e !== null && fp.sequencer_11e !== undefined && String(fp.active_fighter_id ?? '') === '') {
    const sel = peekSelection(moveEnv(engine, state), fp.sequencer_11e as never, state) as unknown as Dict;
    if (!(sel.done ?? true) && Number(sel.player ?? 0) > 0) return Number(sel.player);
  }
  if (fp.current_selecting_player !== undefined) return Number(fp.current_selecting_player);
  return -1;
}

/** AIPlayer._get_pending_reactive_window_player (0 = none). */
export function pendingReactiveWindowPlayer(state: State): number {
  const cp = Number(state.meta?.phase) === Phase.CHARGE ? section(state, 'charge') : null;
  if (cp === null) return 0;
  if (cp.awaiting_heroic_intervention === true) return Number(cp.heroic_intervention_player ?? 0);
  const hiPending = cp.heroic_intervention_pending_charge;
  if (String(cp.heroic_intervention_unit_id ?? '') !== '' && hiPending !== null && typeof hiPending === 'object' && Object.keys(hiPending).length > 0) {
    return Number(cp.heroic_intervention_player ?? 0);
  }
  if (cp.awaiting_fire_overwatch === true) return Number(cp.fire_overwatch_player ?? 0);
  return 0;
}

/** AIPlayer._ai_suppressed_for_roll_off */
export function suppressedForRollOff(state: State, isAi: (p: number) => boolean): boolean {
  const phase = Number(state.meta?.phase);
  if (phase !== Phase.ROLL_OFF && phase !== Phase.FIRST_TURN_ROLLOFF) return false;
  return !isAi(1) || !isAi(2);
}

/**
 * phase.get_pending_stratagem_window_decider() (0 = none): BasePhase's (the engine windows API),
 * then the phase overrides AIPlayer sees through the same call:
 *   MovementPhase.gd:5910  _ork11e_reactive_move.player, _ork11e_assault_disembark.player
 *                          (READIED BRAWLERS), _snap_saves.defender
 *   ShootingPhase.gd:5492  _ork11e_followup.player
 * Read from the phase members' state sections (phase_state.movement / .shooting).
 */
export function pendingWindowDecider(state: State): number {
  const decider = state.phase_state?.base === undefined ? 0 : getPendingStratagemWindowDecider(state);
  if (decider > 0) return decider;
  const phase = Number(state.meta?.phase);
  const nonEmpty = (v: unknown): v is { [k: string]: unknown } => v !== null && typeof v === 'object' && Object.keys(v).length > 0;
  if (phase === Phase.MOVEMENT) {
    const mv = (state.phase_state?.movement ?? {}) as { [k: string]: unknown };
    if (nonEmpty(mv._ork11e_reactive_move)) return Math.trunc(Number(mv._ork11e_reactive_move.player ?? 0));
    if (nonEmpty(mv._ork11e_assault_disembark)) return Math.trunc(Number(mv._ork11e_assault_disembark.player ?? 0));
    if (nonEmpty(mv._snap_saves)) return Math.trunc(Number(mv._snap_saves.defender ?? 0));
  } else if (phase === Phase.SHOOTING) {
    const sh = (state.phase_state?.shooting ?? {}) as { [k: string]: unknown };
    if (nonEmpty(sh._ork11e_followup)) return Math.trunc(Number(sh._ork11e_followup.player ?? 0));
  }
  return 0;
}

// ---- human seats (local / online human-vs-AI): the gates AIPlayer._evaluate_and_act
// idles on while a HUMAN owes a decision the AI must not make for them.

/** The current phase's phase_state section (Godot's current_phase_instance fields). */
function currentSection(state: State): Dict | null {
  const name = phaseSection(Number(state.meta?.phase));
  return name === null ? null : section(state, name);
}

/** GameState.get_unit(id).owner, or null when there is no such unit. */
function unitOwner(state: State, id: string): number | null {
  const u = ((state.units ?? {}) as { [id: string]: { owner?: unknown } | null | undefined })[id];
  return u === undefined || u === null || Object.keys(u).length === 0 ? null : Number(u.owner ?? 0);
}

/** AIPlayer._save_data_defender */
function saveDataDefender(state: State, list: unknown): number {
  if (!Array.isArray(list)) return 0;
  for (const sd of list) {
    const owner = unitOwner(state, String((sd as { target_unit_id?: unknown } | null)?.target_unit_id ?? ''));
    if (owner !== null) return owner;
  }
  return 0;
}

/**
 * The owner of the current phase's unresolved save batches (pending_save_data, or the Fight
 * phase's pending melee saves), 0 when none: whoever rolls those saves.
 */
/**
 * The owner of the unit whose attack left the current phase's unresolved save batches (the first batch's
 * shooter_unit_id / attacker_unit_id), 0 when the batch does not say. Fire Overwatch's snap shots in the
 * Movement / Charge phase: the shooter is the NON-active player and the target the active player's unit.
 */
export function pendingSavesAttacker(state: State): number {
  const ph = currentSection(state) ?? {};
  const list = Array.isArray(ph.pending_save_data) && ph.pending_save_data.length > 0
    ? ph.pending_save_data
    : ph.awaiting_melee_saves === true && Array.isArray(ph.pending_melee_save_data) ? ph.pending_melee_save_data : [];
  for (const sd of list as Dict[]) {
    const owner = unitOwner(state, String(sd?.shooter_unit_id ?? sd?.attacker_unit_id ?? ''));
    if (owner !== null) return owner;
  }
  return 0;
}

export function pendingSavesDefender(state: State): number {
  const ph = currentSection(state) ?? {};
  if (Array.isArray(ph.pending_save_data) && ph.pending_save_data.length > 0) return saveDataDefender(state, ph.pending_save_data);
  if (ph.awaiting_melee_saves === true && Array.isArray(ph.pending_melee_save_data) && ph.pending_melee_save_data.length > 0) return saveDataDefender(state, ph.pending_melee_save_data);
  return 0;
}

/** AIPlayer._staged_melee_reveal_defender */
function stagedMeleeRevealDefender(state: State, ph: Dict): number {
  const staged = ph.staged_fight_state as Dict | null | undefined;
  if (staged === null || staged === undefined || typeof staged !== 'object' || Array.isArray(staged)) return 0;
  if (!['hits_pending', 'wounds_pending'].includes(String(staged.stage ?? ''))) return 0;
  const assignments = Array.isArray(staged.assignments) ? staged.assignments : [];
  const idx = Math.trunc(Number(staged.current_index ?? 0));
  if (idx < 0 || idx >= assignments.length) return 0;
  return unitOwner(state, String((assignments[idx] as Dict)?.target ?? '')) ?? 0;
}

/**
 * AIPlayer._human_defender_window_pending: the HUMAN owner of a pending
 * stratagem window, shooting/fight reactive window or interactive save
 * allocation (0 when none, or when its owner is an AI).
 */
export function humanDefenderWindowPending(state: State, isAi: (p: number) => boolean): number {
  const ph = currentSection(state) ?? {};
  let owner = 0;
  const decider = pendingWindowDecider(state);
  if (decider > 0) owner = decider;
  else if (ph.awaiting_reactive_stratagem === true) owner = Number(state.meta?.active_player) === 1 ? 2 : 1;
  else if (Array.isArray(ph.pending_save_data) && ph.pending_save_data.length > 0) owner = saveDataDefender(state, ph.pending_save_data);
  else if (ph.awaiting_melee_saves === true && Array.isArray(ph.pending_melee_save_data) && ph.pending_melee_save_data.length > 0) owner = saveDataDefender(state, ph.pending_melee_save_data);
  else owner = stagedMeleeRevealDefender(state, ph);
  return owner > 0 && !isAi(owner) ? owner : 0;
}

/**
 * AIPlayer._human_fight_turn_pending: the HUMAN who owns the current Fight-phase
 * step (their half of Pile In / Consolidate, their fighter mid-activation, their
 * selection), 0 otherwise.
 */
export function humanFightTurnPending(engine: EngineContext, state: State, isAi: (p: number) => boolean): number {
  if (Number(state.meta?.phase) !== Phase.FIGHT) return 0;
  const fp = section(state, 'fight');
  if (fp === null) return 0;
  if (Number(fp.pile_in_step_11e ?? 0) === STEP_ACTIVE) {
    const pp = Number(fp.piling_in_player_11e ?? 0);
    return pp > 0 && !isAi(pp) ? pp : 0;
  }
  if (Number(fp.consolidation_step_11e ?? 0) === STEP_ACTIVE && !forcedFightsPending(engine, state, fp)) {
    const cp = Number(fp.consolidating_player_11e ?? 0);
    return cp > 0 && !isAi(cp) ? cp : 0;
  }
  if (fp.sequencer_11e !== null && fp.sequencer_11e !== undefined) {
    const active = String(fp.active_fighter_id ?? '');
    if (active !== '') {
      const owner = unitOwner(state, active) ?? 0;
      if (owner > 0 && !isAi(owner)) return owner;
    } else {
      const sel = peekSelection(moveEnv(engine, state), fp.sequencer_11e as never, state) as unknown as Dict;
      if (!(sel.done ?? true)) {
        const sp = Number(sel.player ?? 0);
        if (sp > 0 && !isAi(sp)) return sp;
      }
    }
  }
  return 0;
}

/**
 * AIPlayer._human_secondary_interaction_pending, over the cards a human can answer NOW: in the web a when-drawn card is
 * answered only in its drawer's Command phase (the room's rule, inDrawersCommand). Godot's loop takes every pending
 * card at any time, because its human can answer the dialog whenever; here a card left pending at the human's
 * END_COMMAND (Beacon) held the AI idle through its own turn while the room refused the human's answer: a deadlock
 * (calc e2e-calc-whatif, "the AI seat (Player 2) acts"). Not a GODOT DEFECT switch: the web room makes the rule, both
 * profiles need it. AI-vs-AI never reaches it (no human seat).
 */
export function humanSecondaryInteractionPending(state: State, isAi: (p: number) => boolean): boolean {
  for (const p of answerableInteractions(state as Dict)) {
    if (!isAi(p.responder)) return true;
    // Marked for Death: after an AI opponent picks alphas, a HUMAN drawer still owes the gamma pick
    if (p.interaction_type === 'opponent_selects_units' && !isAi(p.player)) return true;
  }
  return false;
}

/**
 * The seat the game waits on now, given the game's AI seats: a pending stratagem
 * window's decider, a when-drawn card's responder, a HUMAN owning the Fight
 * phase's step (their fighter, their selection, their half of Pile In /
 * Consolidate) or a HUMAN defender's window / save allocation / staged reveal
 * (AIPlayer._evaluate_and_act's gates, in its order), a Charge reactive
 * window's owner, the Fight phase's selecting player, else the active player.
 * A UI lets a human act only when this is them.
 */
export function decisionOwner(engine: EngineContext, state: State, isAi: (p: number) => boolean): number {
  const window = pendingWindowDecider(state);
  if (window > 0) return window;
  // (a card is answered only in its drawer's Command phase: answerableInteractions, as humanSecondaryInteractionPending)
  const interaction = answerableInteractions(state as Dict)[0];
  if (interaction !== undefined) return interaction.responder;
  const fight = humanFightTurnPending(engine, state, isAi);
  if (fight > 0) return fight;
  const defender = humanDefenderWindowPending(state, isAi);
  if (defender > 0) return defender;
  const reactive = pendingReactiveWindowPlayer(state);
  if (reactive > 0) return reactive;
  const selecting = fightSelectingPlayer(engine, state);
  if (selecting > 0) return selecting;
  return Number(state.meta?.active_player ?? 0);
}

/**
 * An activation's attack steps (Y6 fightSeatGate, engine phases/fight/preview.ts: only the active
 * fighter's controller sends them — FightController's attack panel; Godot's rules layer accepts
 * them from either seat, GODOT DEFECT Y6-6).
 */
export const ACTIVATION_STEPS: ReadonlySet<string> = new Set(['SELECT_MELEE_WEAPON', 'ASSIGN_ATTACKS', 'CONFIRM_AND_RESOLVE_ATTACKS', 'ROLL_DICE', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'USE_FIGHT_REROLL', 'CANCEL_FIGHTER_SELECTION']);

/** The owner of the Fight phase's fighter mid-activation (0 when none). */
export function activeFighterOwner(state: State): number {
  if (Number(state.meta?.phase) !== Phase.FIGHT) return 0;
  const id = String(section(state, 'fight')?.active_fighter_id ?? '');
  return id === '' ? 0 : (unitOwner(state, id) ?? 0);
}
