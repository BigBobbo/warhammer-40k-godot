// Godot test port (fight parity audit): tests/test_fight_cancel_selection_11e.gd —
// CANCEL_FIGHTER_SELECTION, backing out of a fight activation before any attacks are
// assigned (12.04), and FightSequencer.unselect_to_fight as the inverse of select_to_fight.
// Godot's fighter_selection_cancelled signal is UI-only (FightController); the engine's
// re-offer is the 'fight_selection' decision event, asserted in its place. Godot's direct
// member pokes (`phase.pending_attacks.append`, `phase.staged_fight_state = …`) are writes
// to phase_state.fight (setFp).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eligibleToFight, eligibleUnits, peekSelection, selectToFight, sequencerBegin, unselectToFight } from '../src/rules/fight-sequencer.ts';
import { fightGame, infantry } from './support/fight-harness.ts';
import type { Obj } from './support/fight-harness.ts';

/** Godot's _unit: one 32 mm INFANTRY model, T4 Sv4 W2. */
function unit(id: string, owner: number, x: number, y: number, flags: Obj = {}): Obj {
  const u = infantry(id, owner, x, y, flags, { stats: { toughness: 4, save: 4, wounds: 2 }, modelId: `${id}_m1` });
  Object.assign(u.models[0], { base_mm: 32, wounds: 2, current_wounds: 2 });
  return u;
}

/** Two engaged Fights First units of player 1 (both charged: the tutorial's Boyz + Warboss) and their enemy. */
function board(): Obj {
  return {
    BOYZ: unit('BOYZ', 1, 400, 400, { charged_this_turn: true, fights_first: true }),
    WARBOSS: unit('WARBOSS', 1, 400, 440, { charged_this_turn: true, fights_first: true }),
    GUARD: unit('GUARD', 2, 430, 420),
  };
}

const ofType = (acts: Obj[], t: string): Obj[] => acts.filter((a) => String(a.type) === t);

test('test_fight_cancel_selection_11e: FightSequencer.unselect_to_fight is the inverse of select_to_fight', () => {
  const g = fightGame(board());
  const env = g.rt().moveEnv;
  const b = g.state;
  let seq = sequencerBegin(env, b, 1);
  const beforePicker = seq.picker;
  assert.equal(beforePicker, 1, 'player 1 picks first');
  assert.deepEqual(eligibleUnits(env, seq, b, 1, true), ['BOYZ', 'WARBOSS'], 'both Fights First units are offered');

  seq = selectToFight(env, seq, 'WARBOSS', b).state;
  assert.ok(!eligibleToFight(env, seq, 'WARBOSS', b), 'selecting the Warboss takes him off the offer');
  assert.equal(seq.picker, 2, 'selecting hands the pick to the other player');

  seq = unselectToFight(seq, 'WARBOSS', b);
  assert.ok(eligibleToFight(env, seq, 'WARBOSS', b), 'un-selecting puts the Warboss back on the offer');
  assert.equal(seq.picker, beforePicker, 'un-selecting hands the pick back to his owner');
  assert.deepEqual(eligibleUnits(env, seq, b, 1, true), ['BOYZ', 'WARBOSS'], 'both units are offered again, as before the pick');
  const peek = peekSelection(env, seq, b);
  assert.ok(peek.player === 1 && peek.candidates.length === 2, `the peek agrees: ${JSON.stringify(peek)}`);

  seq = selectToFight(env, seq, 'BOYZ', b).state;
  assert.ok(!eligibleToFight(env, seq, 'BOYZ', b) && eligibleToFight(env, seq, 'WARBOSS', b), 'after the cancel a DIFFERENT unit can be selected instead');

  let seq2 = sequencerBegin(env, b, 1);
  seq2 = unselectToFight(seq2, 'GUARD', b);
  assert.ok(eligibleToFight(env, seq2, 'BOYZ', b) && eligibleToFight(env, seq2, 'GUARD', b), 'un-selecting a never-selected unit is a safe no-op');
});

