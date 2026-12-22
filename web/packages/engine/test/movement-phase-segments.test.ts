// Checklist 2.12 exit oracle: every MOVEMENT segment of the 4 codex-free games
// replayed through the engine from Godot's own state at its entry
// (src/replay/segments.ts), every action, every hash point (state + extended
// hash + RNG counter), the AI window decisions from the bundle (FIRE
// OVERWATCH at movement_phase_end, snap shooting through src/attack), the
// unrecorded phase-ending action (END_MOVEMENT / the AI's rapid-ingress
// placement) inferred, and the exit into SHOOTING checked write by write.
//
// The entry: Godot enters MOVEMENT by completing COMMAND. The Command phase
// (2.11, session Y2) is ported, so the engine runs that completion itself (the
// unrecorded END_COMMAND, end-of-Command scoring with the real 11e primary half
// (2.10, session Y1), stratagem expiry). No entry writes are taken from the
// recording (assistUnportedEntry is not used); recorded-missions.ts only
// supplies the Phase 4 AI when-drawn answers.
//
// The exit: SHOOTING (2.13, session Y4) has a handler, so the engine enters it
// and the segment's exit step (the SHOOTING entry, with its own writes such as
// flags.in_engagement) is checked hash for hash: every segment is `exact`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import type { ReplaySource, SegmentOptions, SegmentReport } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { recordedMissions } from './support/recorded-missions.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const load = (f: string): ReplaySource => fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);
const UI: SegmentOptions = { beforeAction: (s) => void applyTokenLoadoutStamping(s) };

function assertExactToExit(r: SegmentReport): void {
  const line = formatSegment(r);
  assert.equal(r.status, 'exact', line);
  assert.equal(r.actionsReplayed, r.actions, line);
  assert.equal(r.exitPhase, Phase.SHOOTING, line);
  assert.ok(r.phaseChangesMatched > 0, line);
}

test('the codex-free games are in the corpus', () => {
  assert.equal(CF.length, 4, CF.join());
});

for (const file of CF) {
  test(`every MOVEMENT segment of ${file} is exact up to SHOOTING (COMMAND completed by the engine)`, () => {
    const source = load(file);
    const reps = replaySegments(source, Phase.MOVEMENT, recordedMissions(source).options(UI));
    assert.equal(reps.length, 10);
    let actions = 0;
    for (const r of reps) {
      assertExactToExit(r);
      actions += r.actions;
      assert.equal(r.entry.fromPhase, Phase.COMMAND);
      assert.equal(r.assistedEntry, undefined, `${formatSegment(r)}: no entry write is taken from the recording`);
    }
    assert.ok(actions > 300, `${actions} movement actions`);
  });
}

test('with no stand-in at all (real 2.10 missions, no ctx.services), every MOVEMENT segment is exact up to SHOOTING', () => {
  for (const file of CF) {
    const reps = replaySegments(load(file), Phase.MOVEMENT, { ...UI, assistUnportedEntry: true });
    assert.equal(reps.length, 10);
    // COMMAND has a handler, so the entry assist does not apply: the engine completes COMMAND itself.
    for (const r of reps) assertExactToExit(r);
  }
});

test('the unrecorded phase-ending actions and the movement_phase_end AI decisions are replayed', () => {
  // The exporter 2.0.0 recording (test/fixtures/replay-legacy-2.0/): the phase-ending actions are unrecorded there.
  const source = fromBundle(readReplayFile(fileURLToPath(new URL(CF[0], new URL('./fixtures/replay-legacy-2.0/', import.meta.url)))) as Obj, CF[0]);
  assert.equal(source.recordsPhaseCompletions, undefined);
  const reps = replaySegments(source, Phase.MOVEMENT, recordedMissions(source).options(UI));
  // FIRE OVERWATCH (15.08) was used at the end of these movement phases (bundle ai_window_decisions).
  const used = (source.aiWindowDecisions ?? []).filter((d) => d.window_id === 'movement_phase_end' && d.decision?.use);
  assert.ok(used.length > 0, 'the game used FIRE OVERWATCH');
  // Every segment ends with the unrecorded END_MOVEMENT (or rapid-ingress step) the engine infers, and enters SHOOTING exactly.
  for (const r of reps) {
    assert.equal(r.status, 'exact', formatSegment(r));
    assert.ok((r.inferredActions ?? 0) >= 1, formatSegment(r));
  }
});

