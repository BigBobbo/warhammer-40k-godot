// ShootingController "Shoot All Remaining" in the scenario harness (Z5) with the board's plan injected as run-all does
// (Y4's @w40k/board/flows autoShootPlan): ork11e_auto_shoot_grab_it plays every converted step — the queue holds the
// second unit's SHOOT while the GRAB IT move is in progress, then resumes (framework F8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { convertScenario, readFixtureInfo, ScenarioRun } from '@w40k/engine/testing/scenarios';
import type { Scenario, ScenarioUiHooks } from '@w40k/engine/testing/scenarios';
import { autoShootPlan } from '@w40k/board/flows';
import { availableActionsFor } from '@w40k/board/actions';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const ID = 'ork11e_auto_shoot_grab_it';
const hooks: ScenarioUiHooks = { autoShootPlan: (ctx, state) => autoShootPlan(ctx, state as never, availableActionsFor(ctx, state as never).actions as never) };

function converted(drop: number[] = []) {
  const sc = JSON.parse(readFileSync(SP + ID + '.json', 'utf8')) as Scenario & { steps: unknown[] };
  return convertScenario({ ...sc, steps: sc.steps.filter((_, i) => !drop.includes(i)) } as never, `${ID}.json`, readFixtureInfo(String(sc.fixture)));
}

test(`${ID}: every converted step passes with the board's plan`, () => {
  const c = converted();
  assert.equal(c.cut, undefined, `no cut: ${JSON.stringify(c.cut)}`);
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] } as Scenario, null, hooks);
  for (const s of c.steps) assert.equal(run.step(s).status, 'pass', `step ${String(s._i)} ${String(s.act)}`);
});

test(`${ID}: the OK button is not found until a script names the shown confirmation`, () => {
  const c = converted([9]);
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] } as Scenario, null, hooks);
  const at = c.steps.findIndex((s) => s.act === 'shoot_all_ok');
  for (const s of c.steps.slice(0, at)) assert.equal(run.step(s).status, 'pass');
  assert.equal(run.step(c.steps[at]).status, 'fail');
});

test(`${ID}: with no plan model the Shoot All press is unsupported, not a silent pass`, () => {
  const c = converted();
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] } as Scenario, null);
  const at = c.steps.findIndex((s) => s.act === 'auto_shoot_read');
  for (const s of c.steps.slice(0, at)) run.step(s);
  assert.equal(run.step(c.steps[at]).status, 'unsupported');
});
