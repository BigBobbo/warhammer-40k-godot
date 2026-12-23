// The scenario harness's Ork bindings (Z1, the Orks scenario cuts): ResourceLoader.load as load, ReactiveMove11e
// group_within_objective_range, RulesEngine.ork11e_glowin_dakka_ap_bonus, ChargeController._refresh_ui as a redraw,
// lerpf / snappedf, MissionManager.objective_control_state, and the CommandPanel's CALL DA WAAAGH! button
// (CommandController._on_call_waaagh_pressed -> CALL_WAAAGH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { classifyStep } from './support/scenarios/classify.ts';
import { Interpreter, parseScript } from './support/scenarios/gdscript.ts';

type Dict = { [k: string]: any };
const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));
const fresh = (id: string): ScenarioRun => new ScenarioRun({ ...scenario(id), steps: [] }, null);
const script = (src: string, equals: unknown): ScenarioStep => ({ act: 'execute_script', multiline: true, script: src, equals });
const run = (src: string): unknown => new Interpreter({}).run(parseScript(src, true));

test('GDScript builtins: lerpf / lerp and snappedf (Math::snapped)', () => {
  assert.equal(run('return lerpf(11.0, 20.8, 0.5)'), 15.9);
  assert.equal(run('return lerp(0.0, 10.0, 0.25)'), 2.5);
  assert.equal(run('return snappedf(12.34, 0.1)'), Math.floor(12.34 / 0.1 + 0.5) * 0.1);
  assert.equal(run('return snappedf(7.0, 0.0)'), 7);
});

test('ResourceLoader.load(ReactiveMove11e.gd) is load(): engine script (ork11e_grab_it), group_within_objective_range bound', () => {
  const sc = scenario('ork11e_grab_it');
  const step = sc.steps.find((s) => /ResourceLoader\.load\("res:\/\/scripts\/rules\/ReactiveMove11e\.gd"\)/.test(String(s.script ?? '')))!;
  assert.equal(classifyStep(step).cls, 'engine');
  // Any other ResourceLoader use still reaches the UI.
  assert.notEqual(classifyStep(script('return ResourceLoader.exists("res://x.gd")', true)).cls, 'engine');
  const r = fresh('ork11e_grab_it');
  const objs = (r.state.board as Dict).objectives as Dict[];
  assert.ok(objs.length > 0);
  const RM = 'ResourceLoader.load("res://scripts/rules/ReactiveMove11e.gd")';
  assert.equal(r.step(script(`return ${RM}.group_within_objective_range(GameState.state, "NO_SUCH_UNIT")`, false)).status, 'pass');
  // A model put on the first objective: in range.
  const o = objs[0].position as Dict;
  const mv = `for m in GameState.state.units["U_FLASH_GITZ_A"].models:\n\tm["position"] = {"x": ${Number(o.x)}, "y": ${Number(o.y)}}\n`;
  assert.equal(r.step(script(`${mv}return ${RM}.group_within_objective_range(GameState.state, "U_FLASH_GITZ_A")`, true)).status, 'pass');
});

test('RulesEngine.ork11e_glowin_dakka_ap_bonus: 0 without the flag, 1 with it within 9"', () => {
  const r = fresh('ork11e_glowin_dakka');
  const q = 'RulesEngine.ork11e_glowin_dakka_ap_bonus(GameState.state.units["U_GRETCHIN_D"], GameState.state.units["U_PROSECUTORS_A"], GameState.state)';
  const place = 'var g = GameState.state.units["U_GRETCHIN_D"].models\nfor i in range(g.size()):\n\tg[i]["position"] = {"x": 400.0 + i * 30.0, "y": 400.0}\nvar p = GameState.state.units["U_PROSECUTORS_A"].models\nfor i in range(p.size()):\n\tp[i]["position"] = {"x": 400.0 + i * 40.0, "y": 600.0}\n';
  assert.equal(r.step(script(`${place}GameState.state.units["U_GRETCHIN_D"].flags.erase("ork11e_glowin_dakka")\nreturn ${q}`, 0)).status, 'pass');
  assert.equal(r.step(script(`GameState.state.units["U_GRETCHIN_D"].flags["ork11e_glowin_dakka"] = true\nreturn ${q}`, 1)).status, 'pass');
  // 600 - 400 = 200 px = 5" centre to centre: within 9". Moved 20" away: none.
  const far = 'for m in GameState.state.units["U_PROSECUTORS_A"].models:\n\tm["position"] = {"x": float(m.position.x), "y": 1400.0}\n';
  assert.equal(r.step(script(`${far}return ${q}`, 0)).status, 'pass');
});

test('ChargeController._refresh_ui is a redraw: the detachment-switch setup is an engine script (ork11e_det_green_tide) and runs', () => {
  const sc = scenario('ork11e_det_green_tide');
  const i = sc.steps.findIndex((s) => /charge_controller\._refresh_ui\(\)/.test(String(s.script ?? '')));
  assert.ok(i >= 0);
  assert.equal(classifyStep(sc.steps[i]).cls, 'engine');
  const r = fresh('ork11e_det_green_tide');
  assert.equal(r.step(sc.steps[i]).status, 'pass');
  assert.equal(classifyStep(script('tree.root.get_node("Main").charge_controller._on_unit_selected(0)\nreturn true', true)).cls, 'cut');
});

test('MissionManager.objective_control_state after check_all_objectives (ork11e_dubious_restraint setup)', () => {
  const sc = scenario('ork11e_dubious_restraint');
  const i = sc.steps.findIndex((s) => /lerpf\(/.test(String(s.script ?? '')));
  assert.equal(classifyStep(sc.steps[i]).cls, 'engine');
  const r = fresh('ork11e_dubious_restraint');
  assert.equal(r.step(sc.steps[i]).status, 'pass', 'Godot: the Kommandos control obj_nml_1 and obj_center ("1|1")');
  // A write to it is not modelled: the run stops there instead of writing a copy.
  assert.equal(r.step(script('MissionManager.objective_control_state["obj_center"] = 2\nreturn true', true)).status, 'unsupported');
});

test('CommandPanel CALL DA WAAAGH!: CALL_WAAAGH for the active player, then the button is gone (ork11e_waaagh_riled_up_11e)', () => {
  const BTN = '/root/Main/HUD_Right/VBoxContainer/CommandScrollContainer/CommandPanel/FactionAbilitiesSection/CallWaaaghButton';
  const c = classifyStep({ act: 'click_node', node: BTN });
  assert.equal(c.cls, 'mapped');
  assert.equal(c.map, 'call_waaagh');
  const r = fresh('ork11e_waaagh_riled_up_11e');
  assert.equal(r.state.meta.phase, 6, 'Command phase');
  assert.equal(r.step({ act: 'execute_script', script: 'FactionAbilityManager.is_waaagh_active(1)', equals: false }).status, 'pass');
  assert.equal(r.step({ act: 'call_waaagh', node: BTN }).status, 'pass');
  assert.equal(r.step({ act: 'execute_script', script: 'FactionAbilityManager.is_waaagh_active(1)', equals: true }).status, 'pass');
  const again = r.step({ act: 'call_waaagh', node: BTN });
  assert.equal(again.status, 'fail', 'the active Waaagh! shows WAAAGH! IS ACTIVE instead of the button');
  assert.equal(r.step({ act: 'call_waaagh', node: BTN, optional: true }).status, 'pass');
});
