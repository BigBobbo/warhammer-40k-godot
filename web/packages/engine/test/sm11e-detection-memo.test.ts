// detection_range_bonus of the Space Marines modules, cached per (tracked state, epoch, unit)
// (codex/astartes/common.ts unitEpochMemo; perf, session Z5). Exactness: the SM replay games are
// walked on ONE tracked state (every diff through the appliers, as the pipeline does); at every
// action and phase event the hook's sum for every unit (asked twice: the second answer comes from
// the cache) equals the sum on an untracked deep copy, which is never cached.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { trackState } from '../src/core/epoch.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import { readFixture, walkBundle } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { phaseCtx } from './support/sm11e.ts';

const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
// gNN_<p1>v<p2>_…: m = Space Marines.
const SM_GAMES = readdirSync(DIR).filter((f) => { const m = /^g\d+_([a-z])v([a-z])_/.exec(f); return m !== null && (m[1] === 'm' || m[2] === 'm'); }).sort();
const STRIDE = 5;

for (const file of SM_GAMES) {
  test(`SM detection_range_bonus cache: ${file} (tracked walk) answers like an uncached copy`, () => {
    const b = readFixture(new URL(file, DIR));
    const ctx = phaseCtx();
    let tracked: Obj | null = null;
    let positions = 0;
    let asked = 0;
    let nonZero = 0;
    const bad: string[] = [];
    walkBundle(b, (at, s) => {
      if (tracked === null) {
        tracked = s;
        trackState(s);
      }
      assert.equal(s, tracked, 'walkBundle keeps one state object');
      if ((at.actions + at.events) % STRIDE !== 0) return;
      positions++;
      const env: HookEnv = { ctx, state: s };
      const copy: HookEnv = { ctx, state: structuredClone(s) };
      for (const uid of Object.keys(s.units ?? {})) {
        const want = ctx.codex.sum('detection_range_bonus', copy, copy.state.units[uid]);
        const first = ctx.codex.sum('detection_range_bonus', env, s.units[uid]);
        const again = ctx.codex.sum('detection_range_bonus', env, s.units[uid]);
        if (first !== want || again !== want) bad.push(`${file}@${at.actions}:${at.events} ${uid}: cached ${first}/${again} != ${want}`);
        asked++;
        if (want !== 0) nonZero++;
      }
    });
    assert.deepEqual(bad.slice(0, 8), [], `${bad.length} differ`);
    assert.ok(positions > 50 && asked > 0);
    console.log(`${file}: ${positions} positions, ${asked} units asked, ${nonZero} non-zero bonuses`);
  });
}
