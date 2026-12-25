import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '@w40k/engine/core';
import type { Action } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import { playOut, runPlayout, scriptedPolicy, policyFromDriver } from '../src/index.ts';
import type { ActionDriver, Scenario } from '../src/index.ts';
import { createMiniScenario, miniState, MINI_PHASE_HANDLERS, miniLegalActions } from '../src/testing/mini.ts';

const mini = createMiniScenario();

test('a full mini game runs through the real setup phases and ends through the phase machine', () => {
  const r = runPlayout(mini, miniState(), null, 123, 0, 'greedy', { startPhase: true, trace: true, hash: true });
  assert.equal(r.stop, 'game_end', r.error);
  assert.equal(r.ended, true);
  assert.equal(r.round, 6, 'MAX_BATTLE_ROUNDS = 5: the game ends when round 6 would start');
  const phases = new Set(r.trace!.map((t) => t.phase));
  for (const p of [Phase.ROLL_OFF, Phase.FIRST_TURN_ROLLOFF, Phase.MOVEMENT, Phase.SHOOTING, Phase.SCORING]) assert.ok(phases.has(p), `phase ${p} was played`);
  const expectWinner = r.vp[0] > r.vp[1] ? 1 : r.vp[1] > r.vp[0] ? 2 : 0;
  assert.equal(r.winner, expectWinner, 'winner decided by the engine (VP)');
  assert.deepEqual(r.kills, [r.losses[1], r.losses[0]]);
  // Mini units are worth 100 / 110 / 120 points; destroyed ids match the unit and point losses.
  const pts = (id: string) => 100 + 10 * Number(id.split('_')[1]);
  for (const side of [1, 2]) {
    const mine = r.destroyed.filter((id) => id.startsWith(`U${side}_`));
    assert.equal(mine.length, r.losses[side - 1]);
    assert.equal(mine.reduce((a, id) => a + pts(id), 0), r.pointsLost[side - 1]);
  }
  assert.equal(r.trace!.filter((t) => t.action.type === 'END_SCORING').length, 10, '5 rounds x 2 players');
  assert.ok(r.trace!.some((t) => Array.isArray(t.dice)), 'shooting dice are traced');
});

test('reproducible by seed: same seed -> identical result and final state; different seeds differ', () => {
  const run = (seed: number) => runPlayout(mini, miniState(), null, seed, 0, 'random', { startPhase: true, hash: true, trace: true });
  const a = run(99);
  const b = run(99);
  assert.deepEqual(a, b);
  const hashes = new Set([1, 2, 3, 4, 5, 6].map((s) => run(s).hash));
  assert.ok(hashes.size >= 5, `different seeds give different games (${hashes.size}/6 distinct)`);
});

test('the root state is never modified', () => {
  const root = miniState({ start: 'movement' });
  const copy = structuredClone(root);
  runPlayout(mini, root, { id: 'x', actions: [{ type: 'MINI_MOVE', unit_id: 'U1_0', to: 'objective' }] }, 5, 0, 'greedy', {});
  assert.deepEqual(root, copy);
});

test('horizon: untilRound stops after that round; the winner is the VP leader', () => {
  const r = runPlayout(mini, miniState({ start: 'movement' }), null, 7, 0, 'greedy', { untilRound: 2 });
  assert.equal(r.stop, 'horizon');
  assert.equal(r.ended, false);
  assert.equal(r.round, 3);
  assert.equal(r.winner, r.vp[0] > r.vp[1] ? 1 : r.vp[1] > r.vp[0] ? 2 : 0);
});

test('guards: maxActions, a policy with nothing to do, rejected actions, a failing choice', () => {
  assert.equal(runPlayout(mini, miniState({ start: 'movement' }), null, 1, 0, 'greedy', { maxActions: 5 }).stop, 'max_actions');

  const idle: Scenario = { ...mini, createPolicies: () => ({ 1: scriptedPolicy([]), 2: scriptedPolicy([]) }) };
  const stuck = runPlayout(idle, miniState({ start: 'movement' }), null, 1, 0, undefined, {});
  assert.equal(stuck.stop, 'stuck');
  assert.match(stuck.error!, /no action/);

  const bad: Action = { type: 'MINI_MOVE', unit_id: 'U2_0', to: 'objective' }; // not the active player's unit
  const stubborn: Scenario = { ...mini, createPolicies: () => ({ 1: { id: 'stubborn', decide: () => structuredClone(bad) }, 2: { id: 'stubborn', decide: () => structuredClone(bad) } }) };
  const rej = runPlayout(stubborn, miniState({ start: 'movement' }), null, 1, 0, undefined, { maxRejections: 4 });
  assert.equal(rej.stop, 'stuck');
  assert.equal(rej.rejected, 4);
  assert.equal(rej.actions, 0);

  const cf = runPlayout(mini, miniState({ start: 'movement' }), { id: 'bad', actions: [bad] }, 1, 0, 'greedy', {});
  assert.equal(cf.stop, 'choice_failed');
  assert.match(cf.error!, /choice bad/);
});

