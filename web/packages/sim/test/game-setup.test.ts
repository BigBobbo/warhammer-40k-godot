// The real-game scenario (engine registry + codex + mission hooks) on a
// recorded Godot game's initial state (codex-free cf_g01, 28 units), played by
// the ported setup-phase AI. A play-out runs deployment and the first-turn
// roll-off; CONFIRM_FIRST_TURN then enters COMMAND (ported, Y2) and runs its
// start — secondary decks set up and drawn, the 11e primary turn start (2.10,
// Y1) — so CONFIRM_FIRST_TURN is traced. Since the battle phases merged (epic-bell wave 7), the
// setup policy then ends Command / Movement / Shooting / Charge (their END_* offers) and stops
// "stuck" in FIGHT, where it has no answer (Fight has no END_* while fights are pending).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { playOut, runPlayout } from '../src/index.ts';
import { createGameScenario } from '../src/game.ts';
import { aiSetupPolicy, bundleInitialState } from './support/ai-setup-policy.ts';

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const root = bundleInitialState(FILE);
const scenario = createGameScenario({ createPolicies: (_spec, streams) => ({ 1: aiSetupPolicy(streams.aiSeed(1)), 2: aiSetupPolicy(streams.aiSeed(2)) }) });

test('real game state: setup AI deploys both armies and rolls for the first turn, then enters COMMAND (2.10 missions run) and plays on to FIGHT, where the setup policy is stuck', () => {
  assert.equal(root.meta.phase, Phase.DEPLOYMENT);
  const r = runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true });
  const types = r.trace!.map((t) => t.action.type);
  assert.ok(types.filter((t) => t === 'DEPLOY_UNIT').length >= 20, `deployed ${types.filter((t) => t === 'DEPLOY_UNIT').length}`);
  assert.ok(types.includes('ROLL_OFF_FIRST_TURN'), types.join(' '));
  const cft = types.indexOf('CONFIRM_FIRST_TURN');
  assert.ok(cft > 0 && types[cft + 1] === 'END_COMMAND', `CONFIRM_FIRST_TURN entered COMMAND without error (2.10 missions ran): ${types.slice(cft).join(' ')}`);
  assert.deepEqual(types.slice(cft + 1), ['END_COMMAND', 'END_MOVEMENT', 'END_SHOOTING', 'END_CHARGE']);
  assert.equal(r.stop, 'stuck');
  assert.match(r.error!, /ai-setup\): 3 rejected actions in a row/);
  assert.equal(r.losses[0] + r.losses[1], 0);
  // Reproducible: same seed, same play-out.
  assert.deepEqual(runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true }), r);
});

test('real game state: different play-out seeds give different deployments (AI noise and first-turn dice)', async () => {
  const rep = await playOut(root, { scenario, n: 6, seeds: { base: 2 }, startPhase: true, hash: true });
  // Every seed stops before a valid outcome: stuck in FIGHT (the setup policy), or, where a seed
  // draws BEACON, at AI4's unported secondary interaction (AIPlayer._on_secondary_requires_interaction).
  assert.equal((rep.summary.stops.stuck ?? 0) + (rep.summary.stops.error ?? 0), 6);
  for (const r of rep.results!) if (r.stop === 'error') assert.match(r.error!, /_on_secondary_requires_interaction/);
  assert.equal(rep.summary.valid, 0);
  assert.ok(new Set(rep.results!.map((r) => r.hash)).size > 1);
  for (const r of rep.results!) assert.ok(r.actions >= 25, `${r.actions} setup actions`);
});
