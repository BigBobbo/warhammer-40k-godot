// The movement tactical exams of 40k/tests/exams (mv01-mv04, sec01, slow/sc02),
// translated to TS and run on the TS AI (test/support/movement-exams.ts — see
// its header: the move executor is a STAND-IN until the engine's Movement phase
// handler lands). Same fixtures, setups, seeds and thresholds as the JSON exams.
//
// ORACLE = Godot's verdict, not the exam's hope. Run on Godot at this commit
// (`bash 40k/tests/run_exams.sh <id>`, 2026-12-22), several of these exams FAIL
// in Godot itself (their objective coordinates predate the current fixture
// layout, and mv04's term-sum check counts gap_inches / adv_chance, which the
// candidate cards carry). The TS AI must reach the same verdict per assertion:
//   mv01  FAIL (Godot 4.216" / 0 records)   mv02 PASS   mv03 FAIL (Godot 6.019")
//   mv04  count PASS, term sums FAIL (Godot 59)   sec01 PASS
//   sc02  PASS on Godot's Advance dice; compared at the decision level (see the test)
// Values differ from Godot's (the stand-in executor, no Advance dice, no
// Command phase): only the verdicts are compared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closestInches, loadFixture, parkOthers, runMovementExam } from './support/movement-exams.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

test('mv01 take the free objective: same verdicts as Godot (both assertions fail there)', () => {
  const st = loadFixture('mirror_custodes_2000_postdeploy');
  st.units.U_CUSTODIAN_GUARD_B.models.forEach((m: Obj, k: number) => (m.position = { x: 300.0 + k * 32.0, y: 800.0 }));
  parkOthers(st, ['U_CUSTODIAN_GUARD_B']);
  const run = runMovementExam(st, 1, 4242);
  // Godot: FAIL (4.216"), FAIL (0).
  assert.equal(closestInches(st, 'U_CUSTODIAN_GUARD_B', { x: 400.0, y: 880.0 }) <= 3.0, false);
  const n = run.records.filter((r) => r.unit_id === 'U_CUSTODIAN_GUARD_B' && r.decision_type === 'movement'
    && r.chosen_index >= 0 && String(r.candidates[r.chosen_index]?.description ?? '').includes('obj_nml_1')).length;
  assert.equal(n >= 1, false, `movement records naming obj_nml_1: ${n}`);
});

test('mv02 hold what you score: Allarus Custodians stay within 3" of obj_center in round 3', () => {
  const st = loadFixture('mirror_custodes_2000_postdeploy');
  st.meta.battle_round = 3;
  st.units.U_ALLARUS_CUSTODIANS_A.models.forEach((m: Obj, k: number) => (m.position = { x: 870.0 + k * 32.0, y: 1195.0 }));
  parkOthers(st, ['U_ALLARUS_CUSTODIANS_A']);
  runMovementExam(st, 1, 4243);
  assert.ok(closestInches(st, 'U_ALLARUS_CUSTODIANS_A', { x: 880.0, y: 1200.0 }) <= 3.0);
});

test('mv03 prefer the reachable objective: same verdict as Godot (fails there)', () => {
  const st = loadFixture('mirror_custodes_2000_postdeploy');
  st.units.U_CUSTODIAN_GUARD_B.models.forEach((m: Obj, k: number) => (m.position = { x: 400.0 + k * 32.0, y: 1050.0 }));
  parkOthers(st, ['U_CUSTODIAN_GUARD_B']);
  runMovementExam(st, 1, 4244);
  // Godot: FAIL (6.019").
  assert.equal(closestInches(st, 'U_CUSTODIAN_GUARD_B', { x: 400.0, y: 880.0 }) <= 3.0, false);
});

