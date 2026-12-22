// The Godot scenarios with a live AI seat (engine converter status needs_ai:
// the fixture's game_config makes a seat AI and the scenario does not disable
// it), played with AI4's driver through the engine's scenario harness.
// Every non-pass is pinned in test/fixtures/scenarios-ai-expected.json with its
// step and owner (strict: a scenario that starts passing, or stops elsewhere,
// fails here). Regenerate: node scripts/scenarios-ai.ts --write-expected
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SCENARIO_FIXTURES_DIR, runConverted } from '@w40k/engine/testing/scenarios';
import type { ConvertedScenario, RunResult } from '@w40k/engine/testing/scenarios';
import { aiSeats } from './support/scenarios-ai.ts';

type Entry = { outcome: string; at: number | null; cause: string };
const converted = JSON.parse(readFileSync(SCENARIO_FIXTURES_DIR + 'converted.json', 'utf8')) as ConvertedScenario[];
const expected = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/scenarios-ai-expected.json', import.meta.url)), 'utf8')) as Record<string, Entry>;
const withAi = converted.filter((c) => c.status === 'needs_ai');

function check(r: RunResult, e: Entry | undefined): void {
  const detail = `${r.id}: ${r.outcome}${r.failedAt !== undefined ? ` at step ${r.failedAt} (${r.failedAct})` : ''}${r.error ? ` — ${r.error}` : ''}`;
  if (e === undefined) {
    assert.equal(r.outcome, 'pass', detail);
    return;
  }
  assert.equal(r.outcome, e.outcome, `${detail}\n  expected ${e.outcome} at ${e.at}: ${e.cause}`);
  assert.equal(r.failedAt ?? null, e.at, `${detail}\n  expected ${e.outcome} at ${e.at}: ${e.cause}`);
}

test('every expectation names a needs_ai scenario and a triaged cause', () => {
  for (const [id, e] of Object.entries(expected)) {
    assert.ok(withAi.some((c) => c.id === id), `${id}: not a needs_ai scenario`);
    assert.ok(!e.cause.startsWith('UNTRIAGED'), `${id}: untriaged`);
  }
});

let pass = 0;
test(`the scenarios with a live AI seat exist (${withAi.length})`, () => assert.ok(withAi.length > 0));
for (const c of withAi) {
  test(`live AI seat, played by AI4's driver: ${c.id}`, () => {
    const r = runConverted(c, 'unported', aiSeats(Number(c.options.rng_seed ?? 0)));
    check(r, expected[c.id]);
    if (r.outcome === 'pass') pass++;
  });
}
test('at least 10 of them pass', () => assert.ok(pass >= 10, `${pass} pass`));
