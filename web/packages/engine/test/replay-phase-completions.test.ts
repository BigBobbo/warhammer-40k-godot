// Exporter 2.1.0 (records_phase_completions): Godot's phase-completing actions
// (END_COMMAND, END_MOVEMENT, ... that complete their phase inside process_action,
// so PhaseManager never passed them on) are recorded steps. The replayer dispatches
// them at their real position and never infers them; 2.0.0 bundles keep the inference.
// Twin: cf_g06 recorded with exporter 2.0.0 (replay-legacy-2.0/, kept for this inference
// regression test) and with 2.1.0 (replay/, the default corpus): same game, same Godot game code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../src/state/index.ts';
import { engineContextFor, fromBundle, replay } from '../src/replay/index.ts';
import type { ReplaySource } from '../src/replay/index.ts';
import { replayPhaseSegments, SEGMENT_PHASE_ORDER } from '../src/replay/segments.ts';
import type { SegmentReport } from '../src/replay/segments.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';

type Obj = { [key: string]: any };
const ID = 'cf_g06_cvc_priority_assets_vs_reconnaissance_1_4006';
const load = (url: URL): Obj => parseGodotJson(gunzipSync(readFileSync(url)).toString('utf8')) as Obj;
const OLD_B = load(new URL(`./fixtures/replay-legacy-2.0/${ID}.json.gz`, import.meta.url));
const NEW_B = load(new URL(`./fixtures/replay/${ID}.json.gz`, import.meta.url));
const OLD = fromBundle(OLD_B, `${ID} (2.0.0)`);
const NEW = fromBundle(NEW_B, `${ID} (2.1.0)`);
const beforeAction = (s: Obj): void => void applyTokenLoadoutStamping(s);

test('the 2.1.0 twin records the phase completions the 2.0.0 bundle lost', () => {
  assert.equal(OLD.recordsPhaseCompletions, undefined);
  assert.equal(NEW.recordsPhaseCompletions, true);
  assert.match(NEW_B.exporter_version, /^2\.1\./);
  const completing = NEW.steps.filter((s) => s.phaseCompleting === true);
  assert.ok(completing.length >= 40, `only ${completing.length} phase-completing actions`);
  assert.equal(NEW_B.stats.phase_completing_actions, completing.length);
  assert.equal(NEW_B.actions.length, OLD_B.actions.length + completing.length);
  assert.equal(NEW_B.final_state_hash, OLD_B.final_state_hash);
  for (const s of completing) {
    assert.equal(typeof s.processedInPhase, 'number');
    assert.notEqual(s.processedInPhase, s.phase, `step ${s.step}: a completing action is recorded after its phase was left`);
    assert.equal(NEW.steps[s.step - 1].kind, 'phase', `step ${s.step}: follows the phase step its completion entered`);
  }
  assert.deepEqual(NEW.unitOrder?.initial, Object.keys(NEW.initialState.units));
  assert.equal(NEW_B.final_snapshot.secondary_missions.rng.seed, String(NEW_B.seed.bench_seed));
  // secondary_missions.rng is a snapshot annotation, not diffed state: out of initialState.
  assert.equal(NEW.initialSecondaryRng?.seed, String(NEW_B.seed.bench_seed));
  assert.equal('rng' in NEW.initialState.secondary_missions, false);
});

test('recorded mode replays the 2.1.0 twin hash-exact', () => {
  const r = replay(NEW, { mode: 'recorded' });
  assert.equal(r.stop, null, JSON.stringify(r.stop));
  assert.equal(r.actionsReplayed, NEW_B.actions.length);
});

// Per segment: status and where it stopped (action indices shift by the inserted actions; the
// detail text names the completion as recorded vs inferred, so it is not compared).
const key = (r: SegmentReport): string => JSON.stringify([r.phase, r.segment, r.status, r.stop?.reason ?? null, r.stop?.phase ?? null, r.stop?.actionType ?? null]);
function segments(src: ReplaySource, assistUnportedEntry: boolean): SegmentReport[] {
  return [...replayPhaseSegments(src, SEGMENT_PHASE_ORDER, { beforeAction, assistUnportedEntry }).values()].flat();
}

