// The Tank Shock (CRUSHING IMPACT, 15.06) prompt: Godot's ChargeController opens TankShockDialog (40k/dialogs/TankShockDialog.gd)
// on tank_shock_opportunity, one "Tank Shock (1 CP)" button per eligible target (unit_name, model_count) and Decline; the
// button sends USE_TANK_SHOCK with payload.target_unit_id. The engine offers USE_TANK_SHOCK without a target (the
// target is the dialog's choice), so the board's generic Yes/No had no accepted Yes: a human could never Tank Shock
// (g70 human-game, head 3: "Missing target_unit_id for Tank Shock"). A missing port (both profiles), not a copied defect.
// g72 step 242: P1's Battlewagon Gamma charges the Allarus Custodians (recorded steps 242-246), then the decision.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { liveSessionFromRecipe } from '../src/setup.ts';
import * as F from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const REC = JSON.parse(readFileSync(new URL('./fixtures/g72_tank_shock_seq242.actions.json', import.meta.url), 'utf8')) as { testModeSeed: number; rngCounter: number; actions: Dict[] };

function atTankShock(fixed: boolean) {
  const r = loadSave(readFileSync(new URL('./fixtures/g72_tank_shock_seq242.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  r.state.meta.rules_profile = { fixed: fixed ? ['D-STRAT-2'] : [] };
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: REC.testModeSeed, rngCounter: REC.rngCounter, windowCursor: 0, seats: 'human', prologue: 'reenter' });
  // windows on the way (the charger's own IMPENDING KRUNCH after the move, then Tank Shock): declined, as recorded
  const events: Dict[] = [];
  const decl = (): void => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; events.push(...((s.dispatch(F.declineWindowAction(w)) as Dict).events ?? [])); } };
  for (const a of REC.actions) {
    decl();
    const res = s.dispatch(structuredClone(a)) as Dict;
    assert.ok(res.success, `${String(a.type)}: ${String(res.error ?? '')}`);
    events.push(...(res.events ?? []));
  }
  decl();
  assert.equal(s.state.phase_state?.charge?.awaiting_tank_shock, true, 'the Battlewagon\'s charge opened Tank Shock');
  const d = F.decisionsFrom(events).find((x) => x.kind === 'tank_shock');
  assert.ok(d, 'the charge move raised the tank_shock decision');
  return { s, d };
}

for (const fixed of [false, true]) {
  test(`Tank Shock prompt (${fixed ? 'fixed' : 'faithful'}): one accepted "Tank Shock (1 CP)" answer per eligible target, plus Decline`, () => {
    const { s, d } = atTankShock(fixed);
    const targets = (d.data.eligible_targets ?? []) as Dict[];
    assert.ok(targets.length > 0 && targets.some((t) => t.unit_id === 'U_ALLARUS_CUSTODIANS_A'), JSON.stringify(targets));
    const answers = F.decisionAnswers((a) => s.validate(a), [], d, s.state);
    const uses = answers.filter((a) => a.type === 'USE_TANK_SHOCK');
    assert.deepEqual(uses.map((a) => String(a.payload?.target_unit_id)), targets.map((t) => String(t.unit_id)), 'one Use per target, each carrying it');
    for (const a of uses) assert.match(String(a.description), /^Tank Shock \(1 CP\): .+ \(\d+ models?\)$/);
    assert.ok(answers.some((a) => a.type === 'DECLINE_TANK_SHOCK' && a.description === 'Decline'), 'and Decline');
    const cp = Number(s.state.players['1'].cp);
    const use = uses.find((a) => a.payload.target_unit_id === 'U_ALLARUS_CUSTODIANS_A')!;
    const res = s.dispatch(use);
    assert.ok(res.success, String(res.error ?? ''));
    assert.ok(F.answersDecision(d, use), 'the answer closes the prompt');
    assert.equal(Number(s.state.players['1'].cp), cp - 1, 'CRUSHING IMPACT: 1 CP spent');
    assert.ok(!F.decisionAnswers((a) => s.validate(a), [], d, s.state).length, 'answered: nothing left to press');
  });
}

test('Tank Shock prompt: Decline is accepted', () => {
  const { s, d } = atTankShock(true);
  const dec = F.decisionAnswers((a) => s.validate(a), [], d, s.state).find((a) => a.type === 'DECLINE_TANK_SHOCK')!;
  assert.ok(s.dispatch(dec).success);
});
