// The scenario harness's MovementController bindings (Z2, the Orks / Custodes scenario cuts): Ctrl+A select_all
// (_select_all_unit_models) and drag_board's group drag (_start_group_movement / _end_group_drag: the vector clamped by
// the injected groupDragClamp, STAGE_MODEL_MOVE front-most first, stragglers retried once, the unplaced kept selected),
// and _on_unit_move_confirmed clearing the controller's active unit / selection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFixtureInfo, ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep, ScenarioUiHooks } from './support/scenarios/harness.ts';
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';

type Dict = { [k: string]: any };
const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));
/** No clamp: the drags below stay within the move (the board's groupDragPreview is injected by run-all). */
const HOOKS: ScenarioUiHooks = { groupDragClamp: (_s, _u, _m, dx, dy) => ({ dx, dy }) };

/** The converted steps of `id`, played with the hooks up to (and including) the step whose source index is `upto`. */
function play(id: string, upto: number, hooks: ScenarioUiHooks = HOOKS): { run: ScenarioRun; outcomes: Array<{ i: number; act: string; status: string; error?: string }> } {
  const sc = scenario(id);
  const c = convertScenario(sc, `${id}.json`, readFixtureInfo(String(sc.fixture)));
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null, hooks);
  const outcomes: Array<{ i: number; act: string; status: string; error?: string }> = [];
  for (const s of c.steps) {
    if (Number(s._i) > upto) break;
    const o = run.step(s);
    outcomes.push({ i: Number(s._i), act: String(s.act), status: o.status, error: o.error });
  }
  return { run, outcomes };
}

test('classify: Ctrl+A is select_all_models, drag_board is drag_board_controller (no longer a cut); a plain A is not', () => {
  assert.equal(classifyStep({ act: 'simulate_key', keycode: 'A', ctrl: true }).cls, 'mapped');
  assert.equal(classifyStep({ act: 'simulate_key', keycode: 'A', ctrl: true }).map, 'select_all_models');
  assert.equal(classifyStep({ act: 'drag_board', from_x: 1, from_y: 2, to_x: 3, to_y: 4 }).map, 'drag_board_controller');
  assert.notEqual(classifyStep({ act: 'simulate_key', keycode: 'A' }).map, 'select_all_models');
  const sc = scenario('ork11e_ai_takeover_pending_followup');
  const c = convertScenario(sc, 'ork11e_ai_takeover_pending_followup.json', readFixtureInfo(String(sc.fixture)));
  assert.ok((c.cut?.index ?? Infinity) > 13, `the Ctrl+A / drag / End This Unit's Move steps are played (cut at ${JSON.stringify(c.cut)})`);
});

test("Ctrl+A + drag_board + End This Unit's Move: every model of Custodian Guard Gamma staged 3 inches south, then confirmed", () => {
  const sc = scenario('ork11e_ai_takeover_pending_followup');
  const c = convertScenario(sc, 'ork11e_ai_takeover_pending_followup.json', readFixtureInfo(String(sc.fixture)));
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null, HOOKS);
  let start: Array<{ x: number; y: number }> = [];
  for (const s of c.steps) {
    const i = Number(s._i);
    if (i > 15) break;
    if (i === 9) start = run.state.units.U_CUSTODIAN_GUARD_C.models.map((m: Dict) => ({ ...m.position }));
    const o = run.step(s);
    assert.equal(o.status, 'pass', `step ${i} ${String(s.act)}: ${o.error ?? ''}`);
  }
  const u = run.state.units.U_CUSTODIAN_GUARD_C as Dict;
  assert.equal(u.flags.moved, true);
  assert.ok(start.length > 0);
  u.models.forEach((m: Dict, i: number) => {
    assert.ok(Math.abs(m.position.x - start[i].x) < 1e-6 && Math.abs(m.position.y - (start[i].y + 120)) < 1e-6, `model ${i}: (${start[i].x}, ${start[i].y}) -> (${m.position.x}, ${m.position.y})`);
  });
});

test('drag_board without a selection (a single-model drag) / outside the Movement phase / without the clamp hook: unsupported, not guessed', () => {
  const sc = scenario('ork11e_ai_takeover_pending_followup');
  const r = new ScenarioRun({ ...sc, steps: [] }, null, HOOKS);
  const drag: ScenarioStep = { act: 'drag_board_controller', from_x: 1400, from_y: 1480, to_x: 1400, to_y: 1600 };
  // no unit active yet: no selection; the press lands on no model of an active unit (AI3's single-model drag
  // _start_model_drag needs one), so it stays unsupported
  const o1 = r.step(drag);
  assert.equal(o1.status, 'unsupported');
  assert.match(String(o1.error), /a press on no model/);
  // Ctrl+A done, but no clamp hook (the engine-side pin runs): unsupported, not an unclamped guess
  const noHook = play('ork11e_ai_takeover_pending_followup', 10, {});
  const o2 = noHook.run.step(drag);
  assert.equal(o2.status, 'unsupported');
  assert.match(String(o2.error), /no group-drag clamp injected/);
  // outside the Movement phase
  const sh = new ScenarioRun({ ...scenario('ork11e_ai_takeover_pending_followup'), transition_to_phase: 8, steps: [] } as never, null, HOOKS);
  if (Number(sh.state.meta.phase) !== 7) assert.match(String(sh.step(drag).error), /only MovementController/);
});

test('the scarper scenario plays through the reactive group drag and the confirm clears the controller (active_unit_id "")', () => {
  const { outcomes } = play('ork11e_scarper_drag_hint_cleared', 62);
  const bad = outcomes.filter((o) => o.status !== 'pass');
  assert.deepEqual(bad, [], JSON.stringify(bad));
  assert.ok(outcomes.some((o) => o.i === 54), 'step 54 (main.movement_controller.active_unit_id == "") was played');
});
