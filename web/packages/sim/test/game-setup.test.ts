// The real-game scenario (engine registry + codex + mission hooks) on a
// recorded Godot game's initial state (codex-free cf_g01, 28 units), played by
// the ported setup-phase AI. A play-out runs deployment and the first-turn
// roll-off; CONFIRM_FIRST_TURN then enters COMMAND (ported, Y2) and runs its
// start — secondary decks set up and drawn, the 11e primary turn start (2.10,
// Y1) — so CONFIRM_FIRST_TURN is traced; the AI's Command-phase decider (AI4)
// then plays COMMAND on its real available actions (END_COMMAND traced) and the
// play-out stops entering MOVEMENT, where the policy hands over to AI4's driver
// (driver mode): counted in summary.errors, as designed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { playOut, runPlayout } from '../src/index.ts';
import { createNodeGameScenario } from '../src/game-node.ts';
import { aiSetupPolicy, bundleInitialState, withAiSeats } from './support/ai-setup-policy.ts';

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const root = bundleInitialState(FILE);
// AI4's driver present (variable specifier: the subpath exists only once AI4 is merged)?
const spec = (x: string): string => x;
const AI4 = await import(spec('@w40k/ai/driver/loop')).then(() => true, () => false);
const scenario = createNodeGameScenario({ createPolicies: (_spec, streams) => ({ 1: aiSetupPolicy(streams.aiSeed(1)), 2: aiSetupPolicy(streams.aiSeed(2)) }) });
// both seats are AI: AIPlayer answers their in-action questions (a drawn Beacon card, ...)
const createContext = scenario.createContext.bind(scenario);
scenario.createContext = (seeds, state) => withAiSeats(createContext(seeds, state), 777);

test('real game state: setup AI deploys both armies and rolls for the first turn, then enters COMMAND (2.10 missions run), the AI Command decider ends it, and the policy stops at MOVEMENT', () => {
  assert.equal(root.meta.phase, Phase.DEPLOYMENT);
  const r = runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true });
  const types = r.trace!.map((t) => t.action.type);
  assert.ok(types.filter((t) => t === 'DEPLOY_UNIT').length >= 20, `deployed ${types.filter((t) => t === 'DEPLOY_UNIT').length}`);
  assert.ok(types.includes('ROLL_OFF_FIRST_TURN'), types.join(' '));
  if (!AI4) {
    const last = r.trace!.at(-1)!;
    assert.equal(last.action.type, 'CONFIRM_FIRST_TURN', 'CONFIRM_FIRST_TURN entered COMMAND without error (2.10 missions ran)');
    assert.equal(r.stop, 'error');
    assert.match(r.error!, /AiNotPortedError: AI decider not ported yet: _decide_command/);
  } else {
    // AI4: CONFIRM_FIRST_TURN entered COMMAND, the AI Command decider played it, and the policy stops at MOVEMENT.
    const [confirm, last] = r.trace!.slice(-2);
    assert.equal(confirm.action.type, 'CONFIRM_FIRST_TURN', 'CONFIRM_FIRST_TURN entered COMMAND without error (2.10 missions ran)');
    assert.equal(last.action.type, 'END_COMMAND', 'the AI Command decider (AI4) played COMMAND');
    assert.equal(last.phase, Phase.COMMAND);
    assert.equal(r.stop, 'error');
    assert.match(r.error!, /ai-setup policy: MOVEMENT needs the AI driver/);
  }
  assert.equal(r.losses[0] + r.losses[1], 0);
  // Reproducible: same seed, same play-out.
  assert.deepEqual(runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true }), r);
});

test('real game state: different play-out seeds give different deployments (AI noise and first-turn dice)', async () => {
  const rep = await playOut(root, { scenario, n: 6, seeds: { base: 2 }, startPhase: true, hash: true });
  if (!AI4) assert.equal(rep.summary.stops.error, 6);
  assert.equal(rep.summary.valid, 0);
  assert.ok(new Set(rep.results!.map((r) => r.hash)).size > 1);
  for (const r of rep.results!) assert.ok(r.actions >= 25, `${r.actions} setup actions`);
});
