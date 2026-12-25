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
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';
import { readFixtureInfo } from './support/scenarios/harness.ts';
import { runConverted } from './support/scenarios/run.ts';
import { getActiveMissions } from '../src/missions/secondary/index.ts';
import { applyChanges } from '../src/core/diff.ts';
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

test('Engine.set_meta / get_meta / has_meta: scratch storage across steps; INF', () => {
  const r = fresh('ork11e_grab_it');
  assert.equal(classifyStep(script('Engine.set_meta("k", 3)\nreturn true', true)).cls, 'engine');
  assert.equal(r.step(script('Engine.set_meta("ork11e_x", [1, 2])\nreturn Engine.has_meta("ork11e_x")', true)).status, 'pass');
  assert.equal(r.step(script('return Engine.get_meta("ork11e_x", []).size()', 2)).status, 'pass');
  assert.equal(r.step(script('return Engine.get_meta("absent", 7)', 7)).status, 'pass');
  assert.equal(r.step(script('var d := INF\nd = minf(d, 4.5)\nreturn d', 4.5)).status, 'pass');
  assert.notEqual(classifyStep(script('Engine.time_scale = 2.0\nreturn true', true)).cls, 'engine');
});

test('TransportManager.embark_unit: the READIED BRAWLERS setup embarks both units (ork11e_readied_brawlers)', () => {
  const sc = scenario('ork11e_readied_brawlers');
  const i = sc.steps.findIndex((s) => /TransportManager\.embark_unit/.test(String(s.script ?? '')));
  assert.equal(classifyStep(sc.steps[i]).cls, 'engine');
  const r = fresh('ork11e_readied_brawlers');
  assert.equal(r.step(sc.steps[i]).status, 'pass', 'Godot: "U_BATTLEWAGON_A|U_BATTLEWAGON_A"');
  const bw = (r.state.units as Dict).U_BATTLEWAGON_A as Dict;
  assert.deepEqual([...(bw.transport_data.embarked_units as string[])].sort(), ['U_FLASH_GITZ_A', 'U_TANKBUSTAS_A']);
  assert.ok(((r.state.units as Dict).U_FLASH_GITZ_A.models as Dict[]).every((m) => m.position === null), 'embarked models leave the board');
});

test('ReactiveMove11e.model_to_unit_inches: edge to edge to the closest model, INF for none', () => {
  const r = fresh('ork11e_grab_it');
  const RM = 'load("res://scripts/rules/ReactiveMove11e.gd")';
  assert.equal(r.step(script(`return ${RM}.model_to_unit_inches(GameState.state.units["U_FLASH_GITZ_A"].models[0], "NO_SUCH_UNIT", GameState.state) == INF`, true)).status, 'pass');
  assert.equal(r.step(script(`var d = ${RM}.model_to_unit_inches(GameState.state.units["U_FLASH_GITZ_A"].models[0], "U_PROSECUTORS_A", GameState.state)\nreturn d > 0.0 and d < 200.0`, true)).status, 'pass');
});

// ── patch 3: TankShockDialog Decline, DontOfferAgain, DisembarkDialog Cancel, ensure_control_visible, and the reads
// the scenarios reach next (ShootingPhase._check_reactive_stratagems, String.is_valid_int, RulesEngine.get_cleave_value /
// resolve_melee_attacks).

const converted = (id: string) => convertScenario(scenario(id), `sp/${id}.json`, readFixtureInfo(String(scenario(id).fixture)));

test('dialog clicks: Tank Shock Decline / Don\'t offer again / Disembark Cancel are mapped; ensure_control_visible without an expectation is a scroll', () => {
  assert.equal(classifyStep({ act: 'click_if_visible', node: '/root/TankShockDialog/Content/Buttons/DeclineButton' }).map, 'decline_tank_shock');
  assert.equal(classifyStep({ act: 'click_node', node: '/root/StratagemDialog/Content/DontOfferAgainButton' }).map, 'decline_dont_offer_again');
  assert.equal(classifyStep({ act: 'click_if_visible', node: '/root/DisembarkDialog/VBox/Buttons/CancelButton' }).map, 'disembark_dialog_cancel');
  const scroll = 'main.get_node("StratagemPanel/Scroll").ensure_control_visible(main.get_node("StratagemPanel/Scroll/List/Strat_x"))';
  assert.deepEqual([classifyStep({ act: 'execute_script', script: scroll }).cls, classifyStep({ act: 'execute_script', script: scroll }).map], ['mapped', 'noop']);
  // With an expectation, or another container than the child's parent path: not the scroll mapping.
  assert.notEqual(classifyStep({ act: 'execute_script', script: scroll, equals: null }).map, 'noop');
  assert.notEqual(classifyStep({ act: 'execute_script', script: 'main.get_node("A").ensure_control_visible(main.get_node("B/c"))' }).map, 'noop');
  // Nothing waits: the optional clicks pass, a required one fails.
  const r = fresh('ork11e_grab_it');
  assert.equal(r.step({ act: 'decline_tank_shock', node: 'x', optional: true }).status, 'pass');
  assert.equal(r.step({ act: 'decline_tank_shock', node: 'x' }).status, 'fail');
  assert.equal(r.step({ act: 'disembark_dialog_cancel', node: 'x', optional: true }).status, 'pass');
  assert.equal(r.step({ act: 'disembark_dialog_cancel', node: 'x' }).status, 'fail');
});

test('GDScript String.is_valid_int', () => {
  assert.deepEqual(run('return ["12".is_valid_int(), "-3".is_valid_int(), "D6".is_valid_int(), "1.5".is_valid_int(), "".is_valid_int()]'), [true, true, false, false, false]);
});

