// The scenario harness's ShootingController._handle_board_click (Z2): a click on the active shooter's own token (a
// loaded save's shooter, re-selected by set_phase's auto-select with the unit_selected_to_shoot window deferred) aims
// every usable weapon row at the nearest enemy (_on_quick_assign_all_to_target) — the player's first action with the
// unit, which opens the deferred window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFixtureInfo, ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { convertScenario } from './support/scenarios/classify.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
type Shooting = { active_shooter_id?: string; pending_assignments?: Array<{ weapon_id: string; target_unit_id: string }> };
const shooting = (run: ScenarioRun): Shooting => ((run.state.phase_state as { shooting?: Shooting }).shooting ?? {});

function upTo(id: string, last: (s: ScenarioStep) => boolean): { run: ScenarioRun; steps: ScenarioStep[] } {
  const sc = JSON.parse(readFileSync(SP + id + '.json', 'utf8')) as Scenario & { steps: ScenarioStep[] };
  const c = convertScenario(sc, `${id}.json`, readFixtureInfo(String(sc.fixture)));
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null);
  const at = c.steps.findIndex(last);
  assert.ok(at >= 0);
  for (const s of c.steps.slice(0, at)) assert.equal(run.step(s).status, 'pass', `step ${String(s._i)} ${String(s.act)}`);
  return { run, steps: c.steps.slice(at) };
}

test('Ammo Runts: the click on the (auto-selected) Boyz aims them at the nearest enemy and opens unit_selected_to_shoot', () => {
  const { run, steps } = upTo('ork11e_ab_ammo_runts', (s) => s.act === 'click_unit_board');
  assert.equal(shooting(run).active_shooter_id, 'U_BOYZ_C', 'the fixture\'s shooter');
  assert.deepEqual(shooting(run).pending_assignments ?? [], []);
  assert.ok(!JSON.stringify(run.state.phase_state).includes('"unit_selected_to_shoot"'), 'the window waits (deferred by the auto-select)');
  assert.equal(run.step(steps[0]).status, 'pass');
  // the assignment is the player's first action with the unit: the deferred window opens and holds it
  const json = JSON.stringify(run.state.phase_state);
  assert.ok(json.includes('"unit_selected_to_shoot"'), 'unit_selected_to_shoot is open');
  assert.ok(json.includes('"ASSIGN_TARGET"'), 'holding the click\'s ASSIGN_TARGET');
  // the rest of the scenario (the window's Ammo Runts card, its checks) plays through
  for (const s of steps.slice(1)) {
    const o = run.step(s);
    assert.equal(o.status, 'pass', `step ${String(s._i)} ${String(s.act)}: ${o.error ?? ''}`);
  }
});

for (const id of ['ork11e_ab_boss_ammo_runt', 'ork11e_enh_enhanced_runt_maw']) {
  test(`${id}: plays through the board click (every converted step passes)`, () => {
    const { run, steps } = upTo(id, () => true);
    for (const s of steps) {
      const o = run.step(s);
      assert.equal(o.status, 'pass', `step ${String(s._i)} ${String(s.act)}: ${o.error ?? ''}`);
    }
  });
}
