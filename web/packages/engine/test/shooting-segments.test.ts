// Checklist 2.13 exit oracle: per-phase SEGMENT replay of SHOOTING in the four
// codex-free games (src/replay/segments.ts), every hash point (state hash,
// extended hash, test-seed RNG counter) of every action checked.
//
//   * entryFrom 'after': each segment starts from Godot's own state AFTER the
//     MOVEMENT -> SHOOTING transition (the engine has no MOVEMENT exit yet,
//     session Y3) and re-enters SHOOTING on it (its one construction draw,
//     `var _rng = RulesEngine.make_rng()`, put back): all 40 segments are
//     exact through every action up to the exit into CHARGE, whose entry is
//     not ported (session Y5); the exit check finds no wrong write.
//   * entryFrom 'complete' (the harness default): the entry needs MOVEMENT's
//     exit (Fire Overwatch at movement_phase_end, StratagemManager expiry...);
//     the segments whose movement exit wrote nothing the engine lacks are
//     exact to the exit. This count can only grow as Y3 lands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import type { ReplaySource, SegmentOptions } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const load = (f: string): ReplaySource => fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);
const UI: SegmentOptions = { beforeAction: (s) => void applyTokenLoadoutStamping(s) };

test('four codex-free games', () => assert.equal(CF.length, 4));

let completeExact = 0;
for (const file of CF) {
  test(`SHOOTING segments of ${file}: every action exact up to the (unported) CHARGE entry`, () => {
    const source = load(file);
    const after = replaySegments(source, Phase.SHOOTING, { ...UI, entryFrom: 'after', entryDraws: 1 });
    assert.equal(after.length, 10);
    for (const r of after) {
      assert.equal(r.status, 'exact_to_exit', formatSegment(r));
      assert.equal(r.actionsReplayed, r.actions, formatSegment(r));
      assert.deepEqual(r.exitCheck?.wrong ?? [], [], formatSegment(r));
      assert.equal(r.exitCheck?.missing.length === 0 || r.exitCheck?.toPhase === Phase.CHARGE, true);
    }
    const complete = replaySegments(source, Phase.SHOOTING, UI);
    for (const r of complete) {
      if (r.status === 'exact_to_exit' || r.status === 'exact') completeExact++;
      // Only the MOVEMENT exit (no handler yet) may stop a segment at its entry.
      if (r.status === 'stopped' && r.stop?.detail?.includes('after entering SHOOTING')) assert.equal(r.actionsReplayed, 0);
    }
  });
}

test('with MOVEMENT completed by the engine, at least 15 of 40 SHOOTING segments are exact to the exit', () => {
  assert.ok(completeExact >= 15, `${completeExact}`);
});
