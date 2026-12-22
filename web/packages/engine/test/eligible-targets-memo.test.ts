// ShootingPhase.hasEligibleTargets memo (rules/targeting-memo-cache.ts memoHasEligibleTargets):
// answers kept per (tracked state, epoch, ctx, unit). It must be bit-identical to a fresh
// computation — the same answer AND the same lazy loadout stamps left in the state — and must
// start afresh on any applied batch (epoch bump). Untracked states are never cached.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { fromBundle, replaySegments } from '../src/replay/index.ts';
import type { ReplaySource, SegmentOptions } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { recordedMissions } from './support/recorded-missions.ts';
import { applyChanges, bumpStateEpoch, cloneValue, isTrackedState, trackState, withEpochCaches } from '../src/core/index.ts';
import type { EngineContext } from '../src/core/registry.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { availableActions } from '../src/phases/shooting/queries.ts';
import { memoHasEligibleTargets } from '../src/rules/targeting-memo-cache.ts';

type Obj = { [key: string]: any };

test('memoHasEligibleTargets: one compute per (tracked state, epoch, ctx, unit); a bump starts afresh; untracked never cached', () => {
  let calls = 0;
  const compute = (v: boolean) => () => {
    calls++;
    return v;
  };
  const ctxA = {};
  const ctxB = {};
  const s: Obj = { units: {} };
  // Untracked: every call computes.
  assert.equal(memoHasEligibleTargets(s, ctxA, 'U1', compute(true)), true);
  assert.equal(memoHasEligibleTargets(s, ctxA, 'U1', compute(false)), false);
  assert.equal(calls, 2);
  trackState(s);
  calls = 0;
  assert.equal(memoHasEligibleTargets(s, ctxA, 'U1', compute(true)), true);
  assert.equal(memoHasEligibleTargets(s, ctxA, 'U1', compute(false)), true, 'hit: the first answer');
  assert.equal(calls, 1);
  // Per unit and per ctx.
  assert.equal(memoHasEligibleTargets(s, ctxA, 'U2', compute(false)), false);
  assert.equal(memoHasEligibleTargets(s, ctxB, 'U1', compute(false)), false);
  assert.equal(calls, 3);
  // Any applied batch bumps the epoch: recomputed.
  applyChanges(s, [{ op: 'set', path: 'units.U1', value: { id: 'U1' } }] as never);
  assert.equal(memoHasEligibleTargets(s, ctxA, 'U1', compute(false)), false);
  assert.equal(calls, 4);
  bumpStateEpoch(s);
  assert.equal(memoHasEligibleTargets(s, ctxA, 'U1', compute(true)), true);
  assert.equal(calls, 5);
  // An empty batch is no change: still a hit.
  applyChanges(s, []);
  assert.equal(memoHasEligibleTargets(s, ctxA, 'U1', compute(false)), true);
  assert.equal(calls, 5);
});

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const load = (f: string): ReplaySource => fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);
const UI: SegmentOptions = { beforeAction: (s) => void applyTokenLoadoutStamping(s) };

test('bit-identical: at every cf SHOOTING hash point the memoised answers and stamps equal fresh computations, and repeated get_available_actions hit the memo', () => {
  let points = 0;
  let units = 0;
  let disagreeWithMemo = 0;
  for (const file of CF) {
    const source = load(file);
    let ctx: EngineContext | null = null;
    const opts = recordedMissions(source).options({
      ...UI,
      atHashPoint: (s: Obj) => {
        if (ctx === null || Number(s.meta?.phase) !== Phase.SHOOTING) return;
        // A hash point is inside the pipeline, where caches are off (core/epoch.ts); this read-only
        // check runs as a declared read-only region (withEpochCaches), where a tracked state answers true.
        assert.ok(withEpochCaches(s, () => isTrackedState(s)), 'the replayed state is tracked (the pipeline ran on it)');
        // Fresh: an untracked clone (never cached). Memo: a tracked clone, asked twice.
        const fresh = cloneValue(s);
        const memo = cloneValue(s);
        trackState(memo);
        const pFresh = shootingFor(ctx, fresh, null);
        const pMemo = shootingFor(ctx, memo, null);
        for (const unitId of Object.keys(s.units ?? {})) {
          const a = pFresh.hasEligibleTargets(unitId);
          // The phase no longer memoises (0 hits in played games); the memo is filled here with its answer.
          const b = memoHasEligibleTargets(memo, ctx, unitId, () => pMemo.hasEligibleTargets(unitId));
          let hit = 0;
          const c = memoHasEligibleTargets(memo, ctx, unitId, () => {
            hit++;
            return !b;
          });
          assert.equal(b, a, `${file}: ${unitId} memo = fresh`);
          assert.equal(c, b, `${file}: ${unitId} second ask answers from the memo`);
          if (hit !== 0) disagreeWithMemo++;
          units++;
        }
        assert.deepEqual(memo, fresh, `${file}: the memoised calls leave the same loadout stamps as fresh ones`);
        // get_available_actions twice on the tracked state (the second all from the memo) = once on an untracked one.
        const s1 = cloneValue(s);
        trackState(s1);
        const first = availableActions(shootingFor(ctx, s1, null));
        const second = availableActions(shootingFor(ctx, s1, null));
        const s2 = cloneValue(s);
        const plain = availableActions(shootingFor(ctx, s2, null));
        assert.deepEqual(first, plain, `${file}: availableActions with the memo = without`);
        assert.deepEqual(second, plain, `${file}: availableActions from the memo = without`);
        assert.deepEqual(s1, s2, `${file}: same state writes with and without the memo`);
        points++;
      },
    });
    const ctxFor = opts.ctxFor!;
    replaySegments(source, Phase.SHOOTING, { ...opts, ctxFor: (src, entry) => (ctx = ctxFor(src, entry)) });
  }
  assert.ok(points > 100, `${points} hash points`);
  assert.ok(units > 1000, `${units} unit answers`);
  assert.equal(disagreeWithMemo, 0, 'every second ask was a memo hit');
});
