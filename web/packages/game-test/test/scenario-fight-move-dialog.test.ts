// The scenario harness's PileInDialog / ConsolidateDialog (AI3, core-rules batch 6) with the AI's fight-move solvers
// injected as run-all does: a 12.02 step unit row with no step window opens the dialog (_on_pile_in_step_unit_chosen ->
// _on_pile_in_required); Auto Pile In / Auto Consolidate load AIDecisionMaker._compute_pile_in_movements /
// _compute_consolidate_action into the preview (_load_ai_fight_movements_into_preview: the seeded group only, never a
// model locked in base contact, only the models that moved); Confirm validates (FightPhase._validate_pile_in /
// _validate_consolidate) and sends PILE_IN / CONSOLIDATE with those movements; FightController's pile_in_active /
// consolidate_active / pile_in_unit_id / get_pile_in_movements reads follow the open dialog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { convertScenario, readFixtureInfo, ScenarioRun } from '@w40k/engine/testing/scenarios';
import type { Scenario } from '@w40k/engine/testing/scenarios';
import { aiAutoConsolidate, aiAutoPileIn } from '../scripts/ai-seats.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));

function play(id: string): ScenarioRun {
  const sc = JSON.parse(readFileSync(SP + id + '.json', 'utf8')) as Scenario & { rng_seed?: number };
  const c = convertScenario(sc as never, `${id}.json`, readFixtureInfo(String(sc.fixture)));
  assert.equal(c.cut, undefined, `${id}: no conversion cut`);
  const seed = typeof sc.rng_seed === 'number' && sc.rng_seed >= 0 ? sc.rng_seed : 0;
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] } as Scenario, null, { autoPileIn: aiAutoPileIn(seed), autoConsolidate: aiAutoConsolidate(seed) });
  for (const s of c.steps) {
    const o = run.step(s);
    assert.equal(o.status, 'pass', `${id} step ${String(s._i)} ${String(s.act)}: ${o.error ?? ''}`);
  }
  return run;
}

for (const id of ['fight_step_snapshot_after_pile_in_11e', 'auto_pile_in_closest_opponents', 'pile_in_step_back_to_back_units']) {
  test(`${id}: the step row opens the PileInDialog, Auto Pile In + Confirm pile the unit in (every step passes)`, () => {
    play(id);
  });
}

test('auto_consolidate_closest_opponents: Auto Consolidate + Confirm (every step passes)', () => {
  play('auto_consolidate_closest_opponents');
});
