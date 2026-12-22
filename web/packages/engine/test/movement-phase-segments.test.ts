// Checklist 2.12 exit oracle: every MOVEMENT segment of the 4 codex-free games
// replayed through the engine from Godot's own state at its entry
// (src/replay/segments.ts), every action, every hash point (state + extended
// hash + RNG counter), the AI window decisions from the bundle (FIRE
// OVERWATCH at movement_phase_end, snap shooting through src/attack), the
// unrecorded phase-ending action (END_MOVEMENT / the AI's rapid-ingress
// placement) inferred, and the exit into SHOOTING checked write by write.
//
// Until the neighbours land, two pieces are not the movement port's:
//   * the entry: Godot enters MOVEMENT by completing COMMAND, whose exit writes
//     (end-of-Command scoring, stratagem expiry) need the Command phase (2.11).
//     From battle round 2 on, those writes are taken from the recording
//     (assistUnportedEntry) and counted; round 1's entry has none.
//   * the exit: SHOOTING (2.13) has no handler, so the segment ends `exact_to_exit`;
//     every engine write must equal Godot's and the only Godot writes the engine
//     may miss are SHOOTING's own entry writes (flags.in_engagement).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import type { ReplaySource, SegmentOptions, SegmentReport } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';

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
  test(`every MOVEMENT segment of ${file} is exact up to SHOOTING (COMMAND exit assisted)`, () => {
    const source = load(file);
    const reps = replaySegments(source, Phase.MOVEMENT, { ...UI, assistUnportedEntry: true });
    assert.equal(reps.length, 10);
    let actions = 0;
    for (const r of reps) {
      assertExactToExit(r);
      actions += r.actions;
      assert.equal(r.entry.fromPhase, Phase.COMMAND);
      // Only COMMAND's own exit writes are assisted (scoring / players / stratagem expiry), never units.
      for (const p of r.entryAssisted ?? []) assert.match(p, /^(mission_manager|players|stratagem_manager|secondary_missions)\./, `${formatSegment(r)}: ${p}`);
      // round 1 has no end-of-Command scoring: at most a mission-manager flag (relic set-up prompt)
      if (r.battleRound === 1) for (const p of r.entryAssisted ?? []) assert.match(p, /^mission_manager\./, formatSegment(r));
    }
    assert.ok(actions > 300, `${actions} movement actions`);
  });
}

test('without any assist, every MOVEMENT segment whose COMMAND exit has no writes is exact up to SHOOTING', () => {
  let exact = 0;
  for (const file of CF) {
    for (const r of replaySegments(load(file), Phase.MOVEMENT, UI)) {
      if (r.status === 'exact_to_exit') {
        assertExactToExit(r);
        exact++;
      } else {
        // the only other outcome: the entry needs the unported COMMAND exit
        assert.equal(r.stop?.reason, 'hash_mismatch', formatSegment(r));
        assert.match(r.stop!.detail, /after entering MOVEMENT/, formatSegment(r));
        assert.equal(r.actionsReplayed, 0);
      }
    }
  }
  assert.ok(exact >= 18, `${exact}/40 exact without assists`);
});

test('the unrecorded phase-ending actions and the movement_phase_end AI decisions are replayed', () => {
  const source = load(CF[0]);
  const reps = replaySegments(source, Phase.MOVEMENT, { ...UI, assistUnportedEntry: true });
  // FIRE OVERWATCH (15.08) was used at the end of these movement phases (bundle ai_window_decisions).
  const used = (source.aiWindowDecisions ?? []).filter((d) => d.window_id === 'movement_phase_end' && d.decision?.use);
  assert.ok(used.length > 0, 'the game used FIRE OVERWATCH');
  for (const r of reps) assert.match(r.stop!.detail, /unrecorded (END_MOVEMENT|PLACE_RAPID_INGRESS_REINFORCEMENT|DECLINE_RAPID_INGRESS)/, formatSegment(r));
});
