// Godot test ports for checklist 2.15 (phases/fight): the asserts of
//   tests/test_iss066_fight_phase_wiring.gd
//   tests/test_global_pile_in_11e.gd
//   tests/test_global_consolidation_11e.gd
//   tests/test_fight_selection_no_dupe_ff_11e.gd
//   tests/test_consolidate_objective_choice_11e.gd
//   tests/unit/test_counter_offensive.gd
//   tests/unit/test_epic_challenge.gd
//   tests/test_enemy_swing_staged_11e.gd
// driven through the real engine pipeline (dispatch) on the boards the Godot
// tests build. The engine is 11th edition only: the Godot tests' "edition 10
// runs the 11e path too" sections are ported as the same 11e checks on a fresh
// board. Godot's direct member pokes (`fp.sequencer_11e.mark_fought(...)`,
// `fp.active_fighter_id = ...`) become writes to phase_state.fight.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markFought } from '../src/rules/fight-sequencer.ts';
import { eligibleToFight } from '../src/rules/fight-sequencer.ts';
import { isUnitEngaged } from '../src/rules/engagement.ts';
import { getMoveType } from '../src/rules/movetypes/registry.ts';
import * as V from '../src/phases/fight/validate.ts';
import { STEP_ACTIVE, STEP_DONE } from '../src/phases/fight/runtime.ts';
import { buildFightSelectionDialogDataInternal, consolidationEligibleUnits, forcedFightsPending, pileInEligibleUnits } from '../src/phases/fight/flow.ts';
import { fightGame, infantry } from './support/fight-harness.ts';
import type { Obj } from './support/fight-harness.ts';

const pos = (x: number, y: number): Obj => ({ x, y });
const types = (acts: Obj[]): string[] => acts.map((a) => String(a.type));
const errs = (v: { errors?: string[] }): string => JSON.stringify(v.errors ?? []);

// ── test_iss066_fight_phase_wiring.gd ─────────────────────────────────

function iss066Board(): Obj {
  return {
    U_A: infantry('U_A', 1, 500, 500, {}, { name: 'Fighters', modelId: 'm0' }),
    U_B: infantry('U_B', 2, 560, 500, {}, { name: 'Enemy', modelId: 'e0' }),
    U_C: infantry('U_C', 1, 200, 200, {}, { name: 'Bystanders', modelId: 'c0' }),
  };
}

test('test_iss066_fight_phase_wiring: the PileInMove / ConsolidationMove templates are authoritative', () => {
  const g = fightGame(iss066Board());
  g.setFp((L) => (L.active_fighter_id = 'U_C'));
  const inel = V.validatePileIn(g.rt(), { unit_id: 'U_C', movements: {} });
  assert.ok(!inel.valid && errs(inel).includes('not engaged'), errs(inel));
  g.setFp((L) => (L.active_fighter_id = 'U_A'));
  const toward = V.validatePileIn(g.rt(), { unit_id: 'U_A', movements: { '0': pos(518, 500) } });
  assert.ok(toward.valid, errs(toward));
  const away = V.validatePileIn(g.rt(), { unit_id: 'U_A', movements: { '0': pos(480, 500) } });
  assert.ok(!away.valid && errs(away).includes('closer'), errs(away));
  const consol = getMoveType('consolidation')!;
  assert.equal(consol.selectMode(g.rt().moveEnv, 'U_A', g.state).mode, 'ongoing');
  g.setFp((L) => {
    L.active_fighter_id = '';
    L.pending_attacks = [];
  });
  g.exec({ type: 'END_PILE_IN', player: 1 });
  g.exec({ type: 'END_PILE_IN', player: 2 });
  g.setFp((L) => {
    L.sequencer_11e = markFought(markFought(L.sequencer_11e!, 'U_A'), 'U_B');
  });
  g.exec({ type: 'END_FIGHT', player: 1 });
  assert.equal(g.fp().consolidation_step_11e, STEP_ACTIVE, 'END_FIGHT enters the global Consolidate step (12.07)');
  const ct = V.validateConsolidate(g.rt(), { unit_id: 'U_A', movements: { '0': pos(518, 500) } });
  assert.ok(ct.valid, errs(ct));
  const ca = V.validateConsolidate(g.rt(), { unit_id: 'U_A', movements: { '0': pos(480, 500) } });
  assert.ok(!ca.valid && errs(ca).includes('closer'), errs(ca));
  const ce = V.validateConsolidate(g.rt(), { unit_id: 'U_A', movements: {} });
  assert.ok(ce.valid, errs(ce));
  // "edition 10": the same template veto on a fresh board
  const g10 = fightGame(iss066Board());
  g10.setFp((L) => (L.active_fighter_id = 'U_C'));
  const v10 = V.validatePileIn(g10.rt(), { unit_id: 'U_C', movements: {} });
  assert.ok(!v10.valid && errs(v10).includes('not engaged'), errs(v10));
});