test('test_fight_cancel_selection_11e: FightPhase.CANCEL_FIGHTER_SELECTION', () => {
  const g = fightGame(board());
  g.exec({ type: 'END_PILE_IN', player: 1 });
  g.exec({ type: 'END_PILE_IN', player: 2 });
  const offer = peekSelection(g.rt().moveEnv, g.fp().sequencer_11e!, g.state);
  assert.ok(!offer.done, `the Fight step is offering a selection: ${JSON.stringify(offer)}`);

  assert.equal(g.validate({ type: 'CANCEL_FIGHTER_SELECTION', unit_id: 'WARBOSS' }).valid, false, 'cancel is REFUSED with nothing activated');

  const sel = g.exec({ type: 'SELECT_FIGHTER', unit_id: 'WARBOSS', player: 1 });
  assert.ok(sel.success, String(sel.error ?? ''));
  assert.equal(g.fp().active_fighter_id, 'WARBOSS', 'the phase has an activation open');
  assert.deepEqual(ofType(g.available(), 'SELECT_FIGHTER'), [], 'the Boyz are NOT offered while the Warboss is activated');
  assert.equal(ofType(g.available(), 'CANCEL_FIGHTER_SELECTION').length, 1, 'but the way BACK is offered');
  assert.equal(g.validate({ type: 'CANCEL_FIGHTER_SELECTION', unit_id: 'BOYZ' }).valid, false, 'cancelling the WRONG unit is refused');

  const cancelled = g.exec({ type: 'CANCEL_FIGHTER_SELECTION', unit_id: 'WARBOSS', player: 1 });
  assert.ok(cancelled.success, String(cancelled.error ?? ''));
  // Godot: emit_signal("fighter_selection_cancelled", "WARBOSS") then _emit_fight_selection_required().
  const decisions = ((g.last?.events ?? []) as Obj[]).filter((e) => e.type === 'decision_required' && e.kind === 'fight_selection');
  assert.equal(decisions.length, 1, `the picker is put back on screen: ${JSON.stringify(g.last?.events)}`);
  assert.equal(g.fp().active_fighter_id, '', 'no activation is left open');
  assert.deepEqual([g.fp().pending_attacks, g.fp().confirmed_attacks], [[], []], 'nothing is staged');
  assert.ok(!(g.fp().units_that_fought as string[]).includes('WARBOSS'), 'the unit has NOT been marked as having fought');

  const reoffered = ofType(g.available(), 'SELECT_FIGHTER').map((a) => String(a.unit_id)).sort();
  assert.deepEqual(reoffered, ['BOYZ', 'WARBOSS'], 'BOTH units are offered again after the cancel');

  const resel = g.exec({ type: 'SELECT_FIGHTER', unit_id: 'BOYZ', player: 1 });
  assert.ok(resel.success && g.fp().active_fighter_id === 'BOYZ', 'a different unit can now be activated');

  // Once attacks are staged the back-out closes.
  g.setFp((L) => {
    (L.pending_attacks as Obj[]).push({ attacker: 'BOYZ', weapon: 'choppa_melee', target: 'GUARD' });
  });
  assert.equal(g.validate({ type: 'CANCEL_FIGHTER_SELECTION', unit_id: 'BOYZ' }).valid, false, 'cancel is REFUSED once attacks are assigned');
  assert.deepEqual(ofType(g.available(), 'CANCEL_FIGHTER_SELECTION'), [], 'and it is no longer offered');
  g.setFp((L) => {
    L.pending_attacks = [];
    L.staged_fight_state = { stage: 'hits_pending' };
  });
  assert.equal(g.validate({ type: 'CANCEL_FIGHTER_SELECTION', unit_id: 'BOYZ' }).valid, false, 'cancel is REFUSED once the dice are being resolved');
});
