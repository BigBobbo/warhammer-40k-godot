// fight-panels.ts: FightController's 12.02 / 12.07 step section and the Phase Damage tally (Z2 gap sweep rows 53 / 55).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fightBannerHtml, fightBannerView, fightSequenceHtml, fightSequenceRows, fightStepHtml, fightStepView, PhaseDamageTally, stepFilterEmptyHint, stepListHeader, stepRowMatches, subphaseTransitionText } from '../src/fight-panels.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON fixtures
type Obj = { [key: string]: any };

test('fightStepView: Pile In rows [Engaged] / [Charged] (_populate_pile_in_step_panel)', () => {
  const v = fightStepView({ step: 'PILE_IN', player: 1, piling_in_player: 1, eligible_units: { U_A: { name: 'Boyz', engaged: true }, U_E: { name: 'Stormboyz', engaged: false } } })!;
  assert.equal(v.title, 'PILE IN STEP — PLAYER 1');
  assert.deepEqual(v.rows.map((r) => [r.unitId, r.tag, r.actionable]), [['U_A', 'Engaged', true], ['U_E', 'Charged', true]]);
  assert.equal(v.rows[0].title, 'Boyz — Engaged — every engaged enemy is a pile-in target');
  assert.equal(v.rows[1].title, 'Stormboyz — Charged this turn — pick enemy units within 5" as targets');
  assert.equal(fightStepView(null), null);
  assert.equal(fightStepView({ step: 'FIGHT' }), null);
});

test('fightStepView: Consolidate rows, actionable first, mode tags (_populate_consolidation_step_panel)', () => {
  const v = fightStepView({
    step: 'CONSOLIDATE', player: 2, consolidating_player: 2,
    eligible_units: { U_X: { name: 'Stuck', mode: '' }, U_O: { name: 'Guard', mode: 'objective', objective_label: 'NML 1' }, U_G: { name: 'Wardens', mode: 'ongoing' }, U_N: { name: 'Bikes', mode: 'engaging' } },
  })!;
  assert.equal(v.title, 'CONSOLIDATE STEP — PLAYER 2');
  assert.deepEqual(v.rows.map((r) => r.unitId), ['U_O', 'U_G', 'U_N', 'U_X'], 'the inert row last');
  assert.deepEqual(v.rows.map((r) => r.tag), ['Objective (NML 1)', 'Ongoing', 'Engaging', 'No move possible']);
  assert.equal(v.rows[0].title, 'Guard — Objective within 3": may move onto NML 1 (pick another in the dialog)');
  assert.equal(v.rows[3].actionable, false);
});

