// The scenario harness's ChargeController script surface (AI3, core-rules batch 5; batch 6's PileInDialog checks below): set() of its plain vars
// (active_unit_id / selected_targets / charge_distance), _on_unit_selected(i) (an index out of range does nothing),
// target_list.select(i) + _on_target_selected(i), the Declare / Roll handlers, and reads of its state —
// awaiting_movement / charge_distance / models_to_move (_enable_charge_movement: the unit's alive models and its
// attached characters' "<char>:<model>") that follow the roll whichever unit the panel shows (_on_charge_roll_made
// never checks active_unit_id), and a Ctrl held via the key (ctrl_via_key) toggling a target row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFixtureInfo, ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));

/** Play a converted scenario's steps before step `upTo` (its first unmodelled one); every one must pass. */
function play(id: string, upTo = Infinity): { run: ScenarioRun; cut: unknown } {
  const sc = scenario(id);
  const c = convertScenario(sc, `${id}.json`, readFixtureInfo(String(sc.fixture)));
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null);
  for (const s of c.steps) {
    if (Number(s._i) >= upTo) break;
    const o = run.step(s);
    assert.equal(o.status, 'pass', `${id} step ${String(s._i)} ${String(s.act)}: ${o.error ?? ''}`);
  }
  return { run, cut: c.cut };
}

test('classify: the controller script surface is mapped (charge_panel), by either node path', () => {
  const read = (src: string): string | undefined => classifyStep({ act: 'execute_script', script: src }).map;
  for (const src of [
    'main.charge_controller.set("active_unit_id", "U_WARBOSS_B")',
    'main.charge_controller.set("selected_targets", ["U_BLADE_CHAMPION_A"])',
    'main.charge_controller.set("charge_distance", 9)',
    'main.charge_controller.unit_selector.select(0)',
    'main.charge_controller._on_unit_selected(0)',
    'main.get_node("ChargeController")._on_unit_selected(1)',
    'main.charge_controller._on_unit_selected(main.charge_controller.get_displayed_charge_unit_ids().find("U_BOYZ_K"))',
    'main.charge_controller.target_list.select(0)',
    'main.charge_controller._on_target_selected(0)',
    'main.charge_controller._on_declare_charge_pressed()',
    'main.charge_controller._on_roll_charge_pressed()',
    'main.charge_controller.awaiting_movement',
    'main.charge_controller.models_to_move.has("U_BLADE_CHAMPION_A:m1")',
    'main.charge_controller.selected_targets == ["U_TARGET_SC"]',
    '"U_TARGET_SC" in main.charge_controller.selected_targets',
    'main.charge_controller.confirm_button.visible',
  ]) assert.equal(read(src), 'charge_panel', src);
  // a Ctrl held via the key is the same additive click (_on_target_list_gui_input reads Input.is_key_pressed)
  const ctl = classifyStep({ act: 'click_item_list', node: '/root/Main/HUD_Right/VBoxContainer/ChargeScrollContainer/ChargePanel/ChargeTargetList', index: 1, ctrl_via_key: true });
  assert.equal((ctl.args as { ctrl?: boolean } | undefined)?.ctrl, true);
});

test('Ctrl held via the key: _on_unit_selected(0), then a second target row toggles in (every step passes)', () => {
  const { cut } = play('charge_ctrl_click_real_key');
  assert.equal(cut, undefined, 'no cut left');
});

test('a dispatched DECLARE / ROLL arms the controller: awaiting_movement, charge_distance, models_to_move (incl. the attached leader)', () => {
  // charge_multi_step_movement: CHARGE_ROLL (seed 23) dispatched before set("active_unit_id") — charge_distance /
  // awaiting_movement / models_to_move.has("m1") pass up to its first per-model drag
  const a = play('charge_multi_step_movement', 28).run; // 28: a per-model charge drag (not modelled)
  assert.equal(a.step({ act: 'charge_panel', op: 'read', field: 'charge_distance', equals: 12 } as ScenarioStep).status, 'pass');
  // attached_char_charge_drag_leader: models_to_move.has("U_BLADE_CHAMPION_A:m1") and models_to_move.size() == 4
  const b = play('attached_char_charge_drag_leader', 31).run; // 31: a per-model charge drag
  assert.equal(b.step({ act: 'charge_panel', op: 'read', field: 'models_to_move_has', key: 'U_BLADE_CHAMPION_A:m1', equals: true } as ScenarioStep).status, 'pass');
});

test('classify (batch 6): the PileInDialog / ConsolidateDialog Auto buttons and FightController\'s pile-in reads are mapped', () => {
  assert.equal(classifyStep({ act: 'click_node', node: '/root/PileInDialog/Content/Buttons/AutoButton' }).map, 'pile_in_dialog_auto');
  assert.equal(classifyStep({ act: 'click_node', node: '/root/ConsolidateDialog/Content/Buttons/AutoButton' }).map, 'consolidate_dialog_auto');
  for (const src of ['main.fight_controller.pile_in_active', 'main.fight_controller.consolidate_active', 'main.fight_controller.pile_in_unit_id', 'main.fight_controller.get_pile_in_movements().size() > 0', 'main.fight_controller.current_model_positions.has("U_BLADE_CHAMPION_A:m1")']) {
    assert.equal(classifyStep({ act: 'execute_script', script: src }).map, 'pile_in_dialog_read', src);
  }
});

test('a pile-in step row with no step window opens the PileInDialog (pile_in_active, the seeded keys incl. the attached leader); Auto needs the injected solver', () => {
  // attached_char_pile_in_step_11e: PileIn_U_CUSTODIAN_GUARD_B -> pile_in_active, current_model_positions.has("U_BLADE_CHAMPION_A:m1")
  const { run } = play('attached_char_pile_in_step_11e', 16); // 16: a per-model pile-in drag (not modelled)
  assert.equal(run.step({ act: 'pile_in_dialog_read', read: 'unit_id', equals: 'U_CUSTODIAN_GUARD_B' } as ScenarioStep).status, 'pass');
  const auto = run.step({ act: 'pile_in_dialog_auto' } as ScenarioStep);
  assert.notEqual(auto.status, 'pass');
  assert.match(String(auto.error ?? ''), /no solver injected/);
});
