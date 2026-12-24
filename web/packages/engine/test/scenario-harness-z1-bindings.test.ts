// The scenario harness's Z1 bindings (slice 5 + the AIPlayer seats): GDScript `x is <Node class>` and Vector2
// arithmetic, the "close the popup Windows" loop and SceneRefs.main() as Main, the phase queries the engine ports
// (phase.get(name), CommandPhase._identify_units_needing_tests, ...), the classifier's `VAR = load(..).m(..)` result
// binding, and AIPlayer.configure with an AI seat (a needs_ai run; its Game Log wait is bound, see game-event-log.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';
import { Interpreter, parseScript } from './support/scenarios/gdscript.ts';
import type { HostObject } from './support/scenarios/gdscript.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));
const run = (src: string, globals: Record<string, unknown> = {}): unknown => new Interpreter(globals).run(parseScript(src, true));

test('GDScript: `x is <class>` is a host class check, builtin types unchanged', () => {
  const win: HostObject = { __host: 'Window', getMember: () => null };
  assert.equal(run('return w is Window', { w: win }), true);
  assert.equal(run('return w is Button', { w: win }), false);
  assert.equal(run('return {"a": 1} is Window'), false);
  assert.equal(run('return {"a": 1} is Dictionary'), true);
  assert.equal(run('return 3 is int'), true);
});

test('GDScript: Vector2.ZERO and Vector2 arithmetic (+, -, * / scalar)', () => {
  assert.deepEqual(run('var c = Vector2.ZERO\nc += Vector2(2, 4)\nc += Vector2(4, 2)\nc /= 2\nreturn c'), { x: 3, y: 3 });
  assert.deepEqual(run('return Vector2(41, 35) * 40.0 - Vector2(40, 0)'), { x: 1600, y: 1400 });
  assert.deepEqual(run('return 2 * Vector2(1, -1)'), { x: 2, y: -2 });
  assert.equal(run('return 7 - 2'), 5);
});

test('the close-popups loop + SceneRefs.main()._recreate_unit_visuals() leave an engine script (ork11e_breakin_heads, ork11e_ab_mobbed)', () => {
  const mobbed = scenario('ork11e_ab_mobbed');
  const close = mobbed.steps.find((s) => /c is Window/.test(String(s.script ?? '')))!;
  assert.equal(classifyStep(close).cls, 'engine');
  const breakin = scenario('ork11e_breakin_heads');
  const redraw = breakin.steps.find((s) => /SceneRefs\.main\(\)\._recreate_unit_visuals\(\)/.test(String(s.script ?? '')))!;
  assert.equal(classifyStep(redraw).cls, 'engine');
  // Any other tree use still reaches the UI.
  assert.equal(classifyStep({ act: 'execute_script', multiline: true, script: 'for c in tree.root.get_children():\n\tif c is Window and c.visible:\n\t\treturn true\nreturn false', equals: false }).cls, 'ui_read');
});

test('tree.root.get_children() is empty, SceneRefs.main() is Main, phase.get(name) reads the member', () => {
  const r = new ScenarioRun({ ...scenario('ork11e_ab_mobbed'), steps: [] }, null);
  const o = r.step({ act: 'execute_script', multiline: true, script: 'var n = 0\nfor c in tree.root.get_children():\n\tn += 1\nreturn n', equals: 0 });
  assert.equal(o.status, 'pass');
  assert.equal(r.step({ act: 'execute_script', script: 'SceneRefs.main()._recreate_unit_visuals()' }).status, 'pass');
  // ChargePhase.pending_charges through Object.get, and has_pending_charge / get_charge_distance over it.
  assert.equal(r.step({ act: 'execute_script', script: 'PhaseManager.get_current_phase_instance().get("pending_charges") is Dictionary', equals: true }).status, 'pass');
  assert.equal(r.step({ act: 'execute_script', script: 'PhaseManager.get_current_phase_instance().has_pending_charge("NO_SUCH_UNIT")', equals: false }).status, 'pass');
  assert.equal(r.step({ act: 'execute_script', script: 'PhaseManager.get_current_phase_instance().get_charge_distance("NO_SUCH_UNIT")', equals: 0 }).status, 'pass');
});

test('CommandPhase._identify_units_needing_tests: ork11e_breakin_heads (Boyz B below half strength must test)', () => {
  const sc = scenario('ork11e_breakin_heads');
  const i = sc.steps.findIndex((s) => /_identify_units_needing_tests\(\)/.test(String(s.script ?? '')));
  const r = new ScenarioRun({ ...sc, steps: [] }, null);
  const o = r.step(sc.steps[i]);
  assert.equal(o.status, 'pass', JSON.stringify(o));
});

test('classifier: `var m = load(codex).attack_mods(..)` binds the result, so m.get is a Dictionary read (ork11e_enh_temperamental_shokka)', () => {
  const sc = scenario('ork11e_enh_temperamental_shokka');
  const s = sc.steps.find((x) => /attack_mods/.test(String(x.script ?? '')))!;
  assert.equal(classifyStep(s).cls, 'engine');
});

test('AIPlayer.configure with an AI seat: a needs_ai conversion; its wait on the Game Log is bound, not a cut', () => {
  const sc = scenario('ork11e_ai_selected_to_shoot');
  const c = convertScenario(sc, 'ork11e_ai_selected_to_shoot.json', { phase: 8, aiSeats: [] });
  assert.equal(c.status, 'needs_ai');
  // The wait used to cut the scenario (a UI-only wait for the AI); the harness's Game Log (game-event-log.ts) now
  // answers its "at least 1" checks, polling while the AI seats act.
  assert.ok(!c.cut, JSON.stringify(c.cut));
  assert.ok(c.steps.some((s) => s.act === 'event_log_count' && s.wait === true));
  // Without the AI driver the configure step is unsupported (not silently a human seat).
  const r = new ScenarioRun({ ...sc, steps: [] }, null);
  const conf = sc.steps.find((s) => /AIPlayer\.configure\(\{1: "AI"/.test(String(s.script ?? '')))!;
  assert.equal(r.step(conf).status, 'unsupported');
  // With a driver: is_ai_player / enabled follow the configured seats.
  let made = 0;
  const r2 = new ScenarioRun({ ...sc, steps: [] }, () => { made++; return { tick: () => undefined }; });
  const before = made;
  assert.equal(r2.step(conf).status, 'pass');
  assert.equal(made, before, 'the factory\u2019s driver already plays (run-all passes it for a needs_ai run)');
  assert.equal(r2.step({ act: 'execute_script', script: 'AIPlayer.is_ai_player(1) and AIPlayer.is_ai_player(2)', equals: true }).status, 'pass');
});
