// The real-game scenario (engine registry + codex + mission hooks) on a
// recorded Godot game's initial state (codex-free cf_g01, 28 units), played by
// the ported setup-phase AI. A play-out runs deployment and the first-turn
// roll-off; CONFIRM_FIRST_TURN then enters COMMAND (ported, Y2) and runs its
// start — secondary decks set up and drawn, the 11e primary turn start (2.10,
// Y1). With the AI Command / Movement deciders in the tree the play-out goes on
// through END_COMMAND, END_MOVEMENT, END_SHOOTING (Y4's SHOOTING handler) and
// END_CHARGE, and stops in FIGHT (Y6's handler): this test policy lists no FIGHT
// actions, so its decision there (no type) is rejected three times ('stuck',
// "last undefined"). (Was: stuck at SHOOTING with no handler — END_SHOOTING
// rejected; updated to the further play-out when Y4 met Y6/AI2 d5eea32.) One seed of the six draws a secondary that needs an AI
// interaction (beacon, AIPlayer._on_secondary_requires_interaction: AI4) and
// stops with that UnportedRuleError instead. (Was: stopped at the unported AI
// Command decider; updated when Y3's AI deciders met epic-bell 51ec6b6.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { playOut, runPlayout } from '../src/index.ts';
import { createGameScenario } from '../src/game.ts';
import { aiSetupPolicy, bundleInitialState } from './support/ai-setup-policy.ts';

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const root = bundleInitialState(FILE);
const scenario = createGameScenario({ createPolicies: (_spec, streams) => ({ 1: aiSetupPolicy(streams.aiSeed(1)), 2: aiSetupPolicy(streams.aiSeed(2)) }) });

test('real game state: setup AI deploys both armies and rolls for the first turn, enters COMMAND (2.10 missions run), plays COMMAND, MOVEMENT, SHOOTING and CHARGE, and stops in FIGHT (no FIGHT actions in this policy)', () => {
  assert.equal(root.meta.phase, Phase.DEPLOYMENT);
  const r = runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true });
  const types = r.trace!.map((t) => t.action.type);
  assert.ok(types.filter((t) => t === 'DEPLOY_UNIT').length >= 20, `deployed ${types.filter((t) => t === 'DEPLOY_UNIT').length}`);
  assert.ok(types.includes('ROLL_OFF_FIRST_TURN'), types.join(' '));
  assert.ok(types.includes('CONFIRM_FIRST_TURN') && types.includes('END_COMMAND'), 'CONFIRM_FIRST_TURN entered COMMAND without error (2.10 missions ran) and COMMAND ended');
  const last = r.trace!.at(-1)!;
  assert.ok(types.includes('END_MOVEMENT') && types.includes('END_SHOOTING'), 'MOVEMENT and SHOOTING ended');
  assert.equal(last.action.type, 'END_CHARGE');
  assert.equal(r.stop, 'stuck');
  assert.match(r.error!, /rejected actions in a row \(last undefined\)/);
  assert.equal(r.losses[0] + r.losses[1], 0);
  // Reproducible: same seed, same play-out.
  assert.deepEqual(runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true }), r);
});

test('real game state: different play-out seeds give different deployments (AI noise and first-turn dice)', async () => {
  const rep = await playOut(root, { scenario, n: 6, seeds: { base: 2 }, startPhase: true, hash: true });
  assert.equal((rep.summary.stops.stuck ?? 0) + (rep.summary.stops.error ?? 0), 6);
  assert.equal(rep.summary.valid, 0);
  for (const r of rep.results!) assert.match(String(r.error), r.stop === 'stuck' ? /last undefined/ : /_on_secondary_requires_interaction/, `${r.stop}: ${r.error}`);
  assert.ok(new Set(rep.results!.map((r) => r.hash)).size > 1);
  for (const r of rep.results!) assert.ok(r.actions >= 25, `${r.actions} setup actions`);
});