// ── test_global_pile_in_11e.gd ─────────────────────────────────────────

function pileInBoard(): Obj {
  return {
    U_A: infantry('U_A', 1, 500, 500, {}, { name: 'Fighters', modelId: 'm0' }),
    U_B: infantry('U_B', 2, 560, 500, {}, { name: 'Enemy', modelId: 'e0' }),
    U_C: infantry('U_C', 1, 200, 200, {}, { name: 'Bystanders', modelId: 'c0' }),
    U_E: infantry('U_E', 1, 800, 800, { charged_this_turn: true }, { name: 'Chargers', modelId: 'g0' }),
    U_D: infantry('U_D', 2, 939, 800, {}, { name: 'Loiterers', modelId: 'd0' }),
  };
}

test('test_global_pile_in_11e: the global Pile In step and the distinct overrun fight', () => {
  const g = fightGame(pileInBoard());
  const fp = g.fp;
  assert.equal(fp().pile_in_step_11e, STEP_ACTIVE, 'Pile In step is ACTIVE on phase entry');
  assert.equal(fp().piling_in_player_11e, 1, 'active player (1) piles in first (12.02)');
  const pending = Object.keys(fp()._pending_pile_in_step_data.eligible_units ?? {});
  assert.ok(pending.includes('U_A') && pending.includes('U_E') && !pending.includes('U_C'), JSON.stringify(pending));
  const sel = g.validate({ type: 'SELECT_FIGHTER', unit_id: 'U_A' });
  assert.ok(!sel.valid && errs(sel).includes('12.02'), errs(sel));

  const theirs = V.validatePileIn(g.rt(), { unit_id: 'U_B', movements: {} });
  assert.ok(!theirs.valid, errs(theirs));
  const ra = g.exec({ type: 'PILE_IN', unit_id: 'U_A', movements: { '0': pos(510, 500) }, player: 1 });
  assert.ok(ra.success, JSON.stringify(ra));
  assert.equal(g.state.units.U_A.models[0].position.x, 510.0);
  const again = V.validatePileIn(g.rt(), { unit_id: 'U_A', movements: {} });
  assert.ok(!again.valid && errs(again).includes('12.02'), errs(again));

  const re = g.exec({ type: 'PILE_IN', unit_id: 'U_E', movements: { '0': pos(860, 800) }, player: 1 });
  assert.ok(re.success, JSON.stringify(re));
  assert.ok(isUnitEngaged('U_E', g.state), 'U_E is now engaged');
  assert.ok(g.state.units.U_D.flags.was_eligible_to_fight, 'newly-engaged U_D became fight-eligible (stamped for 12.08 too)');

  assert.ok(fp().pile_in_step_11e === STEP_ACTIVE && fp().piling_in_player_11e === 2, 'P1 auto-passed — step passed to Player 2');
  const p2 = pileInEligibleUnits(g.rt(), 2);
  assert.ok(p2.includes('U_B') && p2.includes('U_D'), JSON.stringify(p2));
  const rend2 = g.exec({ type: 'END_PILE_IN', player: 2 });
  assert.ok(rend2.success, JSON.stringify(rend2));
  assert.equal(fp().pile_in_step_11e, STEP_DONE, 'Pile In step DONE — the Fight step begins');
  assert.ok(rend2.trigger_fight_selection, 'fight selection was offered when the step finished');

  assert.ok(fp().sequencer_11e!.engaged_at_step_start.U_E, 'Fight step snapshot taken after the pile-ins: U_E engaged at step start');
  const rse = g.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_E', player: 1 });
  assert.ok(rse.success, JSON.stringify(rse));
  assert.ok(rse.trigger_attack_assignment && !rse.trigger_pile_in, 'U_E makes a NORMAL fight — no overrun pile-in (12.05)');
  assert.ok(!g.state.units.U_E.flags.selected_for_overrun_fight, 'no overrun flag stamped');
  assert.ok(!types(g.available()).includes('PILE_IN'), 'no PILE_IN offered during U_E\'s normal fight');
  const rsk = g.exec({ type: 'SKIP_UNIT', unit_id: 'U_E', player: 1 });
  assert.ok(rsk.success, JSON.stringify(rsk));
  const rsb = g.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_B', player: 2 });
  assert.ok(rsb.success, JSON.stringify(rsb));
  assert.ok(rsb.trigger_attack_assignment && !rsb.trigger_pile_in, 'engaged-from-start U_B makes a NORMAL fight (12.05)');
  assert.ok(!types(g.available()).includes('PILE_IN'));

  // "edition 10": the 11e step on a fresh board
  const g10 = fightGame(pileInBoard());
  assert.equal(g10.fp().pile_in_step_11e, STEP_ACTIVE);
  assert.ok(!g10.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_B' }).success, 'SELECT_FIGHTER refused until the Pile In step is over');
});

// ── test_global_consolidation_11e.gd ──────────────────────────────────

test('test_global_consolidation_11e: the global Consolidate step (12.07-12.08)', () => {
  const g = fightGame(pileInBoard());
  const fp = g.fp;
  g.exec({ type: 'END_PILE_IN', player: 1 });
  g.exec({ type: 'END_PILE_IN', player: 2 });
  assert.equal(fp().pile_in_step_11e, STEP_DONE);
  const u = g.state.units;
  assert.ok(u.U_A.flags.was_eligible_to_fight, 'engaged unit U_A stamped');
  assert.ok(u.U_B.flags.was_eligible_to_fight, 'engaged enemy U_B stamped');
  assert.ok(u.U_E.flags.was_eligible_to_fight, 'unengaged charger U_E stamped');
  assert.ok(!u.U_C.flags.was_eligible_to_fight, 'bystander U_C NOT stamped');
  assert.ok(!u.U_D.flags.was_eligible_to_fight, 'loiterer U_D NOT stamped (yet)');
  const early = V.validateConsolidate(g.rt(), { unit_id: 'U_A', movements: {} });
  assert.ok(!early.valid && errs(early).includes('12.07'), errs(early));

  g.setFp((L) => {
    let s = L.sequencer_11e!;
    for (const id of ['U_A', 'U_B', 'U_E']) s = markFought(s, id);
    L.sequencer_11e = s;
  });
  assert.ok(types(g.available()).includes('END_FIGHT'), 'END_FIGHT offered once the sequencer reports the fight step done');
  const rend = g.exec({ type: 'END_FIGHT', player: 1 });
  assert.ok(rend.success, JSON.stringify(rend));
  assert.equal(fp().consolidation_step_11e, STEP_ACTIVE, 'Consolidate step is ACTIVE (phase did not complete)');
  assert.equal(fp().consolidating_player_11e, 1, 'active player (1) consolidates first (12.07)');
  assert.ok(rend.trigger_consolidation_selection);
  const du = Object.keys(rend.consolidation_selection_data?.eligible_units ?? {});
  assert.ok(du.includes('U_A') && du.includes('U_E') && !du.includes('U_C'), JSON.stringify(du));
  const st: Obj = {};
  for (const a of g.available()) st[a.type] = (st[a.type] ?? 0) + 1;
  assert.ok(st.CONSOLIDATE === 2 && st.END_CONSOLIDATION === 1, JSON.stringify(st));
  assert.ok(!st.END_FIGHT, 'END_FIGHT is not offered during the step');

  const ra = g.exec({ type: 'CONSOLIDATE', unit_id: 'U_A', movements: { '0': pos(518, 500) }, player: 1 });
  assert.ok(ra.success, JSON.stringify(ra));
  assert.equal(g.state.units.U_A.models[0].position.x, 518.0);
  const again = V.validateConsolidate(g.rt(), { unit_id: 'U_A', movements: {} });
  assert.ok(!again.valid && errs(again).includes('12.07'), errs(again));
  assert.ok(!V.validateConsolidate(g.rt(), { unit_id: 'U_B', movements: {} }).valid, 'opponent\'s unit cannot consolidate during P1\'s half');

  const re = g.exec({ type: 'CONSOLIDATE', unit_id: 'U_E', movements: { '0': pos(860, 800) }, player: 1 });
  assert.ok(re.success, JSON.stringify(re));
  assert.ok(re.trigger_fight_selection && re.forced_by_consolidation, 'forced fight triggered');
  assert.ok(g.state.units.U_D.flags.was_eligible_to_fight, 'U_D became eligible (stamped) by being tagged');
  assert.ok(forcedFightsPending(g.rt()), 'forced fights pending');
  const vmid = V.validateConsolidate(g.rt(), { unit_id: 'U_B', movements: {} });
  assert.ok(!vmid.valid && errs(vmid).includes('12.08'), errs(vmid));
  const vpass = V.validateEndConsolidation(g.rt(), { type: 'END_CONSOLIDATION', player: 1 });
  assert.ok(!vpass.valid && errs(vpass).includes('12.08'), errs(vpass));
  assert.ok(!g.exec({ type: 'SKIP_UNIT', unit_id: 'U_D', player: 2 }).success, 'an unselected forced fight cannot be skipped');
  assert.ok(g.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_D', player: 2 }).success, 'forced unit selected to fight');
  assert.ok(g.exec({ type: 'SKIP_UNIT', unit_id: 'U_D', player: 2 }).success, 'forced unit\'s fight resolves (skipped)');
  assert.ok(fp().consolidation_step_11e === STEP_ACTIVE && fp().consolidating_player_11e === 2, `step resumed and passed to Player 2 (${fp().consolidating_player_11e})`);
  const p2 = consolidationEligibleUnits(g.rt(), 2);
  assert.ok(p2.includes('U_B') && p2.includes('U_D'), JSON.stringify(p2));
  g.state.units.U_B.models[0].alive = false;
  const p2b = consolidationEligibleUnits(g.rt(), 2);
  assert.ok(!p2b.includes('U_B') && p2b.includes('U_D'), JSON.stringify(p2b));

  const rpass = g.exec({ type: 'END_CONSOLIDATION', player: 2 });
  assert.ok(rpass.success, JSON.stringify(rpass));
  const completed = g.last!.events.filter((e) => e.type === 'phase_completed' && e.phase === 10);
  assert.equal(completed.length, 1, 'phase completed after both halves');
  assert.equal(g.state.meta.phase, 11, 'the game moved on to SCORING');

  // "edition 10": no mid-activation consolidation, none offered
  const g10 = fightGame(pileInBoard());
  g10.setFp((L) => {
    L.active_fighter_id = 'U_A';
    L.pending_attacks = [];
  });
  assert.ok(!V.validateConsolidate(g10.rt(), { unit_id: 'U_A', movements: {} }).valid);
  assert.ok(!types(g10.available()).includes('CONSOLIDATE'));
});

// ── test_fight_selection_no_dupe_ff_11e.gd ─────────────────────────────

test('test_fight_selection_no_dupe_ff_11e: Fights First units are not repeated in REMAINING', () => {
  const mk = (id: string, owner: number, x: number, y: number, flags: Obj = {}, abilities: unknown[] = []): Obj =>
    infantry(id, owner, x, y, flags, { abilities, stats: { toughness: 4, save: 4, wounds: 2 } });
  const g = fightGame({
    U_FF_CHARGER: mk('U_FF_CHARGER', 1, 500, 500, { charged_this_turn: true, fights_first: true }),
    U_DEFENDER: mk('U_DEFENDER', 2, 560, 500),
    U_FF_ABILITY: mk('U_FF_ABILITY', 1, 500, 900, {}, ['Fights First']),
    U_DEFENDER2: mk('U_DEFENDER2', 2, 560, 900),
  });
  g.exec({ type: 'END_PILE_IN', player: 1 });
  g.exec({ type: 'END_PILE_IN', player: 2 });
  assert.equal(g.fp().pile_in_step_11e, STEP_DONE);
  const rt = g.rt();
  for (const id of ['U_FF_CHARGER', 'U_FF_ABILITY', 'U_DEFENDER', 'U_DEFENDER2']) assert.ok(eligibleToFight(rt.moveEnv, g.fp().sequencer_11e!, id, g.state), `${id} eligible`);
  const data = (): { ff: Obj; rem: Obj } => {
    const d = buildFightSelectionDialogDataInternal(g.rt());
    return { ff: d.fights_first_units, rem: d.remaining_units };
  };
  let { ff, rem } = data();
  assert.ok(ff['1'].includes('U_FF_CHARGER') && ff['1'].includes('U_FF_ABILITY'), JSON.stringify(ff));
  assert.ok(!rem['1'].includes('U_FF_CHARGER') && !rem['1'].includes('U_FF_ABILITY'), JSON.stringify(rem));
  assert.ok(rem['2'].includes('U_DEFENDER') && rem['2'].includes('U_DEFENDER2'), JSON.stringify(rem));
  assert.deepEqual(ff['2'], []);
  for (const pk of ['1', '2'] as const) for (const id of ff[pk]) assert.ok(!rem[pk].includes(id), `${id} in both sections`);
  g.setFp((L) => {
    L.sequencer_11e = markFought(markFought(L.sequencer_11e!, 'U_FF_CHARGER'), 'U_FF_ABILITY');
  });
  ({ ff, rem } = data());
  assert.deepEqual(ff['1'], []);
  assert.ok(!rem['1'].includes('U_FF_CHARGER') && !rem['1'].includes('U_FF_ABILITY'), JSON.stringify(rem));
  assert.ok(rem['2'].includes('U_DEFENDER') && rem['2'].includes('U_DEFENDER2'), JSON.stringify(rem));
});

