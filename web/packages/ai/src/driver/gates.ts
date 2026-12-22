// AIPlayer's acting-player gates (AIPlayer.gd:356-630) as pure reads of the
// state (plan §2.3 rule 1: Godot's live phase-instance fields are
// state.phase_state.<section> in the TS engine, same field names). AI4.
//
// In AI-vs-AI every "human" gate is false; what matters is WHO acts:
//   _get_fight_phase_selecting_player  (pile-in / consolidate halves, the 12.04 sequencer)
//   _get_pending_reactive_window_player (Charge-phase HI / Fire Overwatch windows)

import type { EngineContext, State } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import { hasEligible, peekSelection } from '@w40k/engine/rules/fight-sequencer';
import { engagementDeps, createTargetingMemo } from '@w40k/engine/targeting';
import { getPendingStratagemWindowDecider } from '@w40k/engine/engine/windows';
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

/** FightPhase._forced_fights_pending_11e */
function forcedFightsPending(engine: EngineContext, state: State, fp: Dict): boolean {
  if (Number(fp.consolidation_step_11e ?? 0) !== STEP_ACTIVE) return false;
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

/** BasePhase.get_pending_stratagem_window_decider (0 = none): engine windows API. */
export function pendingWindowDecider(state: State): number {
  return state.phase_state?.base === undefined ? 0 : getPendingStratagemWindowDecider(state);
}
