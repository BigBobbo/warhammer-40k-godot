// The scenario harness's Z4 (Custodes) bindings: the cus11e_det_* / cus11e_enh_* setup scripts' codex loads
// (CustodesDetachments.gd's detachment-rule queries, CustodesEnhancements.apply_list_build), the KatahStanceDialog
// click Godot no longer has (a no-op), and ShootingPhase._cus11e_reroll_label (PRIME TARGET's free re-roll header).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ScenarioRun, readFixtureInfo } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';
import { runConverted } from './support/scenarios/run.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));
const converted = (id: string) => convertScenario(scenario(id), `sp/${id}.json`, readFixtureInfo(String(scenario(id).fixture)));
const isSetup = (s: ScenarioStep): boolean => /load\("res:\/\/scripts\/codex\/custodes\/Custodes(Detachments|Enhancements)\.gd"\)/.test(String(s.script ?? ''));
const setupStep = (id: string): ScenarioStep => scenario(id).steps.find(isSetup)!;

// The setup scripts that set factions[p].detachment and query the Custodes codex once (Godot: the scenario's
// recorded `equals`); cus11e_det_grav_assault_force also reads another save (StateSerializer / FileAccess / JSON).
const SETUP = ['cus11e_enh_auriferous_orb', 'cus11e_det_honoured_companions', 'cus11e_det_aquilan_shield', 'cus11e_det_shadowkeepers', 'cus11e_det_dread_host', 'cus11e_det_might_of_the_moritoi', 'cus11e_enh_unstoppable_destroyer', 'cus11e_det_solar_watch', 'cus11e_enh_eagles_eye'];

test('the Custodes setup scripts classify as engine (CustodesDetachments.gd / CustodesEnhancements.gd loads)', () => {
  for (const id of SETUP) assert.equal(classifyStep(setupStep(id)).cls, 'engine', id);
  // Another Custodes method, not ported to the harness: still a cut.
  assert.equal(classifyStep({ act: 'execute_script', multiline: true, script: 'return load("res://scripts/codex/custodes/CustodesDetachments.gd").move_bonus_inches(GameState.state.units["X"])', equals: 0 }).cls, 'cut');
  // grav_assault_force also reads another save (FileAccess.get_file_as_string + StateSerializer._decompress_json +
  // JSON.parse_string): bound by Z4's grav_assault_force patch, so it is an engine step too.
  assert.equal(classifyStep(setupStep('cus11e_det_grav_assault_force')).cls, 'engine');
});

test('each setup script returns the value Godot recorded (its `equals`), up to the step', () => {
  for (const id of SETUP) {
    const sc = scenario(id);
    const i = sc.steps.findIndex(isSetup);
    const r = new ScenarioRun({ ...sc, steps: [] }, null);
    // the steps before it (phase checks, a declined window) only reach the state through the engine
    for (const s of converted(id).steps.filter((x) => typeof (x as unknown as { _i?: number })._i === 'number' && (x as unknown as { _i: number })._i < i)) r.step(s as ScenarioStep);
    const o = r.step(sc.steps[i]);
    assert.equal(o.status, 'pass', `${id} step ${i}: ${JSON.stringify(o).slice(0, 300)}`);
  }
});

test('CustodesDetachments below_starting_strength / below_half_strength (Might of the Moritoi: the OC bonus goes)', () => {
  const sc = scenario('cus11e_det_might_of_the_moritoi');
  const i = sc.steps.findIndex((s) => /below_half_strength/.test(String(s.script ?? '')));
  assert.equal(classifyStep(sc.steps[i]).cls, 'engine');
});

test('KatahStanceDialog (removed from Godot): its click_if_visible is a no-op', () => {
  assert.equal(classifyStep({ act: 'click_if_visible', node: '/root/KatahStanceDialog/Content/Buttons/DacataraiButton' }).map, 'noop');
});

// cus11e_det_solar_watch also completes, under run-all only: its fall-back move is a board drag (run-all's injected
// drag model, @w40k/board), which the engine package does not depend on.
for (const id of ['cus11e_det_dread_host']) {
  test(`${id}: converted whole (no cut) and passes`, () => {
    const c = converted(id);
    assert.equal(c.status, 'converted', JSON.stringify(c.cut ?? null));
    const res = runConverted(c);
    assert.equal(res.outcome, 'pass', `${res.failedAt} ${res.failedAct}: ${res.error}`);
    assert.equal(res.runtimeCut, undefined);
  });
}

test('cus11e_prime_target: the dock\'s PRIME TARGET (free) re-roll header plays (the run stops later, at a UI meta write)', () => {
  const res = runConverted(converted('cus11e_prime_target'));
  assert.equal(res.outcome, 'pass', `${res.failedAt} ${res.failedAct}: ${res.error}`);
  const i = scenario('cus11e_prime_target').steps.findIndex((s) => /_cus11e_reroll_label/.test(String(s.script ?? '')));
  assert.ok((res.runtimeCut?.at ?? res.failedAt ?? Infinity) > i, `stopped at ${JSON.stringify(res.runtimeCut ?? res.failedAt ?? null)}, the label step is ${i}`);
});
