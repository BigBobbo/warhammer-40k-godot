// check_all_objectives runs with the epoch caches on even inside the pipeline
// (core/epoch.ts withEpochCaches): it is read-only (it returns its changes /
// events, the caller applies them), so the per-epoch caches its model_oc /
// oc_bonus hooks consult (codex/astartes holderIds, ...) are exact there.
// Guard, on every Space Marines game (replay-astartes) every STRIDE positions,
// with the walked state tracked and inside a pipeline call:
//   - the codex hooks see a cache-enabled (tracked) state during the check;
//   - the result equals the check on an untracked copy (no cache);
//   - the cache scope is closed: the epoch is bumped on entry and on exit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { enterPipeline, exitPipeline, isTrackedState, stateEpoch, trackState } from '../src/core/epoch.ts';
import { checkAllObjectives } from '../src/missions/control.ts';
import type { EngineContext } from '../src/core/registry.ts';
import { readFixture, walkBundle } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { phaseCtx } from './support/sm11e.ts';

const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
const SM_GAMES = readdirSync(DIR).filter((f) => { const m = /^g\d+_([a-z])v([a-z])_/.exec(f); return m !== null && (m[1] === 'm' || m[2] === 'm'); }).sort();
const STRIDE = 5;

/** ctx whose codex.sum records whether each oc_bonus call saw a cache-enabled state. */
function observed(ctx: EngineContext, seen: boolean[]): EngineContext {
  const codex = new Proxy(ctx.codex, {
    get(t, k) {
      const v = (t as unknown as Obj)[k as string];
      if (k === 'sum') return (name: string, env: { state: unknown }, ...a: unknown[]) => {
        if (name === 'oc_bonus') seen.push(isTrackedState(env.state));
        return v.call(t, name, env, ...a);
      };
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  return { ...ctx, codex } as EngineContext;
}

for (const file of SM_GAMES) {
  test(`check_all_objectives with epoch caches inside the pipeline: ${file} answers like an uncached copy`, () => {
    const b = readFixture(new URL(file, DIR));
    const base = phaseCtx();
    let positions = 0;
    const seen: boolean[] = [];
    const ctx = observed(base, seen);
    const bad: string[] = [];
    walkBundle(b, (at, s) => {
      trackState(s);
      if ((at.actions + at.events) % STRIDE !== 0) return;
      positions++;
      const copy = structuredClone(s);
      const want = checkAllObjectives(copy, base, { phaseEnd: true });
      enterPipeline(s);
      const e0 = stateEpoch(s);
      let got;
      try {
        assert.equal(isTrackedState(s), false, 'inside the pipeline the caches are off');
        got = checkAllObjectives(s, ctx, { phaseEnd: true });
        assert.equal(isTrackedState(s), false, 'and off again after the check');
      } finally {
        exitPipeline(s);
      }
      assert.equal(stateEpoch(s), e0 + 3, 'epoch bumped on the check entry and exit (+ the pipeline exit)');
      if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${file}@${at.actions}:${at.events}`);
    });
    assert.deepEqual(bad.slice(0, 8), [], `${bad.length} positions differ`);
    assert.ok(positions > 50, `${positions} positions`);
    assert.ok(seen.length > 0 && seen.every((x) => x), `oc_bonus saw cache-enabled states: ${seen.filter((x) => x).length}/${seen.length}`);
  });
}
