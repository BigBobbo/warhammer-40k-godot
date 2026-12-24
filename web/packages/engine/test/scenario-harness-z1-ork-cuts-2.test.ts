// The scenario harness's bindings for the last four Ork cut rows (Z1, task 40):
//   ork11e_charge_flags_end_of_turn   SceneRefs.main().charge_controller._refresh_ui() as a redraw; the ChargeController
//                                     list row reads; FightSequencer.next_selection
//   ork11e_readied_brawlers           the READIED BRAWLERS follow-up's DisembarkDialog (Disembark / Stay Embarked) and
//                                     DisembarkController placement by board clicks -> CONFIRM_DISEMBARK
//   ork11e_stomping_juggernaut(_charge) TerrainManager (terrain_features.append, terrain_loaded.emit,
//                                     can_move_through_11e), PackedVector2Array, ChargePhase._charge_terrain_keywords /
//                                     get_completed_charges, the Roll Charge button read, the pending charge check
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

test('the four Ork rows convert with no cut and pass (a run-time stop only where run-all injects a board model)', () => {
  for (const id of ['ork11e_charge_flags_end_of_turn', 'ork11e_readied_brawlers', 'ork11e_stomping_juggernaut', 'ork11e_stomping_juggernaut_charge']) {
    const c = conv(id);
    assert.equal(c.status, 'converted', id);
    const r = runConverted(c);
    assert.equal(r.outcome, 'pass', `${id}: ${JSON.stringify(r).slice(0, 400)}`);
    // run-all (game-test) injects the board's models (snapToContact, movePreview) and plays every step (Z1 verified:
    // all four COMPLETE there); without them here, the only run-time stop allowed is one of those injections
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
  assert.equal(r.step(sc.steps[5]).status, 'pass'); // "false|true"
  // The same check with the wall's own keywords flipped: a plain move along the wall (not across it) is allowed.
  const along = 'var kw = GameState.get_unit("U_DEFF_DREAD_A").meta.keywords\nreturn TerrainManager.can_move_through_11e(kw, Vector2(400, 772.76), Vector2(400, 700), [], null).allowed';
  assert.equal(r.step(script(along, true)).status, 'pass');
  // An unbound TerrainManager member stays out of the engine class.
  assert.notEqual(classifyStep(script('return TerrainManager.is_model_hidden(GameState.get_unit("X").models[0])', false)).cls, 'engine');
});

test('the DisembarkDialog: closed outside the follow-up (the optional window click passes, the buttons fail)', () => {
  // AI3's DisembarkDialog binding (harness.ts disembarkDialogStep) carries the READIED BRAWLERS flow; Z1's twin was dropped (Y2).
  const r = fresh('ork11e_readied_brawlers');
  assert.equal(r.step({ act: 'disembark_dialog_window', node: '/root/DisembarkDialog', optional: true }).status, 'pass');
  assert.equal(r.step({ act: 'disembark_dialog_ok', button_text: 'Disembark' }).status, 'fail');
  assert.equal(r.step({ act: 'disembark_dialog_cancel', button_text: 'Stay Embarked' }).status, 'fail');
  assert.equal(r.step({ act: 'disembark_dialog_visible', node: '/root/DisembarkDialog' }).status, 'fail');
  // the converted scenario maps the dialog's window, its buttons and the placement clicks
  const acts = conv('ork11e_readied_brawlers').steps.map((s) => String(s.act));
  assert.ok(acts.includes('disembark_dialog_window'));
  assert.ok(acts.includes('disembark_dialog_ok') || acts.includes('disembark_dialog_cancel'));
  assert.ok(acts.filter((a) => a === 'board_click').length >= 1);
  assert.equal(classifyStep({ act: 'click_node', button_text: 'Stay Embarked' }).cls, 'mapped');
});

test('ChargeController reads: one list row, the Roll Charge button usable, the pending charge check', () => {
  assert.equal(classifyStep(script('str(main.charge_controller.unit_selector.get_item_metadata(0))', 'X')).cls, 'mapped');
  assert.equal(classifyStep(script('main.charge_controller.roll_button.visible and not main.charge_controller.roll_button.disabled', true)).cls, 'mapped');
  const sj = scenario('ork11e_stomping_juggernaut_charge');
  assert.equal(classifyStep(sj.steps[31]).cls, 'mapped');
  // the redraw through SceneRefs.main() keeps the charge_flags setup an engine script
  assert.equal(classifyStep(scenario('ork11e_charge_flags_end_of_turn').steps[4]).cls, 'engine');
});