test('the step section html: header, filter from 6 units, waiting note, busy state, End button', () => {
  const units: Obj = {};
  for (let i = 0; i < 6; i++) units[`U_${i}`] = { name: i === 3 ? 'Nobz' : `Boyz ${i}`, engaged: true };
  const v = fightStepView({ step: 'PILE_IN', player: 1, eligible_units: units })!;
  const html = fightStepHtml(v, { waiting: false, busy: false, filter: '', endButton: '<button id="fight-step-end">End Pile In (Player 1)</button>' });
  assert.match(html, /ELIGIBLE UNITS \(6\) — CLICK ONE TO PILE IN/);
  assert.match(html, /id="fight-step-filter"/, 'filter box at 6 units');
  assert.match(html, /id="PileIn_U_3"[^>]*>Nobz {2}\[Engaged\]</);
  assert.match(html, /End Pile In \(Player 1\)/);
  const filtered = fightStepHtml(v, { waiting: false, busy: false, filter: 'nob', endButton: '' });
  assert.match(filtered, /ELIGIBLE UNITS \(1 of 6\)/);
  assert.equal((filtered.match(/ hidden/g) ?? []).length, 6, 'five rows and the empty hint hidden');
  const none = fightStepHtml(v, { waiting: false, busy: false, filter: 'grot', endButton: '' });
  assert.ok(none.includes('No eligible unit matches &quot;grot&quot; — clear the filter to see all 6.'), none);
  const busy = fightStepHtml(v, { waiting: false, busy: true, filter: '', endButton: '' });
  assert.match(busy, /MOVE IN PROGRESS — FINISH IT ON THE BATTLEFIELD/);
  assert.match(busy, /Drag the unit&#39;s models on the battlefield/);
  assert.equal((busy.match(/data-ui="fight-step-unit"[^>]* disabled/g) ?? []).length, 6, 'rows disabled while a move is in progress');
  const small = fightStepView({ step: 'PILE_IN', player: 2, eligible_units: { U_A: { name: 'A', engaged: true } } })!;
  assert.doesNotMatch(fightStepHtml(small, { waiting: false, busy: false, filter: '', endButton: '' }), /fight-step-filter/, 'no filter under 6 units');
  const wait = fightStepHtml(small, { waiting: true, busy: false, filter: '', endButton: '<button>x</button>' });
  assert.match(wait, /Waiting for Player 2 to finish their pile-in moves\.\.\./);
  assert.doesNotMatch(wait, /fight-step-unit|<button>x/, 'no list and no End button while waiting');
});

test('filter helpers (_apply_step_filter / _refresh_step_list_header)', () => {
  assert.ok(stepRowMatches({ name: 'Boyz', tag: 'Engaged' }, 'ENGA'));
  assert.ok(!stepRowMatches({ name: 'Boyz', tag: 'Engaged' }, 'charged'));
  assert.equal(stepListHeader('CONSOLIDATE', 2, 2), 'ELIGIBLE UNITS (2) — CLICK ONE TO CONSOLIDATE');
  assert.equal(stepFilterEmptyHint(' x ', 4), 'No eligible unit matches "x" — clear the filter to see all 4.');
});

function board(phase: number, wounds: number[], owner = 2): Obj {
  return {
    meta: { phase, battle_round: 2, active_player: 1 },
    units: {
      U_ATT: { owner: 1, meta: { name: 'Nobz' }, models: [{ wounds: 2, current_wounds: 2 }] },
      U_TGT: { owner, meta: { name: 'Guard' }, models: wounds.map((w) => ({ wounds: 3, current_wounds: w, alive: w > 0 })) },
    },
  };
}

test('PhaseDamageTally: wounds per attacker owner, kills, once per Fight phase (T-093)', () => {
  const t = new PhaseDamageTally();
  t.observe(board(10, [3, 3]), []);
  assert.match(t.html(board(10, [3, 3])), /PHASE DAMAGE — P1: 0 \| P2: 0/);
  assert.match(t.html(board(10, [3, 3])), /No fighters yet/);
  const ev = [{ type: 'attacks_resolved', unitId: 'U_ATT', targetId: 'U_TGT', melee: true, result: { success: true, diffs: [
    { op: 'set', path: 'units.U_TGT.models.0.current_wounds', value: 0 },
    { op: 'set', path: 'units.U_TGT.models.0.alive', value: false },
    { op: 'set', path: 'units.U_TGT.models.1.current_wounds', value: 2 },
    { op: 'set', path: 'units.U_ATT.models.0.current_wounds', value: 1 },
  ] } }];
  const after = board(10, [0, 2]);
  t.observe(after, ev);
  assert.equal(t.p1, 4, '3 (kill) + 1');
  assert.equal(t.p2, 0);
  assert.deepEqual(t.units.get('U_ATT'), { wounds_dealt: 4, kills_inflicted: 1, owner: 1 });
  const h = t.html(after);
  assert.match(h, /Phase Damage — P1: 4 \| P2: 0/);
  assert.match(h, /Nobz: 4W, 1K/);
  assert.match(h, /color:#5070ff/);
  t.observe(after, ev);
  assert.equal(t.p1, 4, 'the same events are not counted twice');
  // GODOT DEFECT Y6-14: two confirmed attacks on the same target -> the same diffs counted per emission
  const t2 = new PhaseDamageTally();
  t2.observe(board(10, [3, 3]), []);
  t2.observe(board(10, [2, 3]), [ev[0], ev[0]].map((e) => ({ ...e, result: { diffs: [{ op: 'set', path: 'units.U_TGT.models.0.current_wounds', value: 2 }] } })));
  assert.equal(t2.p1, 2, 'counted once per attacks_resolved');
  // a new Fight phase starts from zero
  t.observe({ ...after, meta: { phase: 10, battle_round: 2, active_player: 2 } }, []);
  assert.equal(t.p1, 0);
  assert.equal(t.units.size, 0);
});

test('fightBannerView: FightPhaseStateBanner.update_state over the selection data (row 51)', () => {
  assert.equal(fightBannerView({ meta: { phase: 10 }, phase_state: { fight: {} } }), null, 'hidden before the first selection');
  const data = { current_subphase: 'REMAINING_COMBATS', selecting_player: 2, units_that_fought: ['U_A'], fights_first_units: { '1': ['U_F'] }, remaining_units: { '1': ['U_A', 'U_B'], '2': ['U_C'] } };
  const v = fightBannerView({ meta: { phase: 10 }, phase_state: { fight: { _pending_fight_selection_data: data } } })!;
  assert.equal(v.subphaseText, '\u2620  REMAINING COMBATS');
  assert.equal(v.playerText, 'Player 2 Selects');
  assert.equal(v.unitsText, '2 units remaining', 'U_B and U_C (U_A fought; Fights First units are not counted)');
  const one = fightBannerView({ meta: { phase: 10 }, phase_state: { fight: { _pending_fight_selection_data: { ...data, units_that_fought: ['U_A', 'U_B'] } } } })!;
  assert.equal(one.unitsText, '1 unit remaining');
  const h = fightBannerHtml(v, { text: subphaseTransitionText('PILE_IN', 'FIGHT'), to: 'FIGHT', elapsedMs: 300 });
  assert.match(h, /id="fight-banner" data-subphase="REMAINING_COMBATS" data-player="2" data-remaining="2"/);
  assert.match(h, /PILE_IN COMPLETE → FIGHT/);
  assert.match(h, /animation:fb-fade 1800ms linear -300ms/);
  assert.doesNotMatch(fightBannerHtml(v, { text: 'x', to: 'FIGHT', elapsedMs: 1900 }), /fight-banner-transition/, 'the overlay is gone after 1.8 s');
  assert.equal(subphaseTransitionText('FIGHTS_FIRST', 'CONSOLIDATE'), 'FIGHTS FIRST COMPLETE → CONSOLIDATE');
});

test('fightSequenceRows / fightSequenceHtml: FIGHT SEQUENCE tags and the static FIGHT STATUS (row 54)', () => {
  const st = { units: { U_A: { meta: { name: 'Boyz', display_name: 'Boyz Alpha' } }, U_B: { meta: { name: 'Guard' } }, U_C: { meta: { name: 'Nobz' } }, U_D: { meta: { name: 'Grots' } } } };
  const rows = fightSequenceRows(st, { sequence: ['U_A', 'U_B', 'U_C', 'U_D'], active: 'U_B', fought: ['U_A'], candidates: ['U_C'] });
  assert.deepEqual(rows.map((r) => r.text), ['Boyz Alpha [FOUGHT]', 'Guard [ACTIVE]', 'Nobz [CAN PICK]', 'Grots']);
  const h = fightSequenceHtml(rows, (u) => (u === 'U_C' ? '<button data-unit="U_C">Nobz [CAN PICK]</button>' : ''));
  assert.match(h, /<b>FIGHT SEQUENCE<\/b>/);
  assert.match(h, /<button data-unit="U_C">/);
  assert.match(h, /data-unit="U_A" data-tag="FOUGHT">Boyz Alpha \[FOUGHT\]</);
  assert.match(h, /<b>FIGHT STATUS<\/b><div id="fight-status-text">No active fights<\/div>/, 'GODOT DEFECT Y6-15: never updated');
});
