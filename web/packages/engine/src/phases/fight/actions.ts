// FightPhase.get_available_actions (FightPhase.gd:4454-4659): the actions the
// UI / AI may send next, from the FightSequencer and the step state.

import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { godotDefect } from '../../engine/defects.ts';
import { isCommandRerollAvailable } from '../../stratagems/core/shooting-command.ts';
import { peekSelection } from '../../rules/fight-sequencer.ts';
import { FightRt, STEP_ACTIVE, get, gdInt, isEmpty } from './runtime.ts';
import type { Dict } from './runtime.ts';
import { EPIC_PENDING, consolidationEligibleUnits, counterOffensiveOfferUnits, endFightStatus, fightAttackerIsAi, forcedFightsPending, pileInEligibleUnits } from './flow.ts';

function rerollAvailable(rt: FightRt): boolean {
  if (fightAttackerIsAi(rt)) return false;
  const owner = gdInt(get(rt.unit(rt.L.active_fighter_id), 'owner', rt.currentPlayer()));
  return isCommandRerollAvailable(rt.ctx, rt.state, owner, rt.L.active_fighter_id).available;
}

/**
 * Which list to build. `offers` (default true): present the engine-only stand-ins for the two
 * signal-driven offers (the open EPIC CHALLENGE / COUNTER-OFFENSIVE answers) while they are open.
 * false is Godot's FightPhase.get_available_actions as such, which keeps no offer state and lists
 * the regular step actions (the next selection, ...) the whole time: the AI driver's view
 * (AIPlayer answers the offers through the signals; when its answer is refused — e.g. a
 * COUNTER-OFFENSIVE on a unit already targeted by a stratagem this phase, 15.01 — Godot's
 * main loop goes on with the next selection while the offer stays open).
 */
export type FightAvailableOptions = { offers?: boolean };

