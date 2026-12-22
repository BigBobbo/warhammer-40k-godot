import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAiMemory, memoryFromJSON, memoryToJSON, memo, restorePlanningState, snapshotPlanningState, configure, resetOnLoad,
} from '../src/memory.ts';
import { aiRandf, setAiSeed, withSuggestRng } from '../src/rng.ts';
import { loadPlayerProfile } from '../src/params.ts';

test('memory JSON round trip keeps Maps (order, numeric keys), Infinity and the RNG state', () => {
  const m = createAiMemory();
  m.caches.phasePlan.set(2, { a: 1 });
  m.caches.phasePlan.set(1, { b: 2 });
  m.caches.fightAttackRetryCount.set('10', 1);
  m.caches.fightAttackRetryCount.set('9', 2);
  m.persist.moveWaypointCapPx = Infinity;
  setAiSeed(m, 1001);
  aiRandf(m);
  const text = JSON.stringify(memoryToJSON(m));
  const back = memoryFromJSON(JSON.parse(text));
  assert.deepEqual([...back.caches.phasePlan.keys()], [2, 1]);
  assert.deepEqual([...back.caches.fightAttackRetryCount.keys()], ['10', '9']);
  assert.equal(back.persist.moveWaypointCapPx, Infinity);
  assert.equal(aiRandf(back), aiRandf(m));
  assert.equal(back.rng.seeded, true);
});

test('suggest preview: a seeded live stream is copied, never advanced', () => {
  const m = createAiMemory();
  setAiSeed(m, 7);
  const ref = createAiMemory();
  setAiSeed(ref, 7);
  const preview = withSuggestRng(m, 3, 1, () => '{}', () => [aiRandf(m), aiRandf(m)]);
  assert.deepEqual(preview, [aiRandf(ref), aiRandf(ref)]);
  const ref2 = createAiMemory();
  setAiSeed(ref2, 7);
  assert.equal(aiRandf(m), aiRandf(ref2), 'live stream untouched by the preview');
});

test('planning snapshot/restore undoes what a preview decide() writes', () => {
  const m = createAiMemory();
  m.caches.phasePlan.set(1, { x: 1 });
  m.config.playerPlans.set(1, { plan: 'a' });
  const s = snapshotPlanningState(m);
  m.caches.phasePlan.get(1)!.x = 2;
  m.caches.phasePlan.set(2, {});
  m.config.playerPlans.set(2, { plan: 'b' });
  m.caches.currentPlayer = 2;
  restorePlanningState(m, s);
  assert.deepEqual([...m.caches.phasePlan], [[1, { x: 1 }]]);
  assert.deepEqual([...m.config.playerPlans], [[1, { plan: 'a' }]]);
  assert.equal(m.caches.currentPlayer, 0);
});

test('configure clears profiles and archetype; resetOnLoad keeps them (Godot ISS-032 behaviour)', () => {
  const m = createAiMemory();
  loadPlayerProfile(m, 1, { parameters: { X: 1 } });
  m.persist.armyArchetypeCache.set(1, { archetype: 2 });
  m.persist.armyArchetypeDetected = true;
  m.caches.focusFirePlanBuilt = true;
  resetOnLoad(m, [1, 2]);
  assert.equal(m.caches.focusFirePlanBuilt, false);
  assert.equal(m.config.playerProfiles.size, 1);
  assert.equal(m.persist.armyArchetypeDetected, true);
  assert.deepEqual([...m.driver.gamePerformance.keys()], [1, 2]);
  configure(m, [2]);
  assert.equal(m.config.playerProfiles.size, 0);
  assert.equal(m.persist.armyArchetypeDetected, false);
  assert.deepEqual([...m.driver.gamePerformance.keys()], [2]);
});

test('memo: read-through, cleared when the state version changes', () => {
  const m = createAiMemory();
  let calls = 0;
  const f = () => ++calls;
  assert.equal(memo(m, 1, 't', 'k', f), 1);
  assert.equal(memo(m, 1, 't', 'k', f), 1);
  assert.equal(memo(m, 2, 't', 'k', f), 2);
});