test('mv04 every mover is recorded: same verdicts as Godot (count passes, term sums fail)', () => {
  const st = loadFixture('mirror_custodes_2000_postdeploy');
  const run = runMovementExam(st, 1, 4245);
  const mv = run.records.filter((r) => r.decision_type === 'movement');
  assert.ok(mv.filter((r) => (r.candidates ?? []).length >= 2).length >= 6);
  const SKIP = new Set(['assigned_by', 'expected_vp', 'distance_inches', 'turns_to_reach', 'unit_oc']);
  let bad = 0;
  for (const r of mv) {
    for (const cand of r.candidates ?? []) {
      let tot = 0.0;
      for (const [k, v] of Object.entries((cand.score_breakdown ?? {}) as Obj)) if (!SKIP.has(k) && typeof v === 'number') tot += v;
      if (Math.abs(tot - Number(cand.score ?? 0.0)) > 0.01) bad += 1;
    }
  }
  // Godot: FAIL (59 candidates).
  assert.ok(bad > 0, `term-sum mismatches: ${bad}`);
});

test('sec01 secondary terms reach movement: a movement candidate carries a non-zero secondary_* term', () => {
  const st = loadFixture('mirror_custodes_2000_postdeploy');
  st.meta.battle_round = 2;
  const run = runMovementExam(st, 1, 4252);
  let n = 0;
  for (const r of run.records.filter((x) => x.decision_type === 'movement')) {
    for (const cand of r.candidates ?? []) for (const [k, v] of Object.entries((cand.score_breakdown ?? {}) as Obj)) if (k.startsWith('secondary_') && Math.abs(Number(v)) > 0.0001) n += 1;
  }
  assert.ok(n >= 1, `secondary terms: ${n}`);
});

test('sc02 (slow list) screen covers the gap: the same Mek / Gretchin decisions as Godot', () => {
  const st = loadFixture('mirror_orks_2000_postdeploy');
  for (const m of st.units.U_MEK_A.models) m.position = { x: 880.0, y: 700.0 };
  st.units.U_GRETCHIN_A.models.forEach((m: Obj, k: number) => (m.position = { x: 800.0 + (k % 6) * 32.0, y: 620.0 + Math.trunc(k / 6) * 32.0 }));
  st.units.U_DEFFKOPTAS_A_P2.models.forEach((m: Obj, k: number) => (m.position = { x: 880.0 + k * 32.0, y: 1500.0 }));
  let fi = 0;
  for (const uid of ['U_DEFFKILLA_WARTRIKE_A', 'U_DEFFKILLA_WARTRIKE_B', 'U_WAZDAKKA_GUTSMEK_A']) {
    const u = st.units[uid];
    if (u === undefined) continue;
    for (const m of u.models) {
      m.position = { x: 120.0 + fi * 120.0, y: 120.0 };
      fi += 1;
    }
  }
  for (const uid of Object.keys(st.units)) {
    const u = st.units[uid];
    if (Number(u.owner) !== 2 || uid === 'U_DEFFKOPTAS_A_P2') continue;
    for (const m of u.models) {
      m.alive = false;
      m.current_wounds = 0;
    }
  }
  const run = runMovementExam(st, 1, 4247);
  // Godot PASSES this exam, but its verdict rides on the Advance dice (Gretchin
  // rolled a 6 for 12", the Mek a re-rolled 3), which the stand-in executor does
  // not roll (it moves M+2"). The decisions themselves are what the port owns:
  // Godot's debug log of the exam run (2026-12-22) has these two first.
  const byUnit = (uid: string) => String(run.decisions.find((d) => d.actor_unit_id === uid)?._ai_description ?? '');
  assert.equal(byUnit('U_MEK_A'), 'Mek advances toward obj_center (capturing it (enemy can bring ~12 OC next move); Advancing: 6.9" to go, any roll gets there this turn — quicker to reach than Warbikers Gamma (6.9" away, there this turn on an Advance (any roll) at M6 vs 15.8" away, 50% to get there this turn on an Advance, else in 2 turns at M12))');
  assert.equal(byUnit('U_GRETCHIN_A'), 'Gretchin Alpha advances toward obj_nml_2 (capturing it (enemy can bring ~12 OC next move))');
  assert.equal(run.decisions[0].actor_unit_id, 'U_MEK_A');
  assert.equal(run.decisions[1].actor_unit_id, 'U_GRETCHIN_A');
});
