// The scenario harness's TokenLayer read of TokenVisual.katah_readied_marker (Z2) with the board's tokens injected as
// run-all does: cus11e_katah_readied_marker plays through — the 9 readied units badged on load (step 6), the Custodian
// Guard's badges gone after CONSERVAI while the Shield-Captain keeps its own (step 26).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { convertScenario, readFixtureInfo, ScenarioRun } from '@w40k/engine/testing/scenarios';
import type { Scenario } from '@w40k/engine/testing/scenarios';
import { boardView } from '@w40k/board/view';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));

test('cus11e_katah_readied_marker: every converted step passes, the badge reads included', () => {
  const sc = JSON.parse(readFileSync(SP + 'cus11e_katah_readied_marker.json', 'utf8')) as Scenario;
  const c = convertScenario(sc as never, 'cus11e_katah_readied_marker.json', readFixtureInfo(String(sc.fixture)));
  assert.equal(c.cut, undefined, `no cut: ${JSON.stringify(c.cut)}`);
  const reads = c.steps.filter((s) => s.act === 'token_badges');
  assert.equal(reads.length, 2, 'steps 6 and 26 are the badge reads');
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] } as Scenario, null, {
    boardTokens: (state) => boardView(state as never).units.flatMap((u) => u.models.filter((m) => m.alive).map((m) => ({ unitId: u.id, modelId: m.modelId, katahReadied: u.katahReadied }))),
  });
  for (const s of c.steps) {
    const o = run.step(s);
    assert.equal(o.status, 'pass', `step ${String(s._i)} ${String(s.act)}: ${o.error ?? ''}`);
  }
});

test('a badge read with the wrong expectation fails (the read is not a no-op)', () => {
  const sc = JSON.parse(readFileSync(SP + 'cus11e_katah_readied_marker.json', 'utf8')) as Scenario;
  const c = convertScenario(sc as never, 'cus11e_katah_readied_marker.json', readFixtureInfo(String(sc.fixture)));
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] } as Scenario, null, { boardTokens: () => [] });
  const at = c.steps.findIndex((s) => s.act === 'token_badges');
  for (const s of c.steps.slice(0, at)) assert.equal(run.step(s).status, 'pass');
  assert.equal(run.step(c.steps[at]).status, 'fail', 'no badged token: 0 units, not 9');
});
