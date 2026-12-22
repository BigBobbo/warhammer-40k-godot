// Driver mode: a scenario whose driver owns the loop and dispatch (the shape of
// the AI4 AiDriver: one step may submit several actions), submitting through
// env.dispatch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queries, startPhase } from '@w40k/engine/core';
import { branch, runPlayout } from '../src/index.ts';
import type { DriveEnv, Scenario } from '../src/index.ts';
import { createMiniScenario, miniLegalActions, miniState } from '../src/testing/mini.ts';
import { firstLegalPolicy } from '../src/policy.ts';

const mini = createMiniScenario();

/** A driver that plays "first legal action", but submits a whole phase's worth of actions per step. */
function firstLegalDriver(env: DriveEnv): string | void {
  if (env.startPhase) startPhase(env.ctx, env.state);
  let steps = 0;
  while (!env.stopped()) {
    steps += 1;
    const phase = queries.currentPhase(env.state);
    // One "step": keep submitting until the phase changes (or nothing is legal).
    while (!env.stopped() && queries.currentPhase(env.state) === phase) {
      const player = mini.actor ? mini.actor(env.ctx, env.state) : queries.activePlayer(env.state);
      const legal = miniLegalActions(env.ctx, env.state, player);
      if (legal.length === 0) return 'idle';
      const r = env.dispatch(legal[0]);
      if (!r.success) return 'idle';
    }
    if (steps > 100000) return 'runaway';
  }
}

const driven: Scenario = { id: 'mini-driven', createContext: mini.createContext, legalActions: mini.legalActions, actor: mini.actor, drive: firstLegalDriver };
const pulled: Scenario = { ...mini, createPolicies: () => ({ 1: firstLegalPolicy(), 2: firstLegalPolicy() }) };

test('driver mode plays the game to the end, and keys dice exactly like policy mode', () => {
  for (const seed of [1, 2, 3]) {
    const a = runPlayout(driven, miniState(), null, seed, 0, undefined, { startPhase: true, hash: true, trace: true });
    const b = runPlayout(pulled, miniState(), null, seed, 0, undefined, { startPhase: true, hash: true, trace: true });
    assert.equal(a.stop, 'game_end', a.error);
    assert.deepEqual(a, b, `seed ${seed}: same actions -> same dice, same game`);
  }
});

test('driver mode: horizon and action budget unwind the driver; an idle driver ends "stuck"', () => {
  const h = runPlayout(driven, miniState({ start: 'movement' }), null, 4, 0, undefined, { untilRound: 2 });
  assert.equal(h.stop, 'horizon');
  assert.equal(h.round, 3);
  const m = runPlayout(driven, miniState({ start: 'movement' }), null, 4, 0, undefined, { maxActions: 7 });
  assert.equal(m.stop, 'max_actions');
  assert.equal(m.actions, 7);
  const idle: Scenario = { ...driven, drive: () => 'idle' };
  const s = runPlayout(idle, miniState({ start: 'movement' }), null, 4, 0, undefined, {});
  assert.equal(s.stop, 'stuck');
  assert.match(s.error!, /returned "idle" in phase 7/);
  const neither: Scenario = { id: 'x', createContext: mini.createContext };
  assert.equal(runPlayout(neither, miniState(), null, 1, 0, undefined, {}).stop, 'error');
});

test('driver mode in branch(): choices first, then the driver; CRN holds', async () => {
  const allTo = (to: string) => ({ id: to, actions: [...['U1_0', 'U1_1', 'U1_2'].map((unit_id) => ({ type: 'MINI_MOVE', unit_id, to })), { type: 'END_MOVEMENT' }] });
  const rep = await branch(miniState({ start: 'movement' }), [allTo('cover'), allTo('objective'), { ...allTo('objective'), id: 'again' }], { scenario: driven, n: 20, seeds: { base: 3 } });
  for (const o of rep.options) assert.equal(o.summary.valid, 20);
  assert.deepEqual(rep.options[1].results, rep.options[2].results);
});

test('driver mode with startPhase: an empty option is the plain play-out; an option with actions is played after the sim enters the phase', () => {
  const plain = runPlayout(driven, miniState(), null, 5, 0, undefined, { startPhase: true, hash: true });
  const empty = runPlayout(driven, miniState(), { id: 'x', actions: [] }, 5, 0, undefined, { startPhase: true, hash: true });
  assert.deepEqual(empty, plain);
  // From a fresh game the first action is the deployment roll-off.
  const withAction = runPlayout(driven, miniState(), { id: 'roll', actions: [{ type: 'ROLL_OFF_DEPLOYMENT' }] }, 5, 0, undefined, { startPhase: true, hash: true });
  assert.equal(withAction.stop, 'game_end', withAction.error);
  assert.deepEqual(withAction.hash, plain.hash, 'the driver would have rolled the same way first');
});
