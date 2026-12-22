// Phase 7 scenario migration (Y3b): the Godot windowed scenarios
// (40k/tests/scenarios/sp/*.json) run against the engine.
//
// scripts/scenarios-convert.ts classifies every step (test/support/scenarios/
// classify.ts) and writes test/fixtures/scenarios/converted.json: a
// scenario's engine-portable steps up to its first state-changing UI step.
// The harness (harness.ts) loads the fixture and replays those steps.
//
// Every non-pass outcome is pinned in test/fixtures/scenarios/expected.json
// with its step and root cause (strict expected-failure: a scenario that
// starts passing, or fails at another step, fails this test, so the entry is
// updated or removed — nothing is skipped).
//
// Regenerate after editing scenarios / the converter:
//   node scripts/scenarios-convert.ts --run --phases=0,1,2,3,6,7,9,10,11,13 --write-expected
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { convertScenario } from './support/scenarios/classify.ts';
import type { ConvertedScenario, FixtureInfo } from './support/scenarios/classify.ts';
import { readFixtureInfo } from './support/scenarios/harness.ts';
import type { Scenario } from './support/scenarios/harness.ts';
import { runConverted } from './support/scenarios/run.ts';
import type { RunResult } from './support/scenarios/run.ts';
import { Phase } from '../src/state/schema.ts';

type Entry = { outcome: string; at: number | null; cause: string };
const DIR = fileURLToPath(new URL('./fixtures/scenarios/', import.meta.url));
const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const converted = JSON.parse(readFileSync(DIR + 'converted.json', 'utf8')) as ConvertedScenario[];
const expected = JSON.parse(readFileSync(DIR + 'expected.json', 'utf8')) as { strict: Record<string, Entry> };

/**
 * The phases this suite runs: Command, Movement, Charge (Y3b); Formations, Deployment,
 * Redeployment, Roll-off, First-turn roll-off, Fight, Scoring (Y6). Shooting (8) joins
 * when its handler (Y4) is in the tree.
 */
const PHASES = [Phase.FORMATIONS, Phase.DEPLOYMENT, Phase.REDEPLOYMENT, Phase.ROLL_OFF, Phase.COMMAND, Phase.MOVEMENT, Phase.CHARGE, Phase.FIGHT, Phase.SCORING, Phase.FIRST_TURN_ROLLOFF];
const inScope = converted.filter((c) => (c.status === 'converted' || c.status === 'prefix') && c.phase !== null && PHASES.includes(c.phase));

test('converted.json is up to date with the scenarios on disk', () => {
  const info = new Map<string, FixtureInfo | null>();
  const fresh = readdirSync(SP).filter((f) => f.endsWith('.json')).sort().map((file) => {
    const sc = JSON.parse(readFileSync(SP + file, 'utf8')) as Scenario;
    if (sc.fixture && !info.has(sc.fixture)) info.set(sc.fixture, readFixtureInfo(sc.fixture));
    return convertScenario(sc, file, sc.fixture ? info.get(sc.fixture)! : null);
  });
  assert.deepEqual(JSON.parse(JSON.stringify(fresh)), converted, 'run: node scripts/scenarios-convert.ts --run --phases=0,1,2,3,6,7,9,10,11,13 --write-expected');
});

// The scenarios with a live AI seat (status needs_ai) are played with @w40k/ai's driver in
// packages/sim (test/scenarios-ai.test.ts): engine tests do not depend on @w40k/ai.

test('every expectation entry names a scenario in scope and a hand-triaged cause', () => {
  const ids = new Set(inScope.map((c) => c.id));
  for (const [sect, entries] of Object.entries({ strict: expected.strict })) {
    for (const [id, e] of Object.entries(entries)) {
      assert.ok(ids.has(id), `${sect}.${id}: not a converted scenario of phases ${PHASES.join(', ')}`);
      assert.ok(!e.cause.startsWith('UNTRIAGED'), `${sect}.${id}: untriaged (${e.cause})`);
    }
  }
});

function check(r: RunResult, e: Entry | undefined): void {
  const detail = `${r.id}: ${r.outcome}${r.failedAt !== undefined ? ` at step ${r.failedAt} (${r.failedAct})` : ''}${r.error ? ` — ${r.error}` : ''}`;
  if (e === undefined) {
    assert.equal(r.outcome, 'pass', detail);
    return;
  }
  assert.equal(r.outcome, e.outcome, `${detail}\n  expected ${e.outcome} at ${e.at}: ${e.cause}`);
  assert.equal(r.failedAt ?? null, e.at, `${detail}\n  expected ${e.outcome} at ${e.at}: ${e.cause}`);
}

test(`the converted Command / Movement / Charge scenarios (${inScope.length})`, async (t) => {
  let pass = 0;
  for (const c of inScope) {
    await t.test(c.id, () => {
      const r = runConverted(c);
      check(r, expected.strict[c.id]);
      if (r.outcome === 'pass') pass++;
    });
  }
  assert.ok(pass >= 100, `${pass} scenarios pass`);
});


