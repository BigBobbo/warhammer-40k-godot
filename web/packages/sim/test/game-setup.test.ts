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
// for battle rounds 1-3. Player 2's 11e Rapid Ingress pause (end of Player 1's
// Movement phase, rounds 2 and 3) is declined by the policy, so Player 2's six
// Strategic Reserves units never arrive and are destroyed at the end of battle
// round 3 (losses [0, 6]). Every seed then stops at a secondary needing an AI
// interaction (beacon / a_tempting_target, AIPlayer._on_secondary_requires_interaction:
// AI4) with that UnportedRuleError. (Was: stopped at the unported AI Command
// decider, then at the unhandled SHOOTING, then in FIGHT with no available
// actions, then looping at the round-2 Rapid Ingress.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { playOut, runPlayout } from '../src/index.ts';
import { runPlayoutState } from '../src/run.ts';
import { createGameScenario } from '../src/game.ts';
import { aiSetupPolicy, bundleInitialState } from './support/ai-setup-policy.ts';

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const root = bundleInitialState(FILE);
const MAX = 400;
const scenario = createGameScenario({ createPolicies: (_spec, streams) => ({ 1: aiSetupPolicy(streams.aiSeed(1)), 2: aiSetupPolicy(streams.aiSeed(2)) }) });

test('real game state: setup AI deploys both armies and rolls for the first turn, enters COMMAND (2.10 missions run), plays battle rounds 1-3 (Rapid Ingress declined) and stops at an AI secondary interaction', () => {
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
  for (const round of [2, 3]) {
    for (const p of [1, 2]) assert.ok(r.trace!.some((e) => e.round === round && e.player === p && e.action.type === 'END_SCORING') || (round === 3 && p === 2), `round ${round} P${p} END_SCORING`);
    assert.ok(r.trace!.some((e) => e.round === round && e.phase === Phase.MOVEMENT && e.action.type === 'DECLINE_RAPID_INGRESS' && e.action.player === 2), `round ${round} Rapid Ingress declined by P2`);
  }
  assert.deepEqual(r.trace!.at(-1)!.action.type, 'END_FIGHT');
  assert.equal(r.trace!.at(-1)!.round, 3);
  assert.equal(r.stop, 'error');
  assert.match(r.error!, /_on_secondary_requires_interaction/);
  // Player 2's Strategic Reserves (never brought in) are destroyed at the end of battle round 3.
  assert.deepEqual(r.losses, [0, 6]);
  const { state } = runPlayoutState(scenario, root, null, 4001, 0, undefined, { startPhase: true, maxActions: MAX });
  const lost = Object.entries(state.units as { [id: string]: { models: unknown } }).filter(([, u]) => (u.models as Array<{ alive?: boolean }>).every((m) => m.alive === false)).map(([id]) => id).sort();
  assert.deepEqual(lost, ['U_DEFFKOPTAS_A', 'U_DEFFKOPTAS_B', 'U_WARBIKERS_B', 'U_WARBIKERS_C', 'U_WARBIKERS_D', 'U_WAZDAKKA_GUTSMEK_A']);
  // Reproducible: same seed, same play-out.
  assert.deepEqual(runPlayout(scenario, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true, maxActions: MAX }), r);
});

test('real game state: different play-out seeds give different deployments (AI noise and first-turn dice)', async () => {
  const rep = await playOut(root, { scenario, n: 6, seeds: { base: 2 }, startPhase: true, hash: true, maxActions: MAX });
  assert.equal(rep.summary.stops.error ?? 0, 6);
  assert.equal(rep.summary.valid, 0);
  for (const r of rep.results!) assert.match(String(r.error), /_on_secondary_requires_interaction/, `${r.stop}: ${r.error}`);
  assert.ok(new Set(rep.results!.map((r) => r.hash)).size > 1);
  for (const r of rep.results!) assert.ok(r.actions >= 25, `${r.actions} setup actions`);
});
