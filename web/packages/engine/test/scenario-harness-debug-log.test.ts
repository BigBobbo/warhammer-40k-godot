// The scenario harness's debug-log bindings (Z1): DebugLogger._flush_buffer / get_real_log_file_path and
// FileAccess.open(..., READ) read the run's own engine logger lines, written as DebugLogger._format_log_entry
// writes them ("[YYYY-MM-DD HH:MM:SS] [LEVEL] message"). The sm11e / sw11e ability-card scenarios end with
// "count the [ERROR lines" (expected 0): an error the engine logs during the run is counted, the rest are not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ScenarioRun } from './support/scenarios/harness.ts';
import type { Scenario } from './support/scenarios/harness.ts';
import { classifyStep } from './support/scenarios/classify.ts';

type Dict = { [k: string]: unknown };
const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));

test('DebugLogger + FileAccess: the last step of sm11e_ab_a_command_cards counts the engine logger’s [ERROR lines', () => {
  const sc = JSON.parse(readFileSync(SP + 'sm11e_ab_a_command_cards.json', 'utf8')) as Scenario & { steps: Dict[] };
  const last = sc.steps[sc.steps.length - 1];
  assert.match(String(last.script), /DebugLogger\.get_real_log_file_path/);
  assert.equal(classifyStep(last as never).cls, 'engine', 'the debug-log read is an engine script now');
  const run = new ScenarioRun({ ...sc, steps: [] }, null);
  run.ctx.logger.info('an info line');
  run.ctx.logger.warn(() => 'a warning, formatted on read');
  assert.equal(run.step(last as never).status, 'pass', 'no error logged: the count equals 0');
  run.ctx.logger.error(() => 'ShootingPhase: something went wrong');
  const o = run.step(last as never) as Dict;
  assert.equal(o.status, 'fail', 'one error logged: the count is 1, not the expected 0');
  const all = run.debugLogLines();
  assert.ok(all.length > 3, 'the run logs while it loads the fixture and enters the phase');
  assert.equal(all.filter((l) => l.includes('[ERROR')).length, 1);
  const lines = all.slice(-3);
  assert.match(lines[0], /^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\] \[INFO\] an info line$/);
  assert.match(lines[1], /^\[[^\]]+\] \[WARNING\] a warning, formatted on read$/);
  assert.match(lines[2], /^\[[^\]]+\] \[ERROR\] ShootingPhase: something went wrong$/);
});
