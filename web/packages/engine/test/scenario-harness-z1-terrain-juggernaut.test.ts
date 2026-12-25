// The scenario harness's bindings for ork11e_stomping_juggernaut(_charge) (Z1, task 40): TerrainManager
// (terrain_features.append, terrain_loaded.emit, can_move_through_11e), PackedVector2Array,
// ChargePhase._charge_terrain_keywords / get_completed_charges / get_failed_charge_attempts, the Roll Charge button
// read and the pending-charge check. (The READIED BRAWLERS DisembarkDialog and the charge-flags reads are AI3's.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { classifyStep } from './support/scenarios/classify.ts';
import type { ConvertedScenario } from './support/scenarios/classify.ts';
import { runConverted } from './support/scenarios/run.ts';
import { Interpreter, parseScript } from './support/scenarios/gdscript.ts';

type Dict = { [k: string]: any };
const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const CONVERTED = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/scenarios/converted.json', import.meta.url)), 'utf8')) as ConvertedScenario[];
const conv = (id: string): ConvertedScenario => CONVERTED.find((c) => c.id === id)!;
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));
const fresh = (id: string): ScenarioRun => new ScenarioRun({ ...scenario(id), steps: [] }, null);
const script = (src: string, equals: unknown): ScenarioStep => ({ act: 'execute_script', multiline: true, script: src, equals });

test('PackedVector2Array([Vector2, ...]) is the points as {x, y}', () => {
  assert.deepEqual(new Interpreter({}).run(parseScript('return PackedVector2Array([Vector2(1, 2), Vector2(3.5, 4)])', true)), [{ x: 1, y: 2 }, { x: 3.5, y: 4 }]);
});

test('both STOMPING JUGGERNAUT rows convert with no cut and pass (a run-time stop only where run-all injects a board model)', () => {
  for (const id of ['ork11e_stomping_juggernaut', 'ork11e_stomping_juggernaut_charge']) {
    const c = conv(id);
    assert.equal(c.status, 'converted', id);
    const r = runConverted(c);
    assert.equal(r.outcome, 'pass', `${id}: ${JSON.stringify(r).slice(0, 400)}`);
    const cut = (r as Dict).runtimeCut;
    assert.ok(cut === undefined || /run-all injects @w40k\/board/.test(String(cut.why)), `${id}: run-time cut ${JSON.stringify(cut)}`);
  }
});

test('TerrainManager: a scenario wall blocks a non-MOBILE path, MOBILE passes; the board gets the piece as a new array', () => {
  const sc = scenario('ork11e_stomping_juggernaut');
  const setup = sc.steps[3];
  assert.equal(classifyStep(setup).cls, 'engine');
  const r = fresh('ork11e_stomping_juggernaut');
  const before = (r.state.board as Dict).terrain_features;
  const n = ((before ?? []) as unknown[]).length;
  assert.equal(r.step(setup).status, 'pass');
  const after = (r.state.board as Dict).terrain_features as Dict[];
  assert.notEqual(after, before);
  assert.equal(after.length, n + 1);
  assert.equal(after[n].id, 'ork11e_test_wall');
  assert.equal(r.step(sc.steps[5]).status, 'pass'); // "false|true": the wall blocks a walker, MOBILE passes it
  const along = 'var kw = GameState.get_unit("U_DEFF_DREAD_A").meta.keywords\nreturn TerrainManager.can_move_through_11e(kw, Vector2(400, 772.76), Vector2(400, 700), [], null).allowed';
  assert.equal(r.step(script(along, true)).status, 'pass');
  assert.notEqual(classifyStep(script('return TerrainManager.is_model_hidden(GameState.get_unit("X").models[0])', false)).cls, 'engine');
});

test('ChargeController reads: the Roll Charge button usable, the pending charge check', () => {
  assert.equal(classifyStep(script('main.charge_controller.roll_button.visible and not main.charge_controller.roll_button.disabled', true)).cls, 'mapped');
  assert.equal(classifyStep(scenario('ork11e_stomping_juggernaut_charge').steps[31]).cls, 'mapped');
});
