import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, dispatch, PhaseRegistry, startPhase } from '@w40k/engine/core';
import { rollOffPhase } from '@w40k/engine/phases/setup';
import { GodotRng, godotHash } from '@w40k/engine/rng';
import { ENTRY_ORDINAL, KeyedSeedSource, STREAM_DICE, aiSeed, policyRng, resolveSeeds, seedSet, toSeed } from '../src/seeds.ts';

test('seedSet: deterministic, 31-bit, distinct, prefix-stable', () => {
  const a = seedSet(42, 100);
  assert.deepEqual(a, seedSet(42, 100));
  assert.deepEqual(seedSet(42, 10), a.slice(0, 10));
  assert.equal(new Set(a).size, 100);
  for (const s of a) assert.ok(Number.isInteger(s) && s >= 0 && s <= 0x7fffffff);
  assert.notDeepEqual(seedSet(43, 10), a.slice(0, 10));
  assert.equal(a[3], toSeed(godotHash([42, 4, 3])));
});

test('resolveSeeds: explicit list, {base, n}, n slicing and errors', () => {
  assert.deepEqual(resolveSeeds([5, 6, 7], undefined), [5, 6, 7]);
  assert.deepEqual(resolveSeeds([5, 6, 7], 2), [5, 6]);
  assert.deepEqual(resolveSeeds({ base: 9 }, 4), seedSet(9, 4));
  assert.deepEqual(resolveSeeds({ base: 9, n: 3 }, undefined), seedSet(9, 3));
  assert.deepEqual(resolveSeeds(undefined, 2), seedSet(0, 2));
  assert.throws(() => resolveSeeds([1, 2], 3), /only 2 seeds/);
  assert.throws(() => resolveSeeds([1, -2], undefined), /non-negative/);
  assert.throws(() => resolveSeeds({ base: 1 }, undefined), /needs n/);
});

test('KeyedSeedSource: draws are keyed by position, not by how many draws came before', () => {
  const a = new KeyedSeedSource(77);
  const b = new KeyedSeedSource(77);
  // a draws 3 generators somewhere else first; b draws none.
  a.setCursor([1, 1, 8, 0]);
  a.newRng(); a.make(); a.forAction({ type: 'X' });
  a.setCursor([2, 2, 8, 1]);
  b.setCursor([2, 2, 8, 1]);
  assert.deepEqual(a.newRng().rollD6(10), b.newRng().rollD6(10));
  assert.deepEqual(a.make().rollD6(10), b.make().rollD6(10), 'second draw at the same position also matches');
  assert.equal(a.peekTestSeed(), b.peekTestSeed());
  // The seed is exactly hash([base, DICE, ...key, draw]).
  const c = new KeyedSeedSource(77);
  c.setCursor([3, 1, 7, ENTRY_ORDINAL]);
  assert.deepEqual(c.newRng().rollD6(5), new GodotRng(toSeed(godotHash([77, STREAM_DICE, 3, 1, 7, -1, 1]))).rollD6(5));
  // Other position, other base -> other dice.
  const d = new KeyedSeedSource(78);
  d.setCursor([3, 1, 7, ENTRY_ORDINAL]);
  assert.notDeepEqual(d.newRng().rollD6(20), new GodotRng(toSeed(godotHash([77, STREAM_DICE, 3, 1, 7, -1, 1]))).rollD6(20));
  assert.equal(c.counter, 1);
  assert.equal(c.testMode, true);
});

test('KeyedSeedSource: pinned payload.rng_seed wins and is never written', () => {
  const s = new KeyedSeedSource(1);
  s.setCursor([1, 1, 9, 0]);
  const pinned = s.forAction({ type: 'CHARGE', payload: { rng_seed: 1234 } });
  assert.deepEqual(pinned.rollD6(4), new GodotRng(1234n).rollD6(4));
  const action: { type: string; payload?: unknown } = { type: 'CHARGE' };
  s.forAction(action);
  assert.equal(action.payload, undefined, 'test-mode behaviour: no rng_seed recorded into the action');
});

test('KeyedSeedSource drives the real roll-off phase reproducibly', () => {
  const roll = (base: number): unknown => {
    const seeds = new KeyedSeedSource(base);
    const ctx = createContext({ registry: new PhaseRegistry([rollOffPhase]), seeds });
    const state = { meta: { active_player: 1, turn_number: 1, battle_round: 1, phase: 3 }, units: {}, board: {}, players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } }, factions: {}, phase_log: [], history: [] };
    seeds.setCursor([1, 1, 3, ENTRY_ORDINAL]);
    startPhase(ctx, state);
    seeds.setCursor([1, 1, 3, 0]);
    const r = dispatch(ctx, state, { type: 'ROLL_OFF_DEPLOYMENT' });
    assert.equal(r.success, true, r.error);
    return r.result?.rolls ?? r.result;
  };
  assert.deepEqual(roll(5), roll(5));
  const outcomes = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((b) => JSON.stringify(roll(b))));
  assert.ok(outcomes.size > 1, 'different seeds give different roll-offs');
});

test('policy and AI streams are separate from dice and stable', () => {
  assert.deepEqual(policyRng(9, [1, 1, 7, 0]).rollD6(5), policyRng(9, [1, 1, 7, 0]).rollD6(5));
  assert.notDeepEqual(policyRng(9, [1, 1, 7, 0]).rollD6(20), policyRng(9, [1, 1, 7, 1]).rollD6(20));
  assert.notEqual(aiSeed(9, 1), aiSeed(9, 2));
  assert.equal(aiSeed(9, 1), aiSeed(9, 1));
});
