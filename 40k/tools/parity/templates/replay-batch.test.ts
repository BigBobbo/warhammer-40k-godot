// STAGED: move to web/packages/engine/test/replay-batch.test.ts together with the re-recorded
// bundles in web/packages/engine/test/fixtures/replay/ (needs >= 10). Kept here so the
// engine suite stays green while the batch is re-recorded after the Godot oracle fixes.
// Parity: every committed bundle of the Godot AI-vs-AI replay batch is re-hashed by the
// web engine's state hash (initial snapshot, every sampled snapshot, final snapshot), and
// its test-mode RNG counter is checked for continuity.
// Fixtures: test/fixtures/replay/<id>.json.gz, written by 40k/tools/parity/run_batch.sh
// (matrix: 40k/tools/parity/batch-matrix.json; coverage: 40k/tools/parity/batch-report.md).
// File names are <gNN>_<pairing>_<layout>_<seed>.json.gz; the test checks the bundle agrees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson, computeStateHash } from '../src/state/index.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.json.gz')).sort();
const NAME = /^g\d\d_(cvo|ovc|ovo|cvc)_(.+)_(\d+)\.json\.gz$/;
const ARMY: { [k: string]: string } = { c: 'Adeptus Custodes', o: 'Orks' };

function load(file: string): Obj {
  return parseGodotJson(gunzipSync(readFileSync(new URL(file, DIR))).toString('utf8')) as Obj;
}

test('the replay batch has bundles', () => {
  assert.ok(FILES.length >= 10, `only ${FILES.length} bundles in test/fixtures/replay/`);
  for (const f of FILES) assert.match(f, NAME);
});

for (const file of FILES) {
  test(`replay batch ${file}`, async (t) => {
    const B = load(file);
    const n = B.actions.length as number;

    await t.test('is the game its file name says', () => {
      const [, pairing, layout, seed] = NAME.exec(file)!;
      assert.equal(B.format, 'w40k-replay-bundle');
      assert.equal(B.version, 1);
      assert.ok(B.status === 'completed' || B.status === 'stopped', `status ${B.status}: ${B.note}`);
      assert.equal(B.seed.bench_seed, Number(seed));
      assert.equal(B.mission.terrain_layout, layout);
      assert.ok(B.bench_args.includes(`--bench-layout=${layout}`));
      assert.equal(B.armies['1'].faction.name, ARMY[pairing[0]]);
      assert.equal(B.armies['2'].faction.name, ARMY[pairing[2]]);
      assert.equal(B.initial_snapshot.board.terrain_layout, layout);
    });

    await t.test('action stream is well formed', () => {
      assert.ok(n > 100, `only ${n} actions`);
      assert.equal(B.stats.actions, n);
      const counts: { [k: string]: number } = {};
      B.actions.forEach((e: Obj, i: number) => {
        assert.equal(e.index, i);
        assert.equal(typeof e.action.type, 'string');
        assert.equal(typeof e.state_hash_after, 'number');
        counts[e.action.type] = (counts[e.action.type] ?? 0) + 1;
      });
      assert.deepEqual(counts, B.stats.action_types);
    });

    await t.test('initial_snapshot hash matches Godot', () => {
      assert.equal(computeStateHash(B.initial_snapshot), B.initial_state_hash);
    });

    await t.test('every sampled snapshot hash matches Godot state_hash_after', () => {
      const idx = Object.keys(B.snapshots).map(Number).sort((a, b) => a - b);
      assert.ok(idx.length >= 3, `only ${idx.length} snapshots`);
      assert.deepEqual(idx, B.stats.snapshot_indices);
      assert.equal(idx[idx.length - 1], n - 1, 'the last action is sampled');
      for (const i of idx) {
        assert.equal(computeStateHash(B.snapshots[String(i)]), B.actions[i].state_hash_after, `snapshot after action ${i} (${B.actions[i].action.type})`);
      }
    });

    await t.test('final_snapshot hash matches Godot', () => {
      assert.equal(computeStateHash(B.final_snapshot), B.final_state_hash);
    });

    await t.test('test-mode RNG counter is continuous', () => {
      // AIBenchmarkRunner seeds RulesEngine.set_test_seed: no payload carries rng_seed and
      // every RNGService takes hash([seed, ++counter]) from one global counter (README).
      assert.equal(B.seed.rng_mode, 'test_mode_seed');
      assert.equal(B.seed.rules_engine_test_mode_seed, B.seed.bench_seed);
      assert.equal(B.stats.actions_with_payload_rng_seed, 0);
      let prev = B.seed.initial_rng_test_counter as number;
      assert.equal(typeof prev, 'number');
      for (const e of B.actions as Obj[]) {
        assert.equal(e.has_payload_rng_seed, false, `action ${e.index} carries payload.rng_seed`);
        assert.equal(e.rng_test_counter_before, prev, `counter gap before action ${e.index}`);
        assert.ok(e.rng_test_counter_after >= e.rng_test_counter_before, `counter went backwards in action ${e.index}`);
        prev = e.rng_test_counter_after;
      }
      // Phase changes happen between actions: their counter lies between the
      // counter after the action that caused them and the counter after the next one.
      let last = B.seed.initial_rng_test_counter as number;
      let lastIdx = -1;
      for (const ev of B.phase_events as Obj[]) {
        const k = ev.after_action_index as number;
        assert.ok(k >= lastIdx, 'phase events are in order');
        assert.ok(ev.rng_test_counter >= last, `phase event after action ${k}: counter went backwards`);
        const lo = k < 0 ? B.seed.initial_rng_test_counter : B.actions[k].rng_test_counter_after;
        assert.ok(ev.rng_test_counter >= lo, `phase event after action ${k}: counter ${ev.rng_test_counter} < ${lo}`);
        if (k + 1 < n) {
          const hi = B.actions[k + 1].rng_test_counter_after;
          assert.ok(ev.rng_test_counter <= hi, `phase event after action ${k}: counter ${ev.rng_test_counter} > ${hi}`);
        }
        last = ev.rng_test_counter;
        lastIdx = k;
      }
    });
  });
}
