// The scenario harness's ChargeController panel bindings (Z2, the Orks / Custodes charge-panel cuts): the UNITS THAT
// CAN CHARGE rows (_refresh_ui: get_eligible_charge_units with a target within 12"), _on_unit_selected (the ELIGIBLE
// TARGETS rows from charge_targets_within_12), a board click on an enemy token (_try_click_select_target ->
// select_target_by_id), Declare Charge (DECLARE_CHARGE {target_unit_ids}) and Roll Charge (CHARGE_ROLL), and the
// panel reads (unit_selector / target_list rows, get_selected_items, active_unit_id).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFixtureInfo, ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));
const CP = '/root/Main/HUD_Right/VBoxContainer/ChargeScrollContainer/ChargePanel/';

test('classify: the charge panel rows / buttons and its reads are mapped (charge_panel), not cuts', () => {
  assert.equal(classifyStep({ act: 'click_item_list', node: `${CP}ChargeUnitSelector`, index: 0 }).map, 'charge_panel');
  assert.equal(classifyStep({ act: 'click_item_list', node: `${CP}ChargeTargetList`, index: 1 }).map, 'charge_panel');
  assert.equal(classifyStep({ act: 'click_node', node: `${CP}ChargeActionButtons/MainButtons/DeclareChargeButton` }).map, 'charge_panel');
  assert.equal(classifyStep({ act: 'click_node', node: `${CP}ChargeActionButtons/MainButtons/RollChargeButton` }).map, 'charge_panel');
  const read = (src: string): string | undefined => classifyStep({ act: 'execute_script', multiline: true, script: src, equals: '' }).map;
  assert.equal(read('var cc = tree.root.get_node("Main").charge_controller\nvar out = []\nfor i in range(cc.unit_selector.get_item_count()):\n\tout.append(str(cc.unit_selector.get_item_metadata(i)))\nreturn ",".join(out)'), 'charge_panel');
  assert.equal(read('var cc = tree.root.get_node("Main").charge_controller\nvar out = []\nfor i in cc.target_list.get_selected_items():\n\tout.append(str(cc.target_list.get_item_metadata(i)))\nreturn ",".join(out)'), 'charge_panel');
  assert.equal(read('main.charge_controller.active_unit_id'), 'charge_panel');
  // (AI3 batch 5 maps models_to_move and the rest of the controller's state: scenario-harness-ai3-charge-ctl.test.ts)
  // its visuals are still a UI cut
  assert.notEqual(read('main.charge_controller.range_visual.get_child_count()'), 'charge_panel');
});

test('Blitz Brigade charge: pick the Battlewagon row, click Custodian Guard Delta, Declare, Roll -> the free Unstoppable Momentum re-roll (every converted step passes)', () => {
  const sc = scenario('ork11e_det_blitz_brigade_charge');
  const c = convertScenario(sc, 'ork11e_det_blitz_brigade_charge.json', readFixtureInfo(String(sc.fixture)));
  assert.equal(c.cut, undefined, `no cut left: ${JSON.stringify(c.cut)}`);
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null);
  for (const s of c.steps) {
    const o = run.step(s);
    assert.equal(o.status, 'pass', `step ${String(s._i)} ${String(s.act)}: ${o.error ?? ''}`);
  }
  const ph = (run.state.phase_state ?? {}) as { [k: string]: any };
  assert.equal(ph.charge?.ability_reroll_used, true, 'the free re-roll was used (step 26)');
});

test('Sally Forth: the advanced Witchseekers are listed among the units that can charge', () => {
  const sc = scenario('cus11e_enh_sally_forth');
  const c = convertScenario(sc, 'cus11e_enh_sally_forth.json', readFixtureInfo(String(sc.fixture)));
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null);
  for (const s of c.steps) {
    const o = run.step(s);
    assert.equal(o.status, 'pass', `step ${String(s._i)} ${String(s.act)}: ${o.error ?? ''}`);
  }
});
