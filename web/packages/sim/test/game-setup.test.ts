// The real-game scenario (engine registry + codex + mission hooks) on a
// recorded Godot game's initial state (codex-free cf_g01, 28 units), played by
// the ported setup-phase AI. A play-out runs deployment and the first-turn
// roll-off; CONFIRM_FIRST_TURN then enters COMMAND (ported, Y2), whose start
// needs MissionManager's 11e primary half (2.10, Y1, not ported): the dispatch
// throws UnportedRuleError (the action is not traced) — counted in
// summary.errors, as designed, until 2.10 lands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { playOut, runPlayout } from '../src/index.ts';
import { createGameScenario } from '../src/game.ts';
import { aiSetupPolicy, bundleInitialState } from './support/ai-setup-policy.ts';

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const root = bundleInitialState(FILE);
const scenario = createGameScenario({ createPolicies: (_spec, streams) => ({ 1: aiSetupPolicy(streams.aiSeed(1)), 2: aiSetupPolicy(streams.aiSeed(2)) }) });

test('real game state: setup AI deploys both armies and rolls for the first turn, then the play-out stops entering COMMAND at the unported 2.10 primary half', () => {
  assert.equal(root.meta.phase, Phase.DEPLOYMENT);
  const r = runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true });
  const types = r.trace!.map((t) => t.action.type);
  assert.ok(types.filter((t) => t === 'DEPLOY_UNIT').length >= 20, `deployed ${types.filter((t) => t === 'DEPLOY_UNIT').length}`);
  assert.ok(types.includes('ROLL_OFF_FIRST_TURN'), types.join(' '));
  assert.equal(r.trace!.at(-1)!.phase, Phase.FIRST_TURN_ROLLOFF, 'the last traced action is the first-turn roll-off; CONFIRM_FIRST_TURN threw entering COMMAND');
  assert.equal(r.stop, 'error');
  assert.match(r.error!, /UnportedRuleError: unported rule \(2\.10 secondary \/ primary missions \(session Y1\)\): MissionManager\.on_turn_start_11e/);
  assert.equal(r.losses[0] + r.losses[1], 0);
  // Reproducible: same seed, same play-out.
  assert.deepEqual(runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true }), r);
});

test('real game state: different play-out seeds give different deployments (AI noise and first-turn dice)', async () => {
  const rep = await playOut(root, { scenario, n: 6, seeds: { base: 2 }, startPhase: true, hash: true });
  assert.equal(rep.summary.stops.error, 6);
  assert.equal(rep.summary.valid, 0);
  assert.ok(new Set(rep.results!.map((r) => r.hash)).size > 1);
  for (const r of rep.results!) assert.ok(r.actions >= 25, `${r.actions} setup actions`);
});
