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
// unrecorded END_COMMAND, end-of-Command scoring, stratagem expiry); its
// MissionManager primary half (2.10, session Y1) is not, so these tests wire
// the diagnostic stand-in test/support/recorded-missions.ts (Godot's recorded
// manager state, never units or RNG). No entry writes are taken from the
// recording (assistUnportedEntry is not used).
//
// The exit: SHOOTING (2.13) has no handler, so the segment ends `exact_to_exit`;
// every engine write must equal Godot's and the only Godot writes the engine
// may miss are SHOOTING's own entry writes (flags.in_engagement).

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

/** SHOOTING's entry writes (unported 2.13): the only Godot exit writes the engine may not make. */
const shootingEnterWrite = (p: string): boolean => /^units\.[^.]+\.flags\.in_engagement$/.test(p);

function assertExactToExit(r: SegmentReport): void {
  const line = formatSegment(r);
  assert.equal(r.status, 'exact_to_exit', line);
  assert.equal(r.actionsReplayed, r.actions, line);
  assert.equal(r.exitPhase, Phase.SHOOTING, line);
  assert.deepEqual(r.exitCheck!.wrong, [], line);
  assert.deepEqual(r.exitCheck!.missing.filter((p) => !shootingEnterWrite(p)), [], line);
  assert.ok(r.exitCheck!.reproduced > 0, line);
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

test('without the 2.10 stand-in, every MOVEMENT entry stops in the COMMAND completion, naming item 2.10', () => {
  for (const file of CF) {
    for (const r of replaySegments(load(file), Phase.MOVEMENT, { ...UI, assistUnportedEntry: true })) {
      // COMMAND has a handler, so the entry assist does not apply: the engine completes COMMAND itself.
      assert.equal(r.stop?.reason, 'unported_rule', formatSegment(r));
      assert.match(r.stop!.detail, /2\.10 secondary \/ primary missions \(session Y1\)\): MissionManager\./, formatSegment(r));
      assert.equal(r.actionsReplayed, 0);
    }
  }
});

test('the unrecorded phase-ending actions and the movement_phase_end AI decisions are replayed', () => {
  const source = load(CF[0]);
  const reps = replaySegments(source, Phase.MOVEMENT, recordedMissions(source).options(UI));
  // FIRE OVERWATCH (15.08) was used at the end of these movement phases (bundle ai_window_decisions).
  const used = (source.aiWindowDecisions ?? []).filter((d) => d.window_id === 'movement_phase_end' && d.decision?.use);
  assert.ok(used.length > 0, 'the game used FIRE OVERWATCH');
  for (const r of reps) assert.match(r.stop!.detail, /unrecorded (END_MOVEMENT|PLACE_RAPID_INGRESS_REINFORCEMENT|DECLINE_RAPID_INGRESS)/, formatSegment(r));
});