test('engine errors end the play-out as "error" and are excluded from the outcome statistics', async () => {
  class UnportedRuleError extends Error {
    constructor(m: string) {
      super(m);
      this.name = 'UnportedRuleError';
    }
  }
  const throwing: Scenario = {
    ...mini,
    createContext(seeds) {
      const handlers = MINI_PHASE_HANDLERS.map((h) =>
        h.phase === Phase.SHOOTING
          ? {
              ...h,
              process: (...args: Parameters<typeof h.process>) => {
                if (Number(args[1].meta.battle_round) >= 2) throw new UnportedRuleError('shooting round 2 (owner Y4)');
                return h.process(...args);
              },
            }
          : h,
      );
      return createContext({ registry: new PhaseRegistry(handlers), seeds, seats: { isAi: () => true, networked: false } });
    },
  };
  const rep = await playOut(miniState({ start: 'movement' }), { scenario: throwing, n: 6, seeds: { base: 3 }, policy: 'greedy' });
  assert.equal(rep.summary.stops.error, 6);
  assert.equal(rep.summary.valid, 0);
  assert.equal(rep.summary.win.p1.n, 0);
  assert.equal(rep.summary.errors[0].count, 6);
  assert.match(rep.summary.errors[0].message, /^UnportedRuleError: shooting round 2/);
});

test('createContext must use the sim seeds (otherwise play-outs are not reproducible)', () => {
  const rogue: Scenario = { ...mini, createContext: () => createContext({ registry: new PhaseRegistry(MINI_PHASE_HANDLERS) }) };
  const r = runPlayout(rogue, miniState({ start: 'movement' }), null, 1, 0, 'greedy', {});
  assert.equal(r.stop, 'error');
  assert.match(r.error!, /must use the given seeds/);
});

test('policyFromDriver: an ActionDriver (the AI4 shape) plays and gets dispatch feedback', () => {
  const fed: boolean[] = [];
  const driver = (): ActionDriver => ({
    nextAction(ctx, state, player) {
      const legal = miniLegalActions(ctx, state, player);
      return legal.find((a) => a.type === 'MINI_SHOOT') ?? legal[legal.length - 1] ?? null;
    },
    onDispatched: (_a, r) => fed.push(r.success),
  });
  const sc: Scenario = { ...mini, createPolicies: () => ({ 1: policyFromDriver(driver()), 2: policyFromDriver(driver()) }) };
  const r = runPlayout(sc, miniState({ start: 'movement' }), null, 11, 0, undefined, {});
  assert.equal(r.stop, 'game_end', r.error);
  assert.equal(fed.length, r.actions);
  assert.ok(fed.every(Boolean));
});

test('runPlayoutState: replaying a trace with the same seed reproduces the game state exactly (turn picker / play this branch)', async () => {
  const { runPlayoutState } = await import('../src/index.ts');
  const { computeStateHash } = await import('@w40k/engine/state');
  const full = runPlayoutState(mini, miniState(), null, 77, 0, 'random', { startPhase: true, trace: true });
  const k = 30;
  const head = runPlayoutState(mini, miniState(), null, 77, 0, 'random', { startPhase: true, maxActions: k });
  const replay = runPlayoutState(mini, miniState(), { id: 'replay', actions: full.result.trace!.slice(0, k).map((t) => t.action) }, 77, 0, undefined, { startPhase: true, maxActions: k });
  assert.equal(replay.result.stop, 'max_actions');
  assert.equal(computeStateHash(replay.state), computeStateHash(head.state));
  assert.deepEqual(replay.state.units, head.state.units);
});

test('holdAi: called with true before the phase entry and an option\'s actions, false once they are applied; never for the baseline', () => {
  const calls: Array<[boolean, number]> = [];
  let dispatched = 0;
  const spy: Scenario = {
    ...mini,
    holdAi: (_ctx, held) => void calls.push([held, dispatched]),
    beforeDispatch: () => void dispatched++,
  };
  const opt = { id: 'o', actions: [] as Action[] };
  const s = miniState();
  runPlayout(spy, s, null, 5, 0, 'greedy', { startPhase: true, maxActions: 20 });
  assert.deepEqual(calls, [], 'baseline: no hold');
  dispatched = 0;
  const first = runPlayout(mini, s, null, 5, 0, 'greedy', { startPhase: true, trace: true, maxActions: 2 }).trace![0].action;
  runPlayout(spy, s, { ...opt, actions: [first] }, 5, 0, 'greedy', { startPhase: true, maxActions: 20 });
  assert.deepEqual(calls, [[true, 0], [false, 1]], 'held before the entry and the option\'s one action, released right after it');
});
