// rebuildLeavingPhaseState re-enters the leaving phase from Godot's state after
// its entry step. That state already holds Godot's answers to the entry's own
// windows (g28 step 713: U_PROSECUTORS_A cus11e_katah_kaptaris=true,
// cus11e_readied=false from fight_phase_start; g44 step 497: Sword of the Throne's
// cus11e_ab_mark), so the re-entry used to offer another set and stop (Z3). The
// entry step's writes the engine's entry makes again are now reverted to Godot's
// state before the step first. Pinned on the astartes (exporter 2.1.0) bundles:
// the FIGHT members are rebuilt for these SCORING entries and the segments are
// exact; the sim's call (no state before L passed) rebuilds the same members.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../src/state/index.ts';
import { toReplaySource } from '../src/replay/source.ts';
import type { ReplaySource } from '../src/replay/source.ts';
import { formatSegment, rebuildLeavingPhaseState, replaySegments, segmentContext } from '../src/replay/segments.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { State } from '../src/core/registry.ts';
import type { ReplayStep } from '../src/replay/source.ts';
import { stateHash } from '../src/replay/replayer.ts';
import { Phase } from '../src/state/schema.ts';

const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
const applyRecorded = (st: State, step: ReplayStep): void => { for (const b of step.batches ?? []) applyChanges(st, b.changes); };
const load = (f: string): ReplaySource => toReplaySource(parseGodotJson(gunzipSync(readFileSync(new URL(f, DIR))).toString('utf8')) as never, f);
/** SCORING segments whose FIGHT entry answered a window (stopped before the revert). */
const CASES: { file: string; segments: number[] }[] = [
  { file: 'g28_wvc_disruption_vs_purge_the_foe_1_4028.json.gz', segments: [4, 6, 7] },
  { file: 'g36_wvc_take_and_hold_vs_reconnaissance_2_4036.json.gz', segments: [3, 7] },
  { file: 'g44_wvc_priority_assets_vs_reconnaissance_2_4044.json.gz', segments: [9] },
];

for (const { file, segments } of CASES) {
  test(`${file.slice(0, 3)} SCORING ${segments.join(', ')}: FIGHT members rebuilt past the entry's window answers, segments exact`, () => {
    const src = load(file);
    assert.equal(src.recordsPhaseCompletions, true);
    const reps = replaySegments(src, Phase.SCORING, { ctxFor: segmentContext, beforeAction: (s) => applyTokenLoadoutStamping(s) });
    for (const i of segments) {
      const r = reps[i];
      assert.equal(r.entry.fromPhase, Phase.FIGHT, formatSegment(r));
      assert.equal(r.leavingLocal, 'rebuilt', `${formatSegment(r)}: ${JSON.stringify(r.leavingLocalStop)}`);
      assert.equal(r.status, 'exact', formatSegment(r));
    }
  });
}

test('g28 SCORING 4: the sim\'s call (no state before L) rebuilds the same FIGHT members as the segment replay\'s', () => {
  const src = load(CASES[0].file);
  const r = replaySegments(src, Phase.SCORING, { ctxFor: segmentContext, beforeAction: (s) => applyTokenLoadoutStamping(s) })[4];
  const e = r.entry.enterStep;
  let L = e - 1;
  while (src.steps[L].kind !== 'phase') L--;
  assert.equal(Number(src.steps[L].phase), Phase.FIGHT);
  const beforeL = cloneValue(src.initialState);
  for (let k = 0; k < L; k++) applyRecorded(beforeL, src.steps[k]);
  assert.equal(stateHash(beforeL), src.steps[L - 1].hashAfter);
  const afterL = cloneValue(beforeL);
  applyRecorded(afterL, src.steps[L]);
  assert.equal(stateHash(afterL), src.steps[L].hashAfter);
  const viaSim = rebuildLeavingPhaseState(src, L, e - 1, afterL);
  const viaSeg = rebuildLeavingPhaseState(src, L, e - 1, afterL, {}, beforeL);
  assert.equal(viaSim.stop, null, JSON.stringify(viaSim.stop));
  assert.notEqual(viaSim.phaseState, null);
  assert.deepEqual(viaSim.phaseState, viaSeg.phaseState);
});
