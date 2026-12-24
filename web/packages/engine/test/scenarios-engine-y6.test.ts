// Phase 7 scenario migration, Y6's phase group: the Godot windowed scenarios
// (40k/tests/scenarios/sp/*.json) of the setup phases (Formations, Deployment,
// Redeployment, Roll-off, First-turn roll-off), SHOOTING, FIGHT and SCORING, run against
// the engine with Y3's harness (test/support/scenarios; converted.json is
// shared with test/scenarios-engine.test.ts, which runs Command / Movement /
// Charge).
//
// Every non-pass outcome is pinned in test/fixtures/scenarios/expected-y6.json
// with its step and root cause + owner (strict expected-failure: a scenario
// that starts passing, or fails at another step, fails this test).
//
// Regenerate after editing scenarios / the converter / the harness:
//   node scripts/scenarios-convert.ts --run --phases=0,1,2,3,8,10,11,13 --suffix=y6 --write-expected
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ConvertedScenario } from './support/scenarios/classify.ts';
import { runConverted } from './support/scenarios/run.ts';
import type { RunResult } from './support/scenarios/run.ts';
import { Phase } from '../src/state/schema.ts';

type Entry = { outcome: string; at: number | null; cause: string };
const DIR = fileURLToPath(new URL('./fixtures/scenarios/', import.meta.url));
const converted = JSON.parse(readFileSync(DIR + 'converted.json', 'utf8')) as ConvertedScenario[];
const expected = JSON.parse(readFileSync(DIR + 'expected-y6.json', 'utf8')) as { strict: Record<string, Entry> };

/** Y6's phases (Y3: Command, Movement, Charge in scenarios-engine.test.ts). */
const PHASES = [Phase.FORMATIONS, Phase.DEPLOYMENT, Phase.REDEPLOYMENT, Phase.ROLL_OFF, Phase.SHOOTING, Phase.FIGHT, Phase.SCORING, Phase.FIRST_TURN_ROLLOFF];
const inScope = converted.filter((c) => (c.status === 'converted' || c.status === 'prefix') && c.phase !== null && PHASES.includes(c.phase));

test('every Y6 expectation entry names a scenario in scope and a hand-triaged cause', () => {
  const ids = new Set(inScope.map((c) => c.id));
  for (const [id, e] of Object.entries(expected.strict)) {
    assert.ok(ids.has(id), `${id}: not a converted scenario of phases ${PHASES.join(', ')}`);
    assert.ok(!e.cause.startsWith('UNTRIAGED'), `${id}: untriaged (${e.cause})`);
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

test(`the converted setup / Shooting / Fight / Scoring scenarios (${inScope.length})`, async (t) => {
  let pass = 0;
  for (const c of inScope) {
    await t.test(c.id, () => {
      const r = runConverted(c);
      check(r, expected.strict[c.id]);
      if (r.outcome === 'pass') pass++;
    });
  }
  // 265 (was 266): iss064e_decoy_prompt_11e's pass was false. Its objective_control_state read was dropped as UI; it
  // now plays and fails at step 10 exactly as Godot does (expected-y6.json: Godot scenario defect, _known_failures.txt).
  // 264: engaged_vehicle_confirm_split_11e now plays ShootingController's sole-target auto-assign (Y4) and fails at #13
  // (pending assignments 6 vs 2) exactly as Godot does: Y4 ran run_scenarios.sh, Godot fails at #13 and #18 with 2 vs 6.
  // 262 (Z1): iss052b_gone_to_ground_11e and iss15_hidden_shot_stamp_11e's passes were false: each was cut at a
  // TerrainManager setup script (the scenario's own terrain piece) before its first assert. With TerrainManager bound
  // they play on and fail at steps 16 / 22, asserts Godot fails too (Z1 ran run_scenarios.sh 2026-12-24: Godot FAIL
  // steps 15, 16, 20, 25, 44 and 18-20, 22, 24, 26, 30-32; expected-y6.json, _known_failures.txt).
  // 261 (AI3): scout_drag_then_end_phase_persists's pass was false: it was cut at Main.deployment_controller.confirm()
  // before its first scout assert. With the Deployment confirm and Main's scout controller emulated it plays on and fails
  // at step 44 (model y 240, not 400) as Godot does: the PhaseActionButton press raises the end-phase confirm, so
  // END_SCOUT_PHASE is never routed (Main._on_phase_action_pressed :12900-12920); _known_failures.txt lists it at 48/5.
  assert.ok(pass >= 261, `${pass} scenarios pass`);
});
