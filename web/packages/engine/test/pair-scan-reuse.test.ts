// rules/visibility.ts pair scans reused across epochs (SharedScan: keyed on the terrain and both
// units' model geometry, reused only when every target-side hidden input the scan read reads the
// same). At every cf SHOOTING hash point, for every (actor, target) unit pair of opposing players
// and a spread of ranges, the cached verdict on the replayed (tracked) state, whose scans the
// replay's own visibility queries filled in earlier epochs, must equal the uncached one (an
// untracked clone: no scan). The same with every target's hidden inputs flipped on a tracked
// clone of the state (the reuse must be refused, never answer with stale inputs).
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
import { cloneValue, isTrackedState, withEpochCaches } from '../src/core/index.ts';
import type { EngineContext } from '../src/core/registry.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { checkTargetVisibilityCore, pairScanCounts } from '../src/rules/visibility.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const load = (f: string): ReplaySource => fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);
const UI: SegmentOptions = { beforeAction: (s) => void applyTokenLoadoutStamping(s) };
const RANGES = [3, 8, 12, 18, 24, 30, 36, 48, 72];

test('cross-epoch pair scans: cached verdicts == uncached at every cf SHOOTING hash point (as replayed, and with hidden inputs changed)', () => {
  const before = pairScanCounts();
  let points = 0;
  let answers = 0;
  let visible = 0;
  let flipped = 0;
  for (const file of CF) {
    const source = load(file);
    let ctx: EngineContext | null = null;
    const opts = recordedMissions(source).options({
      ...UI,
      atHashPoint: (s: Obj) => {
        if (ctx === null || Number(s.meta?.phase) !== Phase.SHOOTING) return;
        points++;
        const deps = shootingFor(ctx, s, null).targeting;
        const plain = cloneValue(s);
        const units = s.units ?? {};
        const ids = Object.keys(units);
        withEpochCaches(s, () => {
          assert.ok(isTrackedState(s), 'the replayed state is tracked');
          for (const a of ids) {
            for (const t of ids) {
              if (units[a].owner === units[t].owner) continue;
              for (const r of RANGES) {
                const got = checkTargetVisibilityCore(units[a], units[t], r, false, 'w', s, deps).visible;
                const want = checkTargetVisibilityCore(plain.units[a], plain.units[t], r, false, 'w', plain, deps).visible;
                assert.equal(got, want, `${file}: ${a} -> ${t} at ${r}"`);
                answers++;
                if (want) visible++;
              }
            }
          }
        });
        // Every 8th point: the targets' hidden inputs changed (shot_recently flipped) on the live
        // state for one read-only region, then restored (a write would bump the epoch anyway).
        if (points % 8 !== 0) return;
        const saved = ids.map((id) => units[id].flags);
        for (const id of ids) units[id].flags = { ...(units[id].flags ?? {}), shot_recently: !(units[id].flags?.shot_recently ?? false) };
        const plain2 = cloneValue(s);
        try {
          withEpochCaches(s, () => {
            for (const a of ids) {
              for (const t of ids) {
                if (units[a].owner === units[t].owner) continue;
                for (const r of [12, 24, 48]) {
                  const got = checkTargetVisibilityCore(units[a], units[t], r, false, 'w', s, deps).visible;
                  const want = checkTargetVisibilityCore(plain2.units[a], plain2.units[t], r, false, 'w', plain2, deps).visible;
                  assert.equal(got, want, `${file} (hidden inputs flipped): ${a} -> ${t} at ${r}"`);
                  flipped++;
                }
              }
            }
          });
        } finally {
          ids.forEach((id, k) => {
            units[id].flags = saved[k];
          });
        }
      },
    });
    const ctxFor = opts.ctxFor!;
    replaySegments(source, Phase.SHOOTING, { ...opts, ctxFor: (src, entry) => (ctx = ctxFor(src, entry)) });
  }
  const after = pairScanCounts();
  const reused = after.reused - before.reused;
  const refused = after.rejected - before.rejected;
  console.log(`hash points ${points}; answers ${answers} (${visible} visible); flipped-input answers ${flipped}; scans built ${after.builds - before.builds}, reused ${reused}, reuse refused ${refused}`);
  assert.ok(points > 100, `${points} hash points`);
  assert.ok(visible > answers * 0.05 && visible < answers * 0.95, `${visible}/${answers} visible`);
  assert.ok(reused > 1000, `${reused} cross-epoch reuses checked`);
  assert.ok(refused > 0, `${refused} reuses refused (changed hidden inputs)`);
});
