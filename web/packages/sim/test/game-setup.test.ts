// The real-game scenario (engine registry + codex + mission hooks) on a
// recorded Godot game's initial state (codex-free cf_g01, 28 units), played by
// the ported setup-phase AI. A play-out runs deployment and the first-turn
// roll-off; CONFIRM_FIRST_TURN then enters COMMAND (ported, Y2) and runs its
// start — secondary decks set up and drawn, the 11e primary turn start (2.10,
// Y1) — so CONFIRM_FIRST_TURN is traced; the AI's Command-phase decider (AI4)
// then ends the Command phase and the play-out goes on through the battle
// phases this setup-only test policy lists actions for (it lists none from the
// Fight phase on, so it stops there: stuck, not an error).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { playOut, runPlayout } from '../src/index.ts';
import { createGameScenario } from '../src/game.ts';
import { aiSetupPolicy, bundleInitialState, withAiSeats } from './support/ai-setup-policy.ts';

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const root = bundleInitialState(FILE);
const scenario = createGameScenario({ createPolicies: (_spec, streams) => ({ 1: aiSetupPolicy(streams.aiSeed(1)), 2: aiSetupPolicy(streams.aiSeed(2)) }) });
// both seats are AI: AIPlayer answers their in-action questions (a drawn Beacon card, ...)
const createContext = scenario.createContext.bind(scenario);
scenario.createContext = (seeds, state) => withAiSeats(createContext(seeds, state), 777);

test('real game state: setup AI deploys both armies and rolls for the first turn, then enters COMMAND (2.10 missions run) and the AI Command decider (AI4) plays it', () => {
  assert.equal(root.meta.phase, Phase.DEPLOYMENT);
  const r = runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true });
  const types = r.trace!.map((t) => t.action.type);
  assert.ok(types.filter((t) => t === 'DEPLOY_UNIT').length >= 20, `deployed ${types.filter((t) => t === 'DEPLOY_UNIT').length}`);
  assert.ok(types.includes('ROLL_OFF_FIRST_TURN'), types.join(' '));
  const confirm = types.indexOf('CONFIRM_FIRST_TURN');
  assert.ok(confirm > 0, 'CONFIRM_FIRST_TURN entered COMMAND without error (2.10 missions ran)');
  assert.equal(types[confirm + 1], 'END_COMMAND', `the AI Command decider ended the Command phase: ${types.slice(confirm).join(' ')}`);
  assert.notEqual(r.stop, 'error', String(r.error));
  assert.equal(r.losses[0] + r.losses[1], 0);
  // Reproducible: same seed, same play-out.
  assert.deepEqual(runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true }), r);
});

test('real game state: different play-out seeds give different deployments (AI noise and first-turn dice)', async () => {
  const rep = await playOut(root, { scenario, n: 6, seeds: { base: 2 }, startPhase: true, hash: true });
  assert.equal(rep.summary.stops.error ?? 0, 0, 'the AI Command decider is ported (AI4): no play-out errors');
  assert.equal(rep.summary.valid, 0);
  assert.ok(new Set(rep.results!.map((r) => r.hash)).size > 1);
  for (const r of rep.results!) assert.ok(r.actions >= 25, `${r.actions} setup actions`);
});
