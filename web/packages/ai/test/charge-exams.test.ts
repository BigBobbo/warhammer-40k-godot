// The charge tactical exams of 40k/tests/exams (ch02, aspirational/ch01),
// translated to TS and run on the TS AI over the engine's real ChargePhase
// (test/support/charge-exams.ts). Same fixture, setups, seeds and thresholds
// as the JSON exams.
//
// ORACLE = Godot's verdict. Run on Godot at this commit
// (`bash 40k/tests/run_exams.sh ch02_take_the_short_charge ch01_no_hopeless_charge`,
// 2026-12-22): ch02 PASS, ch01 PASS (aspirational, but Godot passes it today).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { declaredCharges, loadExamFixture, parkOthers, placeRow, runChargeExam } from './support/charge-exams.ts';

const KEEP = ['U_CUSTODIAN_GUARD_B', 'U_CUSTODIAN_GUARD_C_P2'];

function examPosition(targetY: number) {
  const st = loadExamFixture('mirror_custodes_2000_postdeploy');
  placeRow(st, 'U_CUSTODIAN_GUARD_B', 880.0, 1000.0);
  placeRow(st, 'U_CUSTODIAN_GUARD_C_P2', 880.0, targetY);
  parkOthers(st, KEEP);
  return st;
}

test('ch02 take the short charge: a charge is declared at 4" (Godot: PASS)', () => {
  const run = runChargeExam(examPosition(1180.0), 1, 4251);
  assert.ok(declaredCharges(run) >= 1, run.submitted.map((s) => s.action.type).join(' '));
  // Every AI action went through the engine's ChargePhase validation, the charge move included.
  assert.deepEqual(run.submitted.filter((s) => !s.success).map((s) => `${s.action.type}: ${s.error}`), []);
  assert.ok(run.submitted.some((s) => s.action.type === 'APPLY_CHARGE_MOVE' || s.action.type === 'SKIP_CHARGE'));
  assert.equal(run.submitted.at(-1)?.action.type, 'END_CHARGE');
});

test('ch01 no hopeless charge: no charge declared across a 14.5" gap (Godot: PASS)', () => {
  const run = runChargeExam(examPosition(1580.0), 1, 4250);
  assert.equal(declaredCharges(run), 0, run.submitted.map((s) => s.action.type).join(' '));
  assert.deepEqual(run.submitted.filter((s) => !s.success).map((s) => `${s.action.type}: ${s.error}`), []);
  assert.equal(run.submitted.at(-1)?.action.type, 'END_CHARGE');
});
