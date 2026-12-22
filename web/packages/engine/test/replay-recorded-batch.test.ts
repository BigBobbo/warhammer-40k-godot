// Recorded mode over every committed bundle of the Godot replay batch (bundle v2):
// each action's `_replay_diffs` is replayed as the phase's result and its
// `unrecorded_diffs` / each phase event's `state_diffs` as net phase writes, with
// the core's own writes (meta.phase, meta.active_player, the phase-scoped flag
// clear, game end) stripped so the REAL core (pipeline, phase machine, turn
// order, game end) must regenerate them. Every state hash and extended hash
// Godot recorded must match (per action, per phase change, final).
// Fixtures: test/fixtures/replay/<id>.json.gz and test/fixtures/replay-astartes/<id>.json.gz
// (Space Marines / Space Wolves; see replay-batch.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../src/state/index.ts';
import { formatReport, fromBundle, replay } from '../src/replay/index.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const ASTARTES = new URL('./fixtures/replay-astartes/', import.meta.url);
const gz = (dir: URL): string[] => readdirSync(dir).filter((f) => f.endsWith('.json.gz')).sort();
const FILES = gz(DIR);
const ALL = [...FILES.map((f) => [f, DIR] as const), ...gz(ASTARTES).map((f) => [f, ASTARTES] as const)];

test('the replay batch has bundles', () => {
  assert.ok(FILES.length >= 10, `only ${FILES.length} bundles in test/fixtures/replay/`);
});

for (const [file, dir] of ALL) {
  test(`recorded mode replays ${file} hash-exact (state + extended)`, (t) => {
    const B = parseGodotJson(gunzipSync(readFileSync(new URL(file, dir))).toString('utf8')) as Obj;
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
