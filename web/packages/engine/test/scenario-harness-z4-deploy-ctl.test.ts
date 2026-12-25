// The scenario harness's Deployment-phase DeploymentController bindings (Z4, R1 coverage: the Custodes scenario
// blade_champion_in_zone_deploy stopped at its first UI step): begin_deploy(unit), unit_id, try_place_at(Vector2) with
// try_place_at's own checks in Godot's order (DeploymentController.gd:602: off the board, wholly within the active
// player's zone, overlap, walls; a failure is a toast and the ghost stays unplaced) and str(temp_positions[i]).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFixtureInfo, ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { classifyStep, convertScenario } from './support/scenarios/classify.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));

test('classify: begin_deploy / unit_id / try_place_at / temp_positions[i] are deploy_ctl bindings, not cuts', () => {
  const m = (script: string, equals?: unknown): { map?: string; args?: unknown } => classifyStep({ act: 'execute_script', script, ...(equals !== undefined ? { equals } : {}) });
  assert.deepEqual(m("Main.deployment_controller.begin_deploy('U_BLADE_CHAMPION_A')").args, { op: 'begin_deploy', unit_id: 'U_BLADE_CHAMPION_A' });
  assert.deepEqual(m('Main.deployment_controller.unit_id', 'U_X').args, { op: 'unit_id' });
  assert.deepEqual(m('Main.deployment_controller.try_place_at(Vector2(880, 240))').args, { op: 'try_place_at', x: 880, y: 240 });
  assert.deepEqual(m('str(Main.deployment_controller.temp_positions[0])', '(880.0, 240.0)').args, { op: 'temp_position', index: 0 });
  // anything else on the controller is still a UI cut
  assert.notEqual(m('Main.deployment_controller.rotate_ghost(0.5)').map, 'deploy_ctl');
});

test('blade_champion_in_zone_deploy: every step plays — the in-zone ghost at (880, 240), DEPLOY_UNIT, the off-board unit refused', () => {
  const sc = scenario('blade_champion_in_zone_deploy');
  const c = convertScenario(sc, 'blade_champion_in_zone_deploy.json', readFixtureInfo(String(sc.fixture)));
  assert.equal(c.cut, undefined, `no cut left: ${JSON.stringify(c.cut)}`);
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null);
  for (const s of c.steps) {
    const o = run.step(s);
    assert.equal(o.status, 'pass', `step ${String(s._i)} ${String(s.act)}: ${o.error ?? ''}`);
  }
  assert.equal(Number(((run.state.units ?? {}) as { [k: string]: { status?: number } }).U_BLADE_CHAMPION_A.status), 2, 'deployed');
});

test('try_place_at outside the zone: a toast, no ghost (temp_positions[0] stays (0.0, 0.0))', () => {
  const sc = scenario('blade_champion_in_zone_deploy');
  const c = convertScenario(sc, 'blade_champion_in_zone_deploy.json', readFixtureInfo(String(sc.fixture)));
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, null);
  for (const s of c.steps) {
    const op = (s as { op?: string }).op;
    if (op === 'temp_position') {
      const o = run.step({ ...s, equals: '(0.0, 0.0)' } as ScenarioStep);
      assert.equal(o.status, 'pass', `the ghost was not placed: ${o.error ?? ''}`);
      return;
    }
    // the click aimed in No Man's Land (y 1200 px = 30"), outside Player 1's zone
    assert.equal(run.step((op === 'try_place_at' ? { ...s, x: 880, y: 1200 } : s) as ScenarioStep).status, 'pass');
  }
  assert.fail('the scenario reads temp_positions[0]');
});