/**
 * Per mode, the segments (Phase#segment) where 2.1.0 gets further than 2.0.0's inference. None since
 * Y3's f58beeef (canonical segments.ts, cp6 merge): rebuildLeavingPhaseState completes the previous phase
 * from Godot's state before the entry, so the 2.0.0 SCORING#2..6 entries (before: stopped on the inferred
 * completion) now get the 2.1.0 results too.
 */
const EXPECTED_2_1_BETTER: { [mode: string]: string[] } = {
  plain: [],
  assisted: [],
};

for (const assist of [false, true]) {
  test(`segment replay${assist ? ' (assisted entries)' : ''}: the 2.1.0 twin infers nothing and gets the 2.0.0 per-phase results`, (t) => {
    const o = segments(OLD, assist);
    const n = segments(NEW, assist);
    assert.equal(n.reduce((a, r) => a + (r.inferredActions ?? 0), 0), 0, 'nothing inferred from a bundle that records completions');
    // (b) the 2.0.0 bundle still needs (and gets) the inference
    assert.ok(o.reduce((a, r) => a + (r.inferredActions ?? 0), 0) > 0, 'the 2.0.0 bundle infers its completions');
    assert.equal(n.length, o.length);
    // Equal per segment, except where the 2.0.0 inference guessed wrong: there the old replay
    // never entered the segment's phase (it stopped on its inferred completion, in the phase
    // before), and the recorded completion now enters it.
    const better: string[] = [];
    n.forEach((nr, i) => {
      const or = o[i];
      if (key(nr) === key(or)) return;
      assert.ok(or.stop !== null && or.stop.phase !== or.phase && ['hash_mismatch', 'rejected'].includes(or.stop.reason), `segment ${or.phaseName}#${or.segment}: old ${key(or)} new ${key(nr)}`);
      assert.ok(nr.stop === null || nr.stop.phase === nr.phase, `segment ${nr.phaseName}#${nr.segment}: the recorded completion entered the phase (${key(nr)})`);
      better.push(`${nr.phaseName}#${nr.segment}`);
    });
    t.diagnostic(`segments where the 2.0.0 inference was wrong and 2.1.0 gets further: ${better.join(', ') || 'none'}`);
    // Exact, named: the segments where the two exporters' replays differ. Today each SCORING
    // segment from #2 on is entered by completing FIGHT with Godot's CONSOLIDATE: 2.0.0 infers
    // END_FIGHT there and stops on it in FIGHT; 2.1.0 dispatches the recorded CONSOLIDATE and
    // enters SCORING. When a phase port changes which segments differ, update this list (and say
    // why in the commit): a segment that newly differs must still pass the two checks above.
    assert.deepEqual(better, EXPECTED_2_1_BETTER[assist ? 'assisted' : 'plain'], 'segments where 2.1.0 differs from 2.0.0 (both modes pinned)');
  });
}

test('engine mode: the 2.1.0 twin stops where the 2.0.0 bundle does, with nothing inferred', () => {
  const run = (src: ReplaySource) => replay(src, { mode: 'engine', ctx: engineContextFor(src), beforeAction });
  const o = run(OLD);
  const n = run(NEW);
  assert.equal(n.inferredActions ?? 0, 0);
  assert.equal(n.stop?.reason, o.stop?.reason);
  assert.equal(n.stop?.phase, o.stop?.phase);
  assert.equal(n.phaseChangesMatched, o.phaseChangesMatched);
  // The same Godot actions, plus the recorded completions the 2.0.0 replay inferred, except the
  // last one when the engine stops in its cascade (no handler for the phase it enters): 2.0.0
  // counts that inference as dispatched, but the 2.1.0 hash point (after the transition) is
  // never reached.
  const inferred = o.inferredActions ?? 0;
  assert.ok(n.actionsReplayed >= o.actionsReplayed + inferred - (n.stop?.reason === 'no_handler' ? 1 : 0), `new ${n.actionsReplayed}, old ${o.actionsReplayed} + ${inferred} inferred`);
  assert.ok(n.actionsReplayed <= o.actionsReplayed + inferred, `new ${n.actionsReplayed}, old ${o.actionsReplayed} + ${inferred} inferred`);
});