test('exporter 2.1.0: the recorded phase-ending actions and the movement_phase_end AI decisions are replayed, nothing inferred', () => {
  const source = load(CF[0]);
  assert.equal(source.recordsPhaseCompletions, true);
  const reps = replaySegments(source, Phase.MOVEMENT, recordedMissions(source).options(UI));
  const used = (source.aiWindowDecisions ?? []).filter((d) => d.window_id === 'movement_phase_end' && d.decision?.use);
  assert.ok(used.length > 0, 'the game used FIRE OVERWATCH');
  for (const r of reps) {
    assert.equal(r.status, 'exact', formatSegment(r));
    assert.equal(r.inferredActions ?? 0, 0, formatSegment(r));
    // The MOVEMENT-completing action is a recorded step of the segment, replayed through its hash point.
    assert.ok(source.steps.slice(r.entry.enterStep, (r.exitStep ?? source.steps.length - 1) + 2).some((st) => st.phaseCompleting === true && st.processedInPhase === Phase.MOVEMENT), formatSegment(r));
  }
});

// g16 SHOOTING#2 / g24 SHOOTING#3: a recorded END_MOVEMENT whose movement_phase_end FIRE OVERWATCH
// Godot answered after its hash point. The Movement members must be rebuilt (re-entering MOVEMENT
// from Godot's state after its entry step, with the COMMAND-exit window decisions skipped: they
// were answered before the members' stretch, by a COMMAND exit startPhase does not run), so the
// entry resumes the open window instead of sending END_MOVEMENT again.
for (const [file, seg] of [['g16_ovc_disruption_vs_disruption_3_4016.json.gz', 2], ['g24_ovc_take_and_hold_vs_priority_assets_3_4024.json.gz', 3]] as const) {
  test(`${file} SHOOTING#${seg}: the Movement members are rebuilt for the entry (movement_phase_end overwatch after a recorded END_MOVEMENT)`, () => {
    const r = replaySegments(load(file), Phase.SHOOTING, UI)[seg];
    assert.equal(r.entry.fromPhase, Phase.MOVEMENT, formatSegment(r));
    assert.equal(r.leavingLocal, 'rebuilt', `${formatSegment(r)}: ${JSON.stringify(r.leavingLocalStop)}`);
    // Without a SHOOTING handler on this branch the entry stops there, not in MOVEMENT.
    if (r.stop !== null) assert.equal(r.stop.reason, 'no_handler', formatSegment(r));
  });
}
test('exporter 2.1.0: the recorded phase-ending actions and the movement_phase_end AI decisions are replayed, nothing inferred', () => {
  const source = load(CF[0]);
  assert.equal(source.recordsPhaseCompletions, true);
  const reps = replaySegments(source, Phase.MOVEMENT, recordedMissions(source).options(UI));
  const used = (source.aiWindowDecisions ?? []).filter((d) => d.window_id === 'movement_phase_end' && d.decision?.use);
  assert.ok(used.length > 0, 'the game used FIRE OVERWATCH');
  for (const r of reps) {
    assert.equal(r.status, 'exact', formatSegment(r));
    assert.equal(r.inferredActions ?? 0, 0, formatSegment(r));
    // The MOVEMENT-completing action is a recorded step of the segment, replayed through its hash point.
    assert.ok(source.steps.slice(r.entry.enterStep, (r.exitStep ?? source.steps.length - 1) + 2).some((st) => st.phaseCompleting === true && st.processedInPhase === Phase.MOVEMENT), formatSegment(r));
  }
});
