// Godot scenario fight_no_targets_autoend_11e (40k/tests/scenarios/sp) on the engine: its
// engine-portable steps, with Part 1's UI escape hatch (AttackAssignmentDialog's SkipFightButton
// -> FightController._on_attack_dialog_skip_requested) replaced by the action it dispatches:
// SKIP_UNIT {unit_id, player: the fighter's owner}. The dialog / node / screenshot steps are
// Godot UI (the scenario's converted pin stays 'unsupported' at its signal emit, step 16).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario } from './support/scenarios/harness.ts';

type Dict = { [k: string]: unknown };
const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));

test('fight_no_targets_autoend_11e: SKIP_UNIT ends a no-target overrun activation; a charged-but-out-of-reach unit is auto-ended after its overrun pile-in', () => {
  const sc = JSON.parse(readFileSync(SP + 'fight_no_targets_autoend_11e.json', 'utf8')) as Scenario & { steps: Dict[] };
  const run = new ScenarioRun({ ...sc, steps: [] }, null);
  const step = (i: number): void => {
    const o = run.step(sc.steps[i] as never);
    assert.equal(o.status, 'pass', `step ${i} ${JSON.stringify(sc.steps[i]).slice(0, 160)}: ${JSON.stringify(o)}`);
  };
  // Part 1: steps 0-15 (pile-in step, the Blade Champion's overrun pile-in pending).
  for (let i = 0; i <= 15; i++) if (!['wait_seconds', 'screenshot'].includes(String(sc.steps[i].act))) step(i);
  // Steps 16-22 (the legacy dialog, its SkipFightButton): the action FightController sends.
  const skip = run.execute({ type: 'SKIP_UNIT', unit_id: 'U_BLADE_CHAMPION_A', player: 1 });
  assert.equal(skip.success, true, JSON.stringify(skip));
  const fight = (): Dict => (run.state.phase_state as Dict).fight as Dict;
  assert.ok((fight().units_that_fought as string[]).includes('U_BLADE_CHAMPION_A'), 'step 24');
  assert.equal(fight().active_fighter_id, '', 'step 25');
  // Part 2: steps 28-45 (engine steps; 34 / 42-44 / 46 are waits, UI and screenshots).
  for (let i = 28; i <= 45; i++) if (!['wait_seconds', 'screenshot'].includes(String(sc.steps[i].act)) && i !== 43) step(i);
});