/** get_available_actions. `spec` is the fight phase's window spec (index.ts SPEC). */
export function fightAvailableActions(ctx: EngineContext, state: State, spec: ConstructorParameters<typeof FightRt>[3], opts: FightAvailableOptions = {}): Dict[] {
  const rt = new FightRt(ctx, state, null as unknown as Tx, spec);
  rt.dead = true;
  const out: Dict[] = [];
  const L = rt.L;
  if (L.awaiting_melee_saves) return [{ type: 'APPLY_MELEE_SAVES', description: 'Apply melee saves (interactive wound allocation)' }];
  // The open EPIC CHALLENGE offer (engine stand-in for Godot's epic_challenge_opportunity signal; see flow.ts EPIC_PENDING).
  const offers = opts.offers !== false;
  const epic = (L as unknown as Dict)[EPIC_PENDING] as Dict | undefined;
  if (offers && epic !== undefined && String(get(epic, 'unit_id', '')) === L.active_fighter_id) {
    const unitId = String(epic.unit_id);
    const player = gdInt(get(epic, 'player', 0));
    const characters = (get(epic, 'epic_challenge_characters', []) ?? []) as Dict[]; // more than one CHARACTER: one offer each (EPIC-ONE-MODEL fixed)
    return [
      ...characters.map((c) => ({ type: 'USE_EPIC_CHALLENGE', unit_id: unitId, character_id: c.unit_id, player, description: `EPIC CHALLENGE (1 CP): ${String(c.name)}'s melee attacks gain [PRECISION]` })),
      ...(characters.length > 0 ? [] : [{ type: 'USE_EPIC_CHALLENGE', unit_id: unitId, player, description: `EPIC CHALLENGE (1 CP): ${unitId}'s melee attacks gain [PRECISION]` }]),
      { type: 'DECLINE_EPIC_CHALLENGE', unit_id: unitId, player, description: 'Decline EPIC CHALLENGE' },
    ];
  }
  // The open COUNTER-OFFENSIVE offer (15.12). Godot presents it only through the
  // counter_offensive_opportunity signal / CounterOffensiveDialog (modal), and its
  // get_available_actions lists the next selection instead; the engine lists the
  // offer's answers, like the EPIC CHALLENGE offer above.
  if (offers && L.awaiting_counter_offensive) {
    const player = gdInt(L.counter_offensive_player);
    const offers: Dict[] = counterOffensiveOfferUnits(rt, player).map((u) => {
      const unitId = String(get(u, 'unit_id', ''));
      return { type: 'USE_COUNTER_OFFENSIVE', unit_id: unitId, player, description: `COUNTER-OFFENSIVE (2 CP): ${String(get(u, 'unit_name', unitId))} fights next` };
    });
    return [...offers, { type: 'DECLINE_COUNTER_OFFENSIVE', player, description: 'Decline COUNTER-OFFENSIVE' }];
  }
  const stage = String(get(L.staged_fight_state, 'stage', ''));
  if (stage === 'hits_pending') {
    out.push({ type: 'CONTINUE_TO_WOUNDS', description: 'Roll to wound for the paused weapon' });
    if (rerollAvailable(rt)) out.push({ type: 'USE_FIGHT_REROLL', payload: { stage: 'hits', die_index: 0 }, description: 'Command Re-roll (1 CP) — re-roll one hit die' });
    return out;
  }
  if (stage === 'wounds_pending') {
    out.push({ type: 'CONTINUE_TO_SAVES', description: 'Continue to saving throws for the paused weapon' });
    if (rerollAvailable(rt)) out.push({ type: 'USE_FIGHT_REROLL', payload: { stage: 'wounds', die_index: 0 }, description: 'Command Re-roll (1 CP) — re-roll one wound die' });
    return out;
  }
  if (L.pile_in_step_11e === STEP_ACTIVE) {
    for (const uid of pileInEligibleUnits(rt, L.piling_in_player_11e)) out.push({ type: 'PILE_IN', unit_id: uid, description: `Pile in with ${uid}` });
    out.push({ type: 'END_PILE_IN', player: L.piling_in_player_11e, description: `End Player ${L.piling_in_player_11e}'s pile-in` });
    return out;
  }
  if (L.consolidation_step_11e === STEP_ACTIVE && !forcedFightsPending(rt)) {
    for (const uid of consolidationEligibleUnits(rt, L.consolidating_player_11e)) out.push({ type: 'CONSOLIDATE', unit_id: uid, description: `Consolidate ${uid}` });
    out.push({ type: 'END_CONSOLIDATION', player: L.consolidating_player_11e, description: `End Player ${L.consolidating_player_11e}'s consolidation` });
    return out;
  }
  const seq = L.sequencer_11e;
  if (seq !== null && L.active_fighter_id === '') {
    const sel = peekSelection(rt.moveEnv, seq, state);
    if (!sel.done) for (const c of sel.candidates) out.push({ type: 'SELECT_FIGHTER', unit_id: c, player: sel.player, description: `Select ${c} to fight (${sel.step} step, 12.04)` });
  }
  if (L.active_fighter_id !== '' && L.pending_attacks.length === 0) {
    if (L.overrun_pile_in_unit_11e === L.active_fighter_id) out.push({ type: 'PILE_IN', unit_id: L.active_fighter_id, description: `Pile in with ${L.active_fighter_id}` });
    out.push({ type: 'ASSIGN_ATTACKS_UI', unit_id: L.active_fighter_id, description: 'Assign attacks' });
    if (L.confirmed_attacks.length === 0 && isEmpty(L.staged_fight_state) && !L.awaiting_melee_saves) {
      out.push({ type: 'CANCEL_FIGHTER_SELECTION', unit_id: L.active_fighter_id, player: gdInt(get(rt.unit(L.active_fighter_id), 'owner', rt.currentPlayer())), description: `Pick a different unit to fight instead of ${L.active_fighter_id}` });
    }
  }
  if (L.pending_attacks.length > 0) out.push({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', description: 'Confirm attacks' });
  if (L.confirmed_attacks.length > 0 && L.pending_attacks.length === 0) out.push({ type: 'ROLL_DICE', description: 'Roll dice' });
  const st = endFightStatus(rt);
  // GODOT DEFECT Y6-5: offered while an Engaging Consolidation's forced fights (12.08) are pending,
  // which _validate_end_fight refuses (FightPhase.gd:4609 vs :5310). Copied; fixed: not offered then.
  const forcedOpen = !godotDefect(rt.ctx, 'Y6-5') && forcedFightsPending(rt); // GODOT DEFECT Y6-5 fixed
  if (L.active_fighter_id === '' && !L.awaiting_sweeping_advance && !L.awaiting_acrobatic_escape && !forcedOpen) {
    if (st.step_over) out.push({ type: 'END_FIGHT', description: 'End Fight Phase' });
    else if (st.can_pass) out.push({ type: 'END_FIGHT', player: st.selecting_player, pass: true, description: 'Pass — every eligible unit is more than 5" from all enemy units' });
  }
  if (L.awaiting_sweeping_advance && L.sweeping_advance_pending_units.length > 0) {
    const u = L.sweeping_advance_pending_units[0] as Dict;
    out.push({ type: 'SWEEPING_ADVANCE', unit_id: u.unit_id, in_engagement: u.in_engagement, move_distance: u.move_distance, description: `Sweeping Advance: ${u.unit_name}` });
    out.push({ type: 'DECLINE_SWEEPING_ADVANCE', unit_id: u.unit_id, description: `Decline Sweeping Advance: ${u.unit_name}` });
  }
  if (L.awaiting_acrobatic_escape && L.acrobatic_escape_pending_units.length > 0) {
    const u = L.acrobatic_escape_pending_units[0] as Dict;
    out.push({ type: 'ACROBATIC_ESCAPE', unit_id: u.unit_id, move_distance: u.move_distance, description: `Acrobatic Escape: ${u.unit_name} (D6 = ${u.move_distance}")` });
    out.push({ type: 'DECLINE_ACROBATIC_ESCAPE', unit_id: u.unit_id, description: `Decline Acrobatic Escape: ${u.unit_name}` });
  }
  return out;
}
