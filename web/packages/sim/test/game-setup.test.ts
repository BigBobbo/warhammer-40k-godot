// The real-game scenario (engine registry + codex + mission hooks) on a
// recorded Godot game's initial state (codex-free cf_g01, 28 units), played by
// the ported setup-phase AI. A play-out runs deployment and the first-turn
// roll-off; CONFIRM_FIRST_TURN then enters COMMAND (ported, Y2) and runs its
// start — secondary decks set up and drawn, the 11e primary turn start (2.10,
// Y1). With the AI Command / Movement deciders and the SHOOTING (Y4) and
// FIGHT (Y6) handlers in the tree the play-out goes on through END_COMMAND,
// END_MOVEMENT, END_SHOOTING, END_CHARGE, END_FIGHT and END_SCORING for both
// players (battle round 1 whole; the policy offers the FIGHT / SCORING
// handlers' available actions, see available() in support/ai-setup-policy.ts)
// and into round 2, where END_MOVEMENT opens 11e Rapid Ingress for Player 2
// (movement _awaiting_rapid_ingress): the driver keeps asking the active
// Player 1, whose END_MOVEMENT is accepted without completing the phase, so the
// play-out runs to its action cap ('max_actions'; capped at MAX here). Seeds
// that draw a secondary needing an AI interaction (beacon / a_tempting_target,
// AIPlayer._on_secondary_requires_interaction: AI4) stop with that
// UnportedRuleError instead. (Was: stopped at the unported AI Command decider,
// then at the unhandled SHOOTING, then in FIGHT with no available actions.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { playOut, runPlayout } from '../src/index.ts';
import { runPlayoutState } from '../src/run.ts';
import { createGameScenario } from '../src/game.ts';
import { aiSetupPolicy, bundleInitialState } from './support/ai-setup-policy.ts';

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const root = bundleInitialState(FILE);
const MAX = 120;
const scenario = createGameScenario({ createPolicies: (_spec, streams) => ({ 1: aiSetupPolicy(streams.aiSeed(1)), 2: aiSetupPolicy(streams.aiSeed(2)) }) });

test('real game state: setup AI deploys both armies and rolls for the first turn, enters COMMAND (2.10 missions run), plays battle round 1 through FIGHT and SCORING, and loops at the round-2 Rapid Ingress', () => {
  assert.equal(root.meta.phase, Phase.DEPLOYMENT);
  const r = runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true, maxActions: MAX });
  const types = r.trace!.map((t) => t.action.type);
  assert.ok(types.filter((t) => t === 'DEPLOY_UNIT').length >= 20, `deployed ${types.filter((t) => t === 'DEPLOY_UNIT').length}`);
  assert.ok(types.includes('ROLL_OFF_FIRST_TURN'), types.join(' '));
  assert.ok(types.includes('CONFIRM_FIRST_TURN') && types.includes('END_COMMAND'), 'CONFIRM_FIRST_TURN entered COMMAND without error (2.10 missions ran) and COMMAND ended');
  for (const p of [1, 2]) {
    for (const t of ['END_SHOOTING', 'END_CHARGE', 'END_FIGHT', 'END_SCORING']) {
      assert.ok(r.trace!.some((e) => e.round === 1 && e.player === p && e.action.type === t), `round 1 P${p} ${t}`);
    }
  }
  assert.ok(r.trace!.some((e) => e.round === 2 && e.action.type === 'END_COMMAND'), 'round 2 COMMAND ended');
  const loopAt = r.trace!.findIndex((e) => e.round === 2 && e.phase === Phase.MOVEMENT);
  assert.ok(loopAt > 0 && r.trace!.slice(loopAt).every((e) => e.round === 2 && e.phase === Phase.MOVEMENT && e.player === 1 && e.action.type === 'END_MOVEMENT'), types.slice(loopAt).join(' '));
  assert.equal(r.stop, 'max_actions');
  const { state } = runPlayoutState(scenario, root, null, 4001, 0, undefined, { startPhase: true, maxActions: MAX });
  const mv = state.phase_state!.movement as { _awaiting_rapid_ingress: boolean; _rapid_ingress_player: number };
  assert.equal(mv._awaiting_rapid_ingress, true);
  assert.equal(mv._rapid_ingress_player, 2);
  assert.equal(r.losses[0] + r.losses[1], 0);
  // Reproducible: same seed, same play-out.
  assert.deepEqual(runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true, maxActions: MAX }), r);
});

test('real game state: different play-out seeds give different deployments (AI noise and first-turn dice)', async () => {
  const rep = await playOut(root, { scenario, n: 6, seeds: { base: 2 }, startPhase: true, hash: true, maxActions: MAX });
  assert.equal((rep.summary.stops.max_actions ?? 0) + (rep.summary.stops.error ?? 0), 6);
  assert.equal(rep.summary.valid, 0);
  for (const r of rep.results!) {
    if (r.stop === 'max_actions') assert.equal(r.error, undefined);
    else assert.match(String(r.error), /_on_secondary_requires_interaction/, `${r.stop}: ${r.error}`);
  }
  assert.ok(new Set(rep.results!.map((r) => r.hash)).size > 1);
  for (const r of rep.results!) assert.ok(r.actions >= 25, `${r.actions} setup actions`);
});
