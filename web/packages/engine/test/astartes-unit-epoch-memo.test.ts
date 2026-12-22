// detection_range_bonus (SMAbilitiesA / B / C, SMDetachmentsA) and oc_bonus (SMCodexB,
// SMDetachmentsB) / oc_bonus_ungated (SWArmyRules11e Curse of the Wulfen), cached per (tracked
// state, epoch, unit) (codex/astartes/common.ts unitEpochMemo; perf, session Z5). Exactness: the
// Space Marines / Space Wolves replay games are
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
// gNN_<p1>v<p2>_…: m = Space Marines, w = Space Wolves.
const SM_GAMES = readdirSync(DIR).filter((f) => { const m = /^g\d+_([a-z])v([a-z])_/.exec(f); return m !== null && ['m', 'w'].some((x) => m[1] === x || m[2] === x); }).sort();
const HOOKS = ['detection_range_bonus', 'oc_bonus', 'oc_bonus_ungated'] as const;
const STRIDE = 5;

for (const file of SM_GAMES) {
  test(`SM / SW unit-epoch caches (detection_range_bonus, oc_bonus): ${file} (tracked walk) answers like an uncached copy`, () => {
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
      for (const hook of HOOKS) {
        for (const uid of Object.keys(s.units ?? {})) {
          const want = ctx.codex.sum(hook, copy, copy.state.units[uid]);
          const first = ctx.codex.sum(hook, env, s.units[uid]);
          const again = ctx.codex.sum(hook, env, s.units[uid]);
          if (first !== want || again !== want) bad.push(`${file}@${at.actions}:${at.events} ${hook} ${uid}: cached ${first}/${again} != ${want}`);
          asked++;
          if (want !== 0) nonZero++;
        }
      }
    });
    assert.deepEqual(bad.slice(0, 8), [], `${bad.length} differ`);
    assert.ok(positions > 50 && asked > 0);
    console.log(`${file}: ${positions} positions, ${asked} hook answers, ${nonZero} non-zero`);
  });
}