// ork11e_impending_krunch and ork11e_mow_em_down also complete, under run-all only: they need its injected AI charge-move
// solver / AttackAssignmentDialog model (@w40k/ai, @w40k/board), which the engine package does not depend on.
for (const id of ['ork11e_ab_gut_hatch', 'ork11e_reactive_dont_offer_again', 'ork11e_waaagh_riled_up_11e', 'ork11e_dubious_restraint']) {
  test(`${id}: converted whole (no cut) and passes`, () => {
    const c = converted(id);
    assert.equal(c.status, 'converted', JSON.stringify(c.cut ?? null));
    const res = runConverted(c);
    assert.equal(res.outcome, 'pass', `${res.failedAt} ${res.failedAct}: ${res.error}`);
    assert.equal(res.runtimeCut, undefined);
  });
}

// ── patch 4: Ork11eReactiveMovePanel buttons.

test('Ork11eReactiveMovePanel: no move waiting -> not shown; a waiting move: Confirm needs a legal move, Don\'t move sends SKIP', () => {
  const P = '/root/Ork11eReactiveMovePanel/Content/Buttons/';
  for (const b of ['Auto', 'Reroll', 'Reset', 'Skip', 'Confirm']) assert.equal(classifyStep({ act: 'click_node', node: `${P}${b}Button` }).map, 'reactive_move_panel');
  const r = fresh('ork11e_grab_it');
  assert.equal(r.state.meta.phase, 8);
  assert.equal(r.step({ act: 'reactive_move_panel', node: `${P}SkipButton`, optional: true }).status, 'pass');
  assert.equal(r.step({ act: 'reactive_move_panel', node: `${P}SkipButton` }).status, 'fail');
  // Set-up (not a played flow): GRAB IT!'s follow-up as ShootingPhase._ork11e_begin_reactive_move leaves it for a human P1.
  const fg = (r.state.units as Dict).U_FLASH_GITZ_A.models as Dict[];
  const origin = Object.fromEntries(fg.map((m, i) => [`U_FLASH_GITZ_A:${i}`, { x: Number(m.position.x), y: Number(m.position.y) }]));
  // Written through the state applier (not a direct write on the stored state: under W40K_OWNED_FREEZE=1
  // the stored phase_state.shooting dict is deep-frozen and a direct assignment throws).
  const setUp = applyChanges(r.state as Dict, [{ op: 'set', path: 'phase_state.shooting._ork11e_followup', value: { player: 1, unit_id: 'U_FLASH_GITZ_A', kind: 'normal', source: "GRAB IT!", origin, max_inches: 6, end_condition: 'within_objective_range' } }]);
  assert.deepEqual(setUp.issues, [], 'set-up applied');
  const before = JSON.stringify(fg.map((m) => m.position));
  // Not moved, so not legal (it must end within range of an objective): Confirm is disabled, the click does nothing.
  assert.equal(r.step({ act: 'reactive_move_panel', node: `${P}ConfirmButton` }).status, 'pass');
  assert.ok(Object.keys(((r.state.phase_state as Dict).shooting as Dict)._ork11e_followup).length > 0, 'still waiting');
  assert.equal(r.step({ act: 'reactive_move_panel', node: `${P}SkipButton` }).status, 'pass');
  assert.deepEqual(((r.state.phase_state as Dict).shooting as Dict)._ork11e_followup, {}, "Don't move ends the move");
  assert.equal(JSON.stringify(fg.map((m) => m.position)), before, 'the unit stays where it was');
});

// ── patch 5: TemptingTargetDialog.

test('TemptingTargetDialog Pick_<obj>: RESOLVE_TEMPTING_TARGET for the drawer while A Tempting Target waits (ork11e_mob_mentality)', () => {
  const node = (id: string) => `/root/TemptingTargetDialog/MainContainer/ObjectiveScroll/ObjectiveListContainer/Pick_${id}`;
  assert.equal(classifyStep({ act: 'click_node', node: node('obj_center') }).map, 'tempting_target_pick');
  const fresh0 = fresh('ork11e_mob_mentality');
  assert.equal(fresh0.step({ act: 'tempting_target_pick', node: node('obj_center') }).status, 'fail', 'nothing waits yet: no dialog');
  // The scenario's own steps up to the pick (step 12): the Command phase draws A Tempting Target for P1.
  const c = converted('ork11e_mob_mentality');
  const r = new ScenarioRun({ id: c.id, ...c.options, steps: [] } as never, null);
  let pick: ScenarioStep | undefined;
  for (const st of c.steps) {
    if (Number(st._i) >= 12) { pick = st; break; }
    assert.equal(r.step(st).status, 'pass', `step ${String(st._i)} ${String(st.act)}`);
  }
  assert.equal(pick?.act, 'tempting_target_pick');
  const tt = () => (getActiveMissions(r.state as Dict, 1) as Dict[]).find((m) => m.id === 'a_tempting_target');
  assert.equal(tt()?.pending_interaction, true, 'A Tempting Target waits on the pick');
  const home = ((r.state.board as Dict).objectives as Dict[]).find((o) => String(o.zone) !== 'no_mans_land');
  if (home) assert.equal(r.step({ act: 'tempting_target_pick', node: node(String(home.id)) }).status, 'fail', 'no row for a home objective');
  assert.equal(r.step(pick!).status, 'pass');
  assert.equal(tt()?.mission_data?.tempting_target_id, 'obj_center');
  assert.notEqual(tt()?.pending_interaction, true);
});
