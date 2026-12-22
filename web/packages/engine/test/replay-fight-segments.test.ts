// The FIGHT phase exit oracle (checklist 2.15): every FIGHT segment of the four
// codex-free games, replayed through the ENGINE from Godot's state at its entry
// (src/replay/segments.ts), matches Godot at every hash point — main hash,
// extended hash (board + managers) and the RNG test-seed counter — up to the
// exit into SCORING (not ported yet: `exact_to_exit`, no wrong exit write).
//
// The one assist (test/support/fight-segments.ts, logged and asserted below):
// a CHARGE phase that ends with an AI Heroic Intervention completes inside its
// own unrecorded action (USE_HEROIC_INTERVENTION / APPLY_HEROIC_INTERVENTION_MOVE),
// whose CP spend + seed land before FIGHT's entry hash and whose move lands after
// it. That is CHARGE / AI-driver work, not FIGHT's: the assist copies exactly
// those writes (cp, stratagem usage, RNG counter; the HI unit's charge flags and
// positions) and nothing else. Segments with no Heroic Intervention run unassisted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import type { ReplaySource } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { fightSegmentOptions } from './support/fight-segments.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const load = (f: string): ReplaySource => fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);

const ALLOWED_ASSIST = /^(players\.[12]\.cp|stratagem_manager\.usage_history|rng counter \d+ -> \d+|units\.[^.]+\.flags\.(charged_this_turn|heroic_intervention|fights_first)|units\.[^.]+\.models\.\d+\.(position|rotation))$/;

test('the codex-free games are in the corpus', () => {
  assert.equal(CF.length, 4, CF.join());
});

for (const file of CF) {
  test(`every FIGHT segment of ${file} is exact (both hashes, RNG counter) up to the exit into SCORING`, () => {
    const source = load(file);
    const o = fightSegmentOptions(source, true);
    const hiBefore = o.beforeAction!;
    const reps = replaySegments(source, Phase.FIGHT, {
      ...o,
      beforeAction: (s) => {
        applyTokenLoadoutStamping(s);
        hiBefore(s);
      },
    });
    assert.ok(reps.length >= 10, `${reps.length} FIGHT segments`);
    const bad = reps.filter((r) => r.status !== 'exact' && r.status !== 'exact_to_exit');
    assert.deepEqual(bad.map(formatSegment), []);
    for (const r of reps) {
      assert.equal(r.actionsReplayed, r.actions, formatSegment(r));
      if (r.exitCheck) assert.deepEqual(r.exitCheck.wrong, [], formatSegment(r));
    }
    // the assist only ever copied the Heroic Intervention writes
    for (const e of o.hi.log) for (const p of e.paths) assert.match(p, ALLOWED_ASSIST, `step ${e.step}`);
  });
}

test('segments without a preceding Heroic Intervention need no assist', () => {
  let unassisted = 0;
  for (const file of CF) {
    const source = load(file);
    const o = fightSegmentOptions(source, true);
    const reps = replaySegments(source, Phase.FIGHT, o);
    for (const r of reps) {
      if (o.hi.segments.has(r.entry.enterStep)) continue;
      unassisted++;
      assert.ok(r.status === 'exact' || r.status === 'exact_to_exit', formatSegment(r));
    }
  }
  assert.equal(unassisted, 22, `${unassisted} unassisted segments (of 40; 18 follow a Heroic Intervention)`);
});
