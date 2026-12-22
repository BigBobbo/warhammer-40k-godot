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


// ── test_consolidate_objective_choice_11e.gd ───────────────────────────

import { consolidationContext, checkConsolidationModelMove, consolidationStepData } from '../src/phases/fight/preview.ts';
import { beginConsolidationStep } from '../src/phases/fight/flow.ts';
import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../src/data/build.ts';
import { TerrainLayouts } from '../src/data/terrain/index.ts';
import type { TerrainLayoutFiles } from '../src/data/terrain/index.ts';
import { modelDistanceToObjectivePx } from '../src/missions/objectiveRange.ts';
import { stateTerrainPieces } from '../src/missions/util.ts';
import { modelEdgeToPointPx } from '../src/missions/objectiveRange.ts';

test('test_consolidate_objective_choice_11e: the player picks the objective of an Objective Consolidation (12.08)', () => {
  const objectives = [
    { id: 'obj_home_1', position: pos(400, 400), radius_mm: 40, zone: 'player1' },
    { id: 'obj_center', position: pos(600, 400), radius_mm: 40, zone: 'no_mans_land' },
    { id: 'obj_far', position: pos(1600, 400), radius_mm: 40, zone: 'no_mans_land' },
  ];
  const mk = (id: string, owner: number, x: number, y: number, flags: Obj): Obj => ({
    id, owner, status: 2, flags,
    meta: { name: id, keywords: ['INFANTRY'], stats: { move: 6, wounds: 1, objective_control: 2 } },
    models: [{ id: `${id}_0`, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', rotation: 0.0, position: { x, y } }],
  });
  const g = fightGame({ U_A: mk('U_A', 1, 520, 400, { was_eligible_to_fight: true }), U_B: mk('U_B', 2, 1600, 1600, {}) }, { objectives });
  g.exec({ type: 'END_PILE_IN', player: 1 });
  g.exec({ type: 'END_PILE_IN', player: 2 });
  g.state.units.U_A.flags.was_eligible_to_fight = true;
  const tmpl = getMoveType('consolidation') as unknown as { objectiveCandidatesScored: Function; beforeMoving: Function };
  const env = g.rt().moveEnv;
  assert.ok(g.state.board.objectives[0].id === 'obj_home_1' && g.state.board.objectives[1].id === 'obj_center');
  const scored = tmpl.objectiveCandidatesScored.call(tmpl, env, 'U_A', g.state) as Obj[];
  assert.deepEqual(scored.map((e) => e.id), ['obj_center', 'obj_home_1']);
  const dC = scored[0].distance_px / 40;
  const dH = scored[1].distance_px / 40;
  assert.ok(Math.abs(dC - 0.58) < 0.1 && Math.abs(dH - 1.58) < 0.1, `center=${dC} home=${dH}`);
  assert.equal(tmpl.beforeMoving.call(tmpl, env, 'U_A', g.state, null, { mode: 'objective' }).objective, 'obj_center');
  assert.equal(tmpl.beforeMoving.call(tmpl, env, 'U_A', g.state, null, { mode: 'objective', chosen_objective: 'obj_home_1' }).objective, 'obj_home_1');
  assert.equal(tmpl.beforeMoving.call(tmpl, env, 'U_A', g.state, null, { mode: 'objective', chosen_objective: 'obj_far' }).objective, 'obj_center');

  const cDef = consolidationContext(g.ctx, g.state, 'U_A');
  assert.equal(cDef.mode, 'objective');
  assert.equal(cDef.objective, 'obj_center');
  const opts = cDef.objective_options as Obj[];
  assert.ok(opts.length === 2 && opts[0].id === 'obj_center' && opts[1].id === 'obj_home_1', JSON.stringify(opts));
  assert.ok(opts[0].label === 'CENTER' && opts[1].label === 'HOME 1', JSON.stringify(opts));
  assert.deepEqual(cDef.objective_position, { x: 600, y: 400 });
  const cHome = consolidationContext(g.ctx, g.state, 'U_A', 'obj_home_1');
  assert.equal(cHome.objective, 'obj_home_1');
  assert.deepEqual(cHome.objective_position, { x: 400, y: 400 });

  const towardCenter = pos(640, 400);
  assert.ok(checkConsolidationModelMove(g.ctx, g.state, 'U_A', '0', towardCenter as { x: number; y: number }, cDef).allowed, 'drag onto CENTER is allowed while CENTER is selected');
  assert.ok(!checkConsolidationModelMove(g.ctx, g.state, 'U_A', '0', towardCenter as { x: number; y: number }, cHome).allowed, 'the same drag is refused while HOME 1 is selected');

  // fp._begin_consolidation_step_11e() — driven as Godot's test does, on the live members
  g.live((rt) => beginConsolidationStep(rt));
  assert.equal(g.fp().consolidation_step_11e, STEP_ACTIVE);
  assert.equal(g.fp().consolidating_player_11e, 1);
  const row = (consolidationStepData(g.ctx, g.state, ['U_A']).eligible_units as Obj).U_A;
  assert.ok(row.mode === 'objective' && row.objective_label === 'CENTER', JSON.stringify(row));

  const move = { type: 'CONSOLIDATE', unit_id: 'U_A', movements: { '0': towardCenter }, player: 1 };
  assert.ok(V.validateConsolidate(g.rt(), move).valid, 'move onto CENTER is valid by default');
  assert.ok(!V.validateConsolidate(g.rt(), { ...move, chosen_objective: 'obj_home_1' }).valid, 'the same move is rejected when HOME 1 is selected');
  const vbad = V.validateConsolidate(g.rt(), { ...move, chosen_objective: 'obj_far' });
  assert.ok(!vbad.valid && errs(vbad).includes('12.08'), errs(vbad));
  const r = g.exec({ type: 'CONSOLIDATE', unit_id: 'U_A', movements: { '0': pos(480, 400) }, player: 1, chosen_objective: 'obj_home_1' });
  assert.ok(r.success, JSON.stringify(r));
  assert.equal(Number(g.state.units.U_A.models[0].position.x), 480.0);

  // 6: a TERRAIN-HOSTED objective is ranked by its AREA (14.01)
  const layouts = new TerrainLayouts(JSON.parse(readFileSync(GENERATED_DIR + 'terrain-layouts.json', 'utf8')) as TerrainLayoutFiles);
  const lay = layouts.load('take_and_hold_mirror_1');
  const objs: Obj[] = (lay.layout_objectives as Obj[]).map((o) => ({
    id: String(o.id ?? ''),
    position: { x: Math.fround(Number(o.position[0]) * 40), y: Math.fround(Number(o.position[1]) * 40) },
    radius_mm: Math.trunc(Number(o.radius_mm ?? 40)),
    zone: String(o.zone ?? 'no_mans_land'),
    source_pieces: [...(o.source_pieces ?? [])],
  }));
  objs.push({ id: 'obj_nml_9', position: { x: 9.5 * 40, y: 30.0 * 40 }, radius_mm: 40, zone: 'no_mans_land', source_pieces: [] });
  g.state.board.objectives = objs;
  g.state.board.terrain_features = lay.terrain_features;
  g.state.units = {
    U_STOMPA: { id: 'U_STOMPA', owner: 1, status: 2, flags: { was_eligible_to_fight: true }, meta: { name: 'Stompa', keywords: ['VEHICLE', 'TITANIC'], stats: { move: 8, wounds: 30 } }, models: [{ id: 'm0', alive: true, wounds: 30, current_wounds: 30, base_mm: 180, base_type: 'circular', rotation: 0.0, position: { x: 14.5 * 40, y: 30.0 * 40 } }] },
  };
  const sm = g.state.units.U_STOMPA.models[0];
  const center = objs.find((o) => o.id === 'obj_center')!;
  const nml9 = objs.find((o) => o.id === 'obj_nml_9')!;
  const feats = stateTerrainPieces(g.state);
  const dRuin = modelDistanceToObjectivePx(sm, center, feats) / 40;
  const dDot = modelEdgeToPointPx(sm, center.position) / 40;
  const dNml9 = modelDistanceToObjectivePx(sm, nml9, feats) / 40;
  assert.ok(dRuin < 0.01 && dDot > 3.0, `area=${dRuin} dot=${dDot}`);
  assert.ok(dNml9 < dDot, `nml9=${dNml9} dot=${dDot}`);
  const scoredT = (tmpl.objectiveCandidatesScored.call(tmpl, g.rt().moveEnv, 'U_STOMPA', g.state) as Obj[]).map((e) => e.id);
  assert.ok(scoredT.length > 0 && scoredT[0] === 'obj_center', JSON.stringify(scoredT));
  assert.ok(scoredT.includes('obj_nml_9'), JSON.stringify(scoredT));
});

// ── tests/unit/test_counter_offensive.gd ───────────────────────────────

import { getStratagem, activeEffects } from '../src/stratagems/registry.ts';
import { canUseStratagem } from '../src/stratagems/validate.ts';
import { useStratagem } from '../src/stratagems/use.ts';
import { counterOffensiveEligibleUnits, isCounterOffensiveAvailable } from '../src/stratagems/core/charge-fight.ts';
import { FIGHT_DEFAULT } from '../src/phases/state.generated.ts';

function coUnit(id: string, n: number, owner: number, keywords: string[] = ['INFANTRY'], save = 3, toughness = 4, wounds = 1): Obj {
  const models: Obj[] = [];
  for (let i = 0; i < n; i++) models.push({ id: `m${i + 1}`, wounds, current_wounds: wounds, base_mm: 32, position: { x: 100 + i * 20 + (owner - 1) * 5, y: 100 }, alive: true, status_effects: [] });
  return { id, squad_id: id, owner, status: 2, meta: { name: `Test Unit ${id}`, keywords, stats: { move: 6, toughness, save, wounds, leadership: 7, objective_control: 1 }, weapons: [], abilities: [] }, models, flags: {} };
}

function coScenario(activePlayer = 2): ReturnType<typeof fightGame> {
  const units: Obj = {};
  const a1 = coUnit('U_P1_A', 5, 1);
  a1.models.forEach((m: Obj, i: number) => (m.position = { x: 100 + i * 20, y: 100 }));
  const b1 = coUnit('U_P1_B', 3, 1);
  b1.models.forEach((m: Obj, i: number) => (m.position = { x: 300 + i * 20, y: 100 }));
  const a2 = coUnit('U_P2_A', 5, 2);
  a2.models.forEach((m: Obj, i: number) => (m.position = { x: 105 + i * 20, y: 100 }));
  const b2 = coUnit('U_P2_B', 3, 2);
  b2.models.forEach((m: Obj, i: number) => (m.position = { x: 305 + i * 20, y: 100 }));
  Object.assign(units, { U_P1_A: a1, U_P1_B: b1, U_P2_A: a2, U_P2_B: b2 });
  return fightGame(units, { activePlayer, battleRound: 2, cp: [5, 5] });
}

function coAttached(): ReturnType<typeof fightGame> {
  const g = coScenario();
  const ch = coUnit('U_P1_CHAR', 1, 1, ['INFANTRY', 'CHARACTER'], 2, 6, 6);
  ch.models[0].position = { x: 110, y: 100 };
  ch.meta.name = 'Blade Champion';
  g.state.units.U_P1_CHAR = ch;
  g.state.units.U_P1_A.meta.name = 'Custodian Guard';
  g.state.units.U_P1_CHAR.attached_to = 'U_P1_A';
  g.state.units.U_P1_A.attachment_data = { attached_characters: ['U_P1_CHAR'] };
  return g;
}

const ids = (rows: Obj[]): string[] => rows.map((r) => String(r.unit_id));

test('test_counter_offensive: definition, CP, once per phase, 11e opponent-turn-only', () => {
  const g = coScenario();
  const s = getStratagem(g.ctx, g.state, 'counter_offensive');
  assert.ok(Object.keys(s).length > 0, 'Counter-Offensive should be loaded');
  assert.equal(s.name, 'COUNTER-OFFENSIVE');
  assert.equal(s.cp_cost, 2);
  assert.equal(s.timing.turn, 'either');
  assert.equal(s.timing.phase, 'fight');
  assert.equal(s.timing.trigger, 'after_enemy_fought');
  assert.equal(s.effects.length, 1);
  assert.equal(s.effects[0].type, 'fight_next');
  assert.equal(s.restrictions.once_per, 'phase');
  assert.ok(isCounterOffensiveAvailable(g.ctx, g.state, 1).available, 'available with sufficient CP');
  for (const cp of [0, 1]) {
    const h = coScenario();
    h.state.players['1'].cp = cp;
    assert.ok(!isCounterOffensiveAvailable(h.ctx, h.state, 1).available, `not available with ${cp} CP`);
  }
  const h = coScenario();
  assert.ok(useStratagem(h.ctx, h.state, new TxC(h.state), 1, 'counter_offensive', 'U_P1_A').success);
  assert.ok(!isCounterOffensiveAvailable(h.ctx, h.state, 1).available, 'not available after use (once per phase)');
  assert.ok(!canUseStratagem(h.ctx, h.state, 1, 'counter_offensive').can_use);
});

test('test_counter_offensive: eligible units (engagement, fought, battle-shock, owner, CP, dead, attached units, 12.04 list)', () => {
  let g = coScenario();
  let e = counterOffensiveEligibleUnits(g.ctx, g.state, 1, []);
  assert.ok(e.length > 0 && ids(e).includes('U_P1_A'));
  assert.ok(!ids(counterOffensiveEligibleUnits(g.ctx, g.state, 1, ['U_P1_A'])).includes('U_P1_A'), 'fought unit excluded');
  g.state.units.U_P1_A.flags.battle_shocked = true;
  assert.ok(!ids(counterOffensiveEligibleUnits(g.ctx, g.state, 1, [])).includes('U_P1_A'), 'battle-shocked excluded');
  g = coScenario();
  g.state.units.U_P1_B.models.forEach((m: Obj, i: number) => (m.position = { x: 9000 + i * 20, y: 9000 }));
  assert.ok(!ids(counterOffensiveEligibleUnits(g.ctx, g.state, 1, [])).includes('U_P1_B'), 'not in engagement range excluded');
  g = coScenario();
  for (const r of counterOffensiveEligibleUnits(g.ctx, g.state, 1, [])) assert.equal(g.state.units[r.unit_id].owner, 1);
  g.state.players['1'].cp = 0;
  assert.equal(counterOffensiveEligibleUnits(g.ctx, g.state, 1, []).length, 0, 'no rows with 0 CP');
  g = coScenario();
  assert.equal(counterOffensiveEligibleUnits(g.ctx, g.state, 1, ['U_P1_A', 'U_P1_B']).length, 0, 'none when all fought');
  for (const m of g.state.units.U_P1_A.models) m.alive = false;
  assert.ok(!ids(counterOffensiveEligibleUnits(g.ctx, g.state, 1, [])).includes('U_P1_A'), 'dead unit excluded');

  g = coAttached();
  e = counterOffensiveEligibleUnits(g.ctx, g.state, 1, []);
  assert.ok(ids(e).includes('U_P1_A') && !ids(e).includes('U_P1_CHAR'), '19.01: no row for the attached character');
  assert.equal(e.find((r) => r.unit_id === 'U_P1_A')!.unit_name, 'Custodian Guard + Blade Champion');
  assert.ok(!ids(counterOffensiveEligibleUnits(g.ctx, g.state, 1, ['U_P1_CHAR'])).includes('U_P1_A'), 'the Attached unit fights once');
  g.state.units.U_P1_CHAR.flags.battle_shocked = true;
  assert.ok(!ids(counterOffensiveEligibleUnits(g.ctx, g.state, 1, [])).includes('U_P1_A'), 'battle-shocked component blocks the unit');
  g = coAttached();
  for (const m of g.state.units.U_P1_A.models) m.alive = false;
  e = counterOffensiveEligibleUnits(g.ctx, g.state, 1, []);
  assert.ok(ids(e).includes('U_P1_CHAR') && !ids(e).includes('U_P1_A'), '19.05: the character stands alone');
  g = coAttached();
  e = counterOffensiveEligibleUnits(g.ctx, g.state, 1, [], ['U_P1_B']);
  assert.ok(ids(e).includes('U_P1_B') && !ids(e).includes('U_P1_A'), '15.12 TARGET is the 12.04 list');
  e = counterOffensiveEligibleUnits(g.ctx, g.state, 1, [], ['U_P1_CHAR']);
  assert.ok(ids(e).includes('U_P1_A') && !ids(e).includes('U_P1_CHAR'), 'eligible when ANY component is');
});

test('test_counter_offensive: CP deduction, usage, active effect; 11e own-turn block; FightPhase state + validation', () => {
  let g = coScenario();
  const cp0 = g.state.players['1'].cp;
  const r = useStratagem(g.ctx, g.state, new TxC(g.state), 1, 'counter_offensive', 'U_P1_A');
  assert.ok(r.success);
  assert.equal(g.state.players['1'].cp, cp0 - 2);
  assert.ok(!Object.prototype.hasOwnProperty.call(g.state.units.U_P1_A.flags, 'stratagem_counter_offensive'));
  const last = activeEffects(g.state).at(-1)!;
  assert.equal(last.stratagem_id, 'counteroffensive_11e');
  assert.equal(last.player, 1);
  assert.equal(last.target_unit_id, 'U_P1_A');
  assert.equal(last.expires, 'end_of_phase');
  g = coScenario();
  g.state.players['1'].cp = 2;
  assert.ok(isCounterOffensiveAvailable(g.ctx, g.state, 1).available);
  assert.ok(useStratagem(g.ctx, g.state, new TxC(g.state), 1, 'counter_offensive', 'U_P1_A').success);
  assert.equal(g.state.players['1'].cp, 0);
  // 11e 15.12: the active player cannot
  g = coScenario(2);
  const own = isCounterOffensiveAvailable(g.ctx, g.state, 2);
  assert.ok(!own.available && own.reason.includes("opponent's turn"), own.reason);
  assert.equal(counterOffensiveEligibleUnits(g.ctx, g.state, 2, []).length, 0);
  assert.ok(isCounterOffensiveAvailable(g.ctx, g.state, 1).available);
  // full flow in P1's phase: P2 counter-offensives
  g = coScenario(1);
  assert.ok(isCounterOffensiveAvailable(g.ctx, g.state, 2).available);
  const el = counterOffensiveEligibleUnits(g.ctx, g.state, 2, []);
  assert.ok(el.length > 0);
  const cp2 = g.state.players['2'].cp;
  assert.ok(useStratagem(g.ctx, g.state, new TxC(g.state), 2, 'counter_offensive', el[0].unit_id).success);
  assert.equal(g.state.players['2'].cp, cp2 - 2);
  assert.ok(!isCounterOffensiveAvailable(g.ctx, g.state, 2).available);
  // FightPhase members start cleared; USE_COUNTER_OFFENSIVE needs the offer and a unit
  assert.equal(FIGHT_DEFAULT.awaiting_counter_offensive, false);
  assert.equal(FIGHT_DEFAULT.counter_offensive_player, 0);
  assert.equal(FIGHT_DEFAULT.counter_offensive_unit_id, '');
  g = coScenario();
  g.setFp((L) => (L.awaiting_counter_offensive = false));
  assert.ok(!V.validateUseCounterOffensive(g.rt(), { unit_id: 'U_P1_A', player: 1 }).valid);
  g.setFp((L) => {
    L.awaiting_counter_offensive = true;
    L.counter_offensive_player = 1;
  });
  assert.ok(!V.validateUseCounterOffensive(g.rt(), { unit_id: '', player: 1 }).valid);
  // Not ported: test_counter_offensive_both_players_can_use_separately (a 10e-only regression, plan §10.1).
});

import { Tx as TxC } from '../src/core/tx.ts';

// ── tests/test_enemy_swing_staged_11e.gd ───────────────────────────────

import { shouldStageFight, processConfirmAndResolveAttacks } from '../src/phases/fight/flow.ts';
import { fightRerollAvailable } from '../src/phases/fight/staged.ts';
import { fightActivationWillStage } from '../src/phases/fight/index.ts';
import { selectToFight } from '../src/rules/fight-sequencer.ts';

function swingUnits(): Obj {
  const enemy: Obj[] = [];
  for (let i = 0; i < 3; i++) enemy.push({ id: `me${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 });
  const mine: Obj[] = [];
  for (let i = 0; i < 6; i++) mine.push({ id: `mm${i}`, position: { x: 40, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1, stats: { toughness: 4, save: 5 } });
  return {
    U_ENEMY: {
      id: 'U_ENEMY', owner: 2, flags: {},
      meta: { name: 'Custodian Guard', keywords: ['INFANTRY'], stats: { toughness: 6, save: 2, wounds: 2 },
        weapons: [{ name: 'Test Spear', type: 'Melee', range: 'Melee', attacks: '3', weapon_skill: '2', strength: '7', ap: '-2', damage: '1', special_rules: '' }] },
      models: enemy,
    },
    U_MINE: { id: 'U_MINE', owner: 1, flags: {}, meta: { name: 'Boyz', keywords: ['INFANTRY'], stats: { toughness: 4, save: 5, wounds: 1 } }, models: mine },
  };
}

test('test_enemy_swing_staged_11e: the AI swing-back stages while the human defender rolls their saves', () => {
  // Player 2 (the AI) swings at player 1's mob; auto_allocate_wounds off.
  const g = fightGame(swingUnits(), { activePlayer: 1, battleRound: 2, cp: [3, 3], ai: [2], autoAllocateWounds: false });
  assert.ok(g.ctx.seats.isAi(2) && !g.ctx.seats.isAi(1), 'player 2 is AI, player 1 human');
  g.live((rt) => {
    rt.L.active_fighter_id = 'U_ENEMY';
    rt.L.sequencer_11e = selectToFight(rt.moveEnv, rt.L.sequencer_11e!, 'U_ENEMY', rt.state).state;
    rt.L.pending_attacks = [{ attacker: 'U_ENEMY', target: 'U_MINE', weapon: 'test_spear_melee', models: ['0', '1', '2'] }];
  });
  // the gate
  assert.ok(shouldStageFight(g.rt(), {}, true), 'AI attacker stages while the human defender rolls their own saves');
  assert.ok(!shouldStageFight(g.rt(), {}, false), 'AI attacker does NOT stage when saves are auto-allocated');
  assert.ok(!shouldStageFight(g.rt(), { payload: { fast_roll: true } }, true), 'explicit fast_roll still bypasses staging');
  assert.ok(!fightRerollAvailable(g.rt()), "no Command Re-roll offered on the AI's own dice");
  // the staged sequence (Godot calls process_action directly for CONFIRM)
  const confirm = g.live((rt) => processConfirmAndResolveAttacks(rt));
  assert.ok(confirm.success, JSON.stringify(confirm));
  assert.ok(fightActivationWillStage(g.ctx, g.state), 'fight_activation_will_stage() agrees (defender is human)');

  const roll = g.exec({ type: 'ROLL_DICE', player: 2 });
  assert.ok(roll.success, String(roll.error));
  assert.equal(roll.staged_pause, 'hits', "the enemy's hit roll PAUSES instead of resolving through to saves");
  assert.ok((roll.hit_rolls as unknown[]).length > 0, 'hits pause carries the rolls');
  assert.equal(roll.reroll_available, false, "hits pause withholds Command Re-roll (not the player's dice)");
  // AIPlayer._staged_melee_reveal_defender / _human_defender_window_pending: AIPlayer (AI* sessions) — not ported here.

  const wounds = g.exec({ type: 'CONTINUE_TO_WOUNDS', player: 1 });
  assert.ok(wounds.success, String(wounds.error));
  console.log('swing-back wound stage:', wounds.staged_pause);
  if (wounds.staged_pause === 'wounds') {
    assert.equal(wounds.reroll_available, false, 'wounds pause withholds Command Re-roll');
    const saves = g.exec({ type: 'CONTINUE_TO_SAVES', player: 1 });
    assert.ok(saves.success, String(saves.error));
    const batch = g.last!.events.filter((e) => e.type === 'decision_required' && (e as Obj).kind === 'saves');
    assert.ok(saves.awaiting_melee_saves && batch.length > 0, 'the defender is asked for their saves (overlay batch emitted)');
    assert.equal((batch[0] as Obj).player, 1);
  } else {
    // every attack missed or failed to wound — the sequence auto-advanced (nothing to save against)
    assert.ok(!g.fp().awaiting_melee_saves && g.fp().staged_fight_state && Object.keys(g.fp().staged_fight_state).length === 0);
  }

  // a human attacker is untouched
  g.state.units.U_MINE.owner = 2;
  g.state.units.U_ENEMY.owner = 1;
  const h = fightGame(g.state.units, { activePlayer: 1, battleRound: 2, cp: [3, 3], ai: [2], autoAllocateWounds: false });
  h.live((rt) => {
    rt.L.active_fighter_id = 'U_ENEMY';
    rt.L.confirmed_attacks = [{ attacker: 'U_ENEMY', target: 'U_MINE', weapon: 'test_spear_melee' }];
  });
  assert.ok(shouldStageFight(h.rt(), {}, true), 'a HUMAN attacker still stages (unchanged behaviour)');
  assert.ok(fightRerollAvailable(h.rt()), 'Command Re-roll is still offered to a human attacker');
  assert.ok(shouldStageFight(h.rt(), {}, false) && fightActivationWillStage(h.ctx, h.state), 'a HUMAN attacker stages even against an AI defender');
});

// ── tests/unit/test_epic_challenge.gd ──────────────────────────────────

import { isEpicChallengeAvailable } from '../src/stratagems/core/charge-fight.ts';
import { getActiveEffectsForUnit, hasActiveEffect, onPhaseEnd as stratOnPhaseEnd } from '../src/stratagems/effects.ts';
import { hasPrecision } from '../src/weapons/keywords.ts';
import { hasEffectPrecisionMelee } from '../src/effects/query.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';

const POWER_SWORD = { name: 'Power Sword', type: 'Melee', range: 'Melee', attacks: '5', weapon_skill: '2', strength: '5', ap: '-3', damage: '2', special_rules: '' };

function ecScenario(): ReturnType<typeof fightGame> {
  const ch = coUnit('U_CHARACTER', 1, 1, ['INFANTRY', 'CHARACTER'], 2, 5, 6);
  ch.meta.weapons = [POWER_SWORD];
  const units: Obj = {
    U_CHARACTER: ch,
    U_INFANTRY: coUnit('U_INFANTRY', 5, 1, ['INFANTRY'], 3, 4, 1),
    U_DEFENDER: coUnit('U_DEFENDER', 5, 2, ['INFANTRY'], 4, 4, 1),
    U_DEFENDER_CHAR: coUnit('U_DEFENDER_CHAR', 3, 2, ['INFANTRY', 'CHARACTER'], 3, 4, 3),
  };
  return fightGame(units, { activePlayer: 1, battleRound: 2, cp: [5, 5] });
}

function precisionBoard(weapons: Obj[], flags: Obj = {}, attackerKw = ['INFANTRY', 'CHARACTER'], targetKw = ['INFANTRY', 'CHARACTER']): Obj {
  return {
    units: {
      attacker_unit: { owner: 1, models: [{ alive: true, current_wounds: 6, wounds: 6, position: { x: 100, y: 100 } }], meta: { name: 'Test Character', stats: { toughness: 5, save: 2, wounds: 6 }, weapons, keywords: attackerKw }, flags },
      target_unit: {
        owner: 2,
        models: [
          { alive: true, current_wounds: 3, wounds: 3, position: { x: 130, y: 100 } },
          { alive: true, current_wounds: 1, wounds: 1, position: { x: 150, y: 100 } },
          { alive: true, current_wounds: 1, wounds: 1, position: { x: 170, y: 100 } },
        ],
        meta: { name: 'Target Unit', stats: { toughness: 4, save: 4, wounds: 1 }, keywords: targetKw },
      },
    },
  };
}

function meleeOn(g: ReturnType<typeof fightGame>, board: Obj, target: string, weapon: string): Obj {
  const env = createAttackEnv(g.ctx, board, nodeLoadoutContext());
  return resolveMeleeAttacks(env, { actor_unit_id: 'attacker_unit', payload: { assignments: [{ attacker: 'attacker_unit', target, weapon }] } }, board, g.ctx.seeds.newRng(-1));
}

test('test_epic_challenge: definition, validation (CHARACTER, CP, once per phase, battle-shock, missing unit)', () => {
  let g = ecScenario();
  const s = getStratagem(g.ctx, g.state, 'epic_challenge');
  assert.ok(Object.keys(s).length > 0);
  assert.equal(s.name, 'EPIC CHALLENGE');
  assert.equal(s.cp_cost, 1);
  assert.equal(s.timing.turn, 'either');
  assert.equal(s.timing.phase, 'fight');
  assert.equal(s.timing.trigger, 'fighter_selected');
  assert.equal(s.effects.length, 1);
  assert.equal(s.effects[0].type, 'grant_keyword');
  assert.equal(s.effects[0].keyword, 'PRECISION');
  assert.equal(s.effects[0].scope, 'melee');
  assert.equal(s.restrictions.once_per, 'phase');
  const ok = isEpicChallengeAvailable(g.ctx, g.state, 1, 'U_CHARACTER');
  assert.ok(ok.available, ok.reason);
  const inf = isEpicChallengeAvailable(g.ctx, g.state, 1, 'U_INFANTRY');
  assert.ok(!inf.available && inf.reason.includes('CHARACTER'));
  assert.ok(!isEpicChallengeAvailable(g.ctx, g.state, 1, 'NONEXISTENT').available);
  g.state.players['1'].cp = 0;
  assert.ok(!isEpicChallengeAvailable(g.ctx, g.state, 1, 'U_CHARACTER').available, '0 CP');
  g = ecScenario();
  assert.ok(useStratagem(g.ctx, g.state, new TxC(g.state), 1, 'epic_challenge', 'U_CHARACTER').success);
  assert.ok(!isEpicChallengeAvailable(g.ctx, g.state, 1, 'U_CHARACTER').available, 'once per phase');
  g = ecScenario();
  g.state.units.U_CHARACTER.flags.battle_shocked = true;
  assert.ok(!isEpicChallengeAvailable(g.ctx, g.state, 1, 'U_CHARACTER').available, 'battle-shocked');
});

test('test_epic_challenge: effect flag, CP, active effect (11e id + grant_weapon_ability), cleared at phase end', () => {
  const g = ecScenario();
  assert.ok(useStratagem(g.ctx, g.state, new TxC(g.state), 1, 'epic_challenge', 'U_CHARACTER').success);
  const unit = g.state.units.U_CHARACTER;
  assert.equal(unit.flags.effect_precision_melee, true);
  assert.ok(hasEffectPrecisionMelee(unit));
  assert.equal(g.state.players['1'].cp, 4);
  const eff = getActiveEffectsForUnit(g.state, 'U_CHARACTER');
  assert.equal(eff.length, 1);
  assert.equal(eff[0].stratagem_id, 'epic_challenge_11e');
  assert.ok(hasActiveEffect(g.state, 'U_CHARACTER', 'grant_weapon_ability'));
  stratOnPhaseEnd(g.ctx, g.state, new TxC(g.state), 10);
  assert.ok(!get(g.state.units.U_CHARACTER.flags, 'effect_precision_melee', false), 'cleared after phase end');
});

function get(o: Obj, k: string, d: unknown): unknown {
  return o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : d;
}

test('test_epic_challenge: RulesEngine PRECISION detection and melee resolution', () => {
  const g = ecScenario();
  assert.ok(hasPrecision('vaultswords_behemor', { units: { test_unit: { meta: { weapons: [{ name: 'Vaultswords Behemor', type: 'Melee', special_rules: 'precision' }] } } } }));
  assert.ok(!hasPrecision('power_sword', { units: { test_unit: { meta: { weapons: [{ name: 'Power Sword', type: 'Melee', special_rules: 'lethal hits' }] } } } }));
  assert.ok(hasEffectPrecisionMelee({ flags: { effect_precision_melee: true } }));
  assert.ok(!hasEffectPrecisionMelee({ flags: {} }));
  assert.ok(!hasEffectPrecisionMelee({}));
  const precisionIn = (r: Obj): boolean => ((r.dice ?? []) as Obj[]).some((d) => d.precision_weapon === true);
  const sword1 = [{ ...POWER_SWORD, damage: '1' }];
  let r = meleeOn(g, precisionBoard(sword1, { effect_precision_melee: true }), 'target_unit', 'power_sword');
  assert.ok(r.success && precisionIn(r), 'stratagem flag -> precision_weapon');
  r = meleeOn(g, precisionBoard([{ name: 'Vaultswords Behemor', type: 'Melee', attacks: '6', weapon_skill: '2', strength: '7', ap: '-2', damage: '2', special_rules: 'precision' }]), 'target_unit', 'vaultswords_behemor');
  assert.ok(r.success && precisionIn(r), "weapon's own precision");
  r = meleeOn(g, precisionBoard(sword1, { effect_precision_melee: true }, ['INFANTRY', 'CHARACTER'], ['INFANTRY']), 'target_unit', 'power_sword');
  assert.ok(r.success, 'no CHARACTER in target still resolves');
  // P3-100: bodyguard with an attached CHARACTER leader
  const board = {
    units: {
      attacker_unit: { owner: 1, models: [{ alive: true, current_wounds: 6, wounds: 6, position: { x: 100, y: 100 } }], meta: { name: 'Shield-Captain', stats: { toughness: 5, save: 2, wounds: 6 }, weapons: [POWER_SWORD], keywords: ['INFANTRY', 'CHARACTER'] }, flags: { effect_precision_melee: true } },
      bg_boyz: {
        id: 'bg_boyz', owner: 2,
        models: [130, 150, 170].map((x) => ({ alive: true, current_wounds: 1, wounds: 1, position: { x, y: 100 } })),
        meta: { name: 'Boyz', stats: { toughness: 4, save: 5, wounds: 1 }, keywords: ['INFANTRY', 'ORK'] },
        attachment_data: { attached_characters: ['warboss_1'] },
      },
      warboss_1: { id: 'warboss_1', owner: 2, models: [{ alive: true, current_wounds: 6, wounds: 6, position: { x: 140, y: 100 } }], meta: { name: 'Warboss', stats: { toughness: 5, save: 4, wounds: 6 }, keywords: ['INFANTRY', 'CHARACTER', 'ORK'], leader_data: { can_lead: ['BOYZ'] } }, attached_to: 'bg_boyz' },
    },
  };
  r = meleeOn(g, board, 'bg_boyz', 'power_sword');
  assert.ok(r.success && precisionIn(r), 'PRECISION detected from the Epic Challenge flag');
  const wb = ((r.diffs ?? []) as Obj[]).some((d) => String(d.path).startsWith('units.warboss_1.models.'));
  console.log(`P3-100 test: warboss_wounded=${wb}, total diffs=${((r.diffs ?? []) as unknown[]).length}`);
  // Not ported: _find_character_model_indices / _apply_damage_to_character_models / _find_attached_character_info /
  // _apply_damage_to_attached_characters (RulesEngine.gd:9636-9705, 16596) are only reached from the 10e damage path
  // (RulesEngine.gd:15344); 11e PRECISION allocates through precisionGroup11e (src/damage/allocation-11e.ts, attack owner).
});

test('test_epic_challenge (FightPhase): selecting a CHARACTER offers EPIC CHALLENGE; USE_EPIC_CHALLENGE spends 1 CP and grants [PRECISION]', () => {
  const ch = infantry('U_CH', 1, 400, 400, {}, { keywords: ['INFANTRY', 'CHARACTER'], weapons: [POWER_SWORD] });
  const en = infantry('U_EN', 2, 400 + 40, 400);
  const g = fightGame({ U_CH: ch, U_EN: en }, { activePlayer: 1, battleRound: 2, cp: [5, 5] });
  // drive to the fight selection (pile-in step first, if any)
  for (let i = 0; i < 4 && !g.available().some((a) => a.type === 'SELECT_FIGHTER'); i++) {
    const end = g.available().find((a) => a.type === 'END_PILE_IN' || a.type === 'PASS_PILE_IN');
    if (!end) break;
    assert.ok(g.exec({ ...end, type: String(end.type), player: Number(end.player ?? 1) }).success);
  }
  const sel = g.available().find((a) => a.type === 'SELECT_FIGHTER' && (a.unit_id === 'U_CH' || get(a.payload ?? {}, 'unit_id', '') === 'U_CH'));
  assert.ok(sel, JSON.stringify(g.available()));
  const r = g.exec({ ...sel!, type: String(sel!.type), player: g.fp().current_selecting_player });
  assert.ok(r.success, String(r.error));
  assert.equal(r.trigger_epic_challenge, true, 'Epic Challenge offered for a CHARACTER fighter');
  assert.ok(g.last!.events.some((e) => e.type === 'decision_required' && (e as Obj).kind === 'epic_challenge'));
  assert.ok(!V.validateUseEpicChallenge(g.rt(), { unit_id: '', player: 1 }).valid);
  // the open offer is what get_available_actions presents (engine stand-in for epic_challenge_opportunity)
  const offered = g.available();
  assert.deepEqual(offered.map((a) => a.type), ['USE_EPIC_CHALLENGE', 'DECLINE_EPIC_CHALLENGE']);
  for (const a of offered) assert.ok(g.validate({ ...a, type: String(a.type) }).valid, JSON.stringify(a));
  assert.equal(offered[0].unit_id, 'U_CH');
  assert.equal(offered[0].player, 1);
  const u = g.exec({ type: 'USE_EPIC_CHALLENGE', unit_id: 'U_CH', player: 1 });
  assert.ok(u.success, String(u.error));
  assert.equal(g.state.players['1'].cp, 4);
  assert.equal(g.state.units.U_CH.flags.effect_precision_melee, true);
  assert.ok(!isEpicChallengeAvailable(g.ctx, g.state, 1, 'U_CH').available, 'once per phase');
  assert.ok(!g.available().some((a) => String(a.type).endsWith('EPIC_CHALLENGE')), 'the offer is closed once answered');
  assert.ok(g.available().some((a) => a.type === 'ASSIGN_ATTACKS_UI'), 'the activation goes on to attack assignment');
});

test('EPIC CHALLENGE: DECLINE closes the offer and the activation goes on without [PRECISION] or a CP spent', () => {
  const ch = infantry('U_CH', 1, 400, 400, {}, { keywords: ['INFANTRY', 'CHARACTER'], weapons: [POWER_SWORD] });
  const g = fightGame({ U_CH: ch, U_EN: infantry('U_EN', 2, 440, 400) }, { activePlayer: 1, battleRound: 2, cp: [5, 5] });
  for (let i = 0; i < 4 && !g.available().some((a) => a.type === 'SELECT_FIGHTER'); i++) {
    const end = g.available().find((a) => a.type === 'END_PILE_IN' || a.type === 'PASS_PILE_IN')!;
    assert.ok(g.exec({ ...end, type: String(end.type), player: Number(end.player ?? 1) }).success);
  }
  const sel = g.available().find((a) => a.type === 'SELECT_FIGHTER')!;
  assert.ok(g.exec({ ...sel, type: 'SELECT_FIGHTER', player: g.fp().current_selecting_player }).trigger_epic_challenge);
  const decline = g.available().find((a) => a.type === 'DECLINE_EPIC_CHALLENGE')!;
  assert.ok(g.exec({ ...decline, type: 'DECLINE_EPIC_CHALLENGE' }).success);
  assert.equal(g.state.players['1'].cp, 5);
  assert.ok(!g.state.units.U_CH.flags.effect_precision_melee);
  assert.ok(!g.available().some((a) => String(a.type).endsWith('EPIC_CHALLENGE')));
  assert.ok(g.available().some((a) => a.type === 'ASSIGN_ATTACKS_UI'));
});

// ── turn timer hooks (NetworkManager._afk_player_for_current_phase / _auto_end_current_phase, FIGHT) ──

import { fightPhase } from '../src/phases/fight/index.ts';

test('turn timer: afkPlayer / timeoutAction per FIGHT branch (pile-in half, owed fights, mid-activation, consolidation half, step over)', () => {
  const g = fightGame({ U_A: infantry('U_A', 1, 400, 400), U_B: infantry('U_B', 2, 440, 400) }, { activePlayer: 1, battleRound: 2 });
  const afk = (): number => fightPhase.afkPlayer(g.ctx, g.state);
  const ta = (): Obj | null => fightPhase.timeoutAction(g.ctx, g.state) as Obj | null;
  // the global Pile In step: the piling-in player's half
  assert.equal(g.fp().pile_in_step_11e, STEP_ACTIVE);
  assert.equal(afk(), g.fp().piling_in_player_11e);
  const pi = ta()!;
  assert.deepEqual(pi, { type: 'END_FIGHT', player: g.fp().piling_in_player_11e, auto_timeout: true });
  assert.ok(g.validate(pi as any).valid);
  // through the Pile In step to the Fight step
  for (let i = 0; i < 4 && g.fp().pile_in_step_11e === STEP_ACTIVE; i++) assert.ok(g.exec(ta() as any).success);
  assert.equal(g.fp().pile_in_step_11e, STEP_DONE);
  // 12.04: fights owed (in base contact, so no p.74 pass) -> the selecting player, no auto action
  const st = fightEndStatus(g.ctx, g.state);
  assert.ok(!st.step_over && !st.can_pass, JSON.stringify(st));
  assert.equal(afk(), st.selecting_player);
  assert.equal(ta(), null);
  // mid-activation: the fighter's owner, no auto action
  const sel = g.available().find((a) => a.type === 'SELECT_FIGHTER')!;
  assert.ok(g.exec({ ...sel, type: 'SELECT_FIGHTER', player: g.fp().current_selecting_player }).success);
  const fid = g.fp().active_fighter_id;
  assert.notEqual(fid, '');
  assert.equal(afk(), g.state.units[fid].owner);
  assert.equal(ta(), null);
  // consolidation half: the consolidating player's END_FIGHT (the fight step is over)
  g.setFp((L) => {
    L.active_fighter_id = '';
    L.consolidation_step_11e = STEP_ACTIVE;
    L.consolidating_player_11e = 2;
  });
  g.state.units.U_A.models[0].alive = false;
  g.state.units.U_B.models[0].alive = false;
  assert.equal(afk(), 2);
  const co = ta()!;
  assert.deepEqual(co, { type: 'END_FIGHT', player: 2, auto_timeout: true });
  assert.ok(g.validate(co as any).valid);
});

import { fightEndStatus } from '../src/phases/fight/index.ts';
