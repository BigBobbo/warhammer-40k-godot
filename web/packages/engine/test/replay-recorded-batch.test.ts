// Recorded mode over every committed bundle of the Godot replay batch (bundle v2):
// each action's `_replay_diffs` is replayed as the phase's result and its
// `unrecorded_diffs` / each phase event's `state_diffs` as net phase writes, with
// the core's own writes (meta.phase, meta.active_player, the phase-scoped flag
// clear, game end) stripped so the REAL core (pipeline, phase machine, turn
// order, game end) must regenerate them. Every state hash and extended hash
// Godot recorded must match (per action, per phase change, final).
// Fixtures: test/fixtures/replay/<id>.json.gz (see replay-batch.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../src/state/index.ts';
import { formatReport, fromBundle, replay } from '../src/replay/index.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.json.gz')).sort();

test('the replay batch has bundles', () => {
  assert.ok(FILES.length >= 10, `only ${FILES.length} bundles in test/fixtures/replay/`);
});

for (const file of FILES) {
  test(`recorded mode replays ${file} hash-exact (state + extended)`, (t) => {
    const B = parseGodotJson(gunzipSync(readFileSync(new URL(file, DIR))).toString('utf8')) as Obj;
    const source = fromBundle(B, file);
    assert.equal(source.hasRecordedDiffs, true);
    assert.equal(typeof source.initialExtendedHash, 'number');
    const r = replay(source, { mode: 'recorded' });
    t.diagnostic(formatReport(r));
    assert.equal(r.stop, null, formatReport(r));
    assert.equal(r.actionsReplayed, B.actions.length);
    assert.equal(r.phaseChangesMatched, B.phase_events.length);
  });
}
