// Parity: every committed bundle of the Godot AI-vs-AI replay batch is re-hashed by the
// web engine's state hash (initial snapshot, every sampled snapshot, final snapshot), and
// its test-mode RNG counter is checked for continuity. Bundle format 2 adds a diff-only
// replay: from the initial snapshot, every action's `_replay_diffs` + `unrecorded_diffs`
// and every phase event's `state_diffs` are applied with GameState.apply_state_changes
// semantics, and both hashes (state + extended) must match Godot after every step.
// Fixtures: test/fixtures/replay/<id>.json.gz (Custodes / Orks, g01-g24 + cf_) and
// test/fixtures/replay-astartes/<id>.json.gz (Space Marines / Space Wolves, g25-g45),
// written by 40k/tools/parity/run_batch.sh
// (matrix: 40k/tools/parity/batch-matrix.json; coverage: 40k/tools/parity/batch-report.md).
// File names are <gNN>_<pairing>_<layout>_<seed>.json.gz; the test checks the bundle agrees.
// Bundles not committed (size budget) are listed with sha256 in each directory's MANIFEST.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  parseGodotJson,
  computeStateHash,
  computeExtendedStateHash,
} from '../src/state/index.ts';
import { applyChanges, applyStateChanges } from '../src/core/index.ts';
import { createContext, PhaseRegistry, seatsFromState } from '../src/core/registry.ts';
import { fromBundle } from '../src/replay/index.ts';
import { replayPhaseSegments, SEGMENT_PHASE_ORDER } from '../src/replay/segments.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const ASTARTES = new URL('./fixtures/replay-astartes/', import.meta.url);
const gz = (dir: URL): string[] => readdirSync(dir).filter((f) => f.endsWith('.json.gz')).sort();
const FILES = gz(DIR);
const ASTARTES_FILES = gz(ASTARTES);
// cf_ = the codex-free twin of a game (batch-matrix codex_free rows; factions are named "<name> (codex-free)").
// Pairing code <P1>v<P2>: c Custodes, o Orks, m Space Marines, w Space Wolves.
const NAME = /^(cf_)?g\d\d_([cmow]v[cmow])_(.+)_(\d+)\.json\.gz$/;
const ARMY: { [k: string]: string } = { c: 'Adeptus Custodes', o: 'Orks', m: 'Space Marines', w: 'Space Wolves' };

function load(file: string, dir: URL = DIR): Obj {
  return parseGodotJson(gunzipSync(readFileSync(new URL(file, dir))).toString('utf8')) as Obj;
}

test('the replay batch has bundles', () => {
  assert.ok(FILES.length >= 10, `only ${FILES.length} bundles in test/fixtures/replay/`);
  for (const f of FILES) assert.match(f, NAME);
});

test('the Space Marines / Space Wolves batch has bundles, each in its MANIFEST with that sha256', () => {
  assert.ok(ASTARTES_FILES.length >= 12, `only ${ASTARTES_FILES.length} bundles in test/fixtures/replay-astartes/`);
  const M = JSON.parse(readFileSync(new URL('MANIFEST.json', ASTARTES), 'utf8')) as Obj;
  const byFile = new Map<string, Obj>((M.bundles as Obj[]).map((b) => [b.file as string, b]));
  for (const f of ASTARTES_FILES) {
    const [, cf, pairing] = NAME.exec(f) ?? [];
    assert.ok(pairing && !cf, `${f}: name`);
    assert.ok(pairing.includes('m') || pairing.includes('w'), `${f}: no Space Marines / Space Wolves army`);
    const e = byFile.get(f);
    assert.ok(e, `${f} is not in replay-astartes/MANIFEST.json`);
    assert.equal(e.committed, true, `${f} committed`);
    assert.equal(createHash('sha256').update(readFileSync(new URL(f, ASTARTES))).digest('hex'), e.sha256, `${f} sha256`);
  }
  for (const e of M.bundles as Obj[]) {
    if (e.committed) assert.ok(ASTARTES_FILES.includes(e.file), `${e.file} is committed in the manifest but missing`);
    assert.match(e.sha256, /^[0-9a-f]{64}$/);
  }
});

for (const [file, dir] of [...FILES.map((f) => [f, DIR] as const), ...ASTARTES_FILES.map((f) => [f, ASTARTES] as const)]) {
  test(`replay batch ${file}`, async (t) => {
    const B = load(file, dir);
    const n = B.actions.length as number;

    await t.test('is the game its file name says', () => {
      const [, cf, pairing, layout, seed] = NAME.exec(file)!;
      const suffix = cf ? ' (codex-free)' : '';
      assert.equal(B.format, 'w40k-replay-bundle');
      assert.equal(B.version, 2);
      assert.ok(B.status === 'completed' || B.status === 'stopped', `status ${B.status}: ${B.note}`);
      assert.equal(B.seed.bench_seed, Number(seed));
      assert.equal(B.mission.terrain_layout, layout);
      assert.ok(B.bench_args.includes(`--bench-layout=${layout}`));
      assert.equal(B.armies['1'].faction.name, ARMY[pairing[0]] + suffix);
      assert.equal(B.armies['2'].faction.name, ARMY[pairing[2]] + suffix);
      assert.equal(B.initial_snapshot.board.terrain_layout, layout);
    });

    await t.test('was exported from a clean Godot tree', () => {
      assert.match(B.git_commit, /^[0-9a-f]{40}$/, `git_commit ${B.git_commit}`);
      assert.equal(B.dirty_allowed, false);
      assert.match(B.exporter_version, /^2\./);
      assert.deepEqual(B.controllers, { '1': 'ai', '2': 'ai' });
      assert.deepEqual(B.stats.diff_selfcheck_failures, []);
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

    await t.test('diff-only replay reproduces both hashes after every action and phase event', () => {
      const s = structuredClone(B.initial_snapshot) as Obj;
      assert.equal(computeExtendedStateHash(s), B.initial_extended_state_hash, 'initial extended hash');
      const events = new Map<number, Obj[]>();
      for (const ev of B.phase_events as Obj[]) {
        const k = ev.after_action_index as number;
        if (!events.has(k)) events.set(k, []);
        events.get(k)!.push(ev);
      }
      let dropped = 0;
      // replay/ (Custodes / Orks): every recorded change must modify the state.
      // replay-astartes/: the same, except one Godot no-op the C/O games never reach:
      // MovementPhase._process_confirm_unit_move always emits `remove flags.move_cap_inches`
      // and `remove flags.movement_active` for the unit it confirms; the AI reactive move
      // (MovementPhase._ork11e_auto_reactive_move, inside the opponent's CONFIRM_UNIT_MOVE)
      // calls it for a move no BEGIN_* started, so it erases absent keys, which
      // Dictionary.erase ignores in Godot too. Only that exact pair may miss; any
      // other miss, and any drop (push_error), still fails. Every hash is still checked.
      const godotNoop = (c: Obj): boolean => c.op === 'remove' && /^units\.[^.]+\.flags\.(move_cap_inches|movement_active)$/.test(String(c.path));
      const noops: string[] = [];
      const applyStateChangesFor = (st: Obj, changes: Obj[], where: string): number => {
        if (dir === DIR) return applyStateChanges(st, changes);
        let n = 0;
        for (const c of changes ?? []) {
          const r = applyChanges(st, [c]);
          if (r.issues.length > 0) n += 1;
          else if (r.applied !== 1) {
            noops.push(`${where}: ${JSON.stringify(c)}`);
            if (!godotNoop(c)) n += 1;
          }
        }
        return n;
      };
      const applyEvents = (k: number) => {
        for (const ev of events.get(k) ?? []) {
          dropped += applyStateChangesFor(s, ev.state_diffs, `phase event after ${k}`);
          assert.equal(computeStateHash(s), ev.state_hash, `state hash at the phase event after action ${k}`);
          assert.equal(computeExtendedStateHash(s), ev.extended_state_hash, `extended hash at the phase event after action ${k}`);
        }
      };
      applyEvents(-1);
      for (const e of B.actions as Obj[]) {
        assert.ok(Array.isArray(e.action._replay_diffs ?? []), `action ${e.index} _replay_diffs`);
        dropped += applyStateChangesFor(s, e.action._replay_diffs ?? [], `action ${e.index} ${e.action.type} _replay_diffs`);
        dropped += applyStateChangesFor(s, e.unrecorded_diffs, `action ${e.index} unrecorded_diffs`);
        assert.equal(computeStateHash(s), e.state_hash_after, `state hash after action ${e.index} (${e.action.type})`);
        assert.equal(computeExtendedStateHash(s), e.extended_state_hash_after, `extended hash after action ${e.index} (${e.action.type})`);
        applyEvents(e.index);
      }
      applyStateChanges(s, B.final_state_diffs);
      assert.equal(computeStateHash(s), B.final_state_hash, 'final state hash');
      assert.equal(computeExtendedStateHash(s), B.final_extended_state_hash, 'final extended hash');
      if (noops.length > 0) t.diagnostic(`Godot no-op removes (reactive move inside CONFIRM_UNIT_MOVE): ${noops.join('; ')}`);
      assert.equal(dropped, 0, 'no diff was dropped');
    });

    if (dir === ASTARTES) {
      await t.test('every phase segment entry state rebuilds from the recording (no setup_failed)', () => {
        // Segment replay rebuilds Godot's state before each phase entry from the recorded diffs
        // (segments.ts); an empty registry makes every segment stop at once, after the rebuild.
        const src = fromBundle(B, file);
        const reps = [...replayPhaseSegments(src, SEGMENT_PHASE_ORDER, { ctxFor: (s) => createContext({ registry: new PhaseRegistry([]), seats: seatsFromState(s.initialState) }) }).values()].flat();
        assert.ok(reps.length >= 60, `only ${reps.length} segments`);
        const bad = reps.filter((r) => r.status === 'setup_failed');
        assert.deepEqual(bad.map((r) => `${r.phaseName}#${r.segment}: ${r.stop?.detail}`), []);
      });
    }

    await t.test('every snapshot has the extended hash Godot recorded', () => {
      for (const i of Object.keys(B.snapshots).map(Number)) {
        assert.equal(computeExtendedStateHash(B.snapshots[String(i)]), B.actions[i].extended_state_hash_after, `snapshot ${i}`);
      }
      assert.equal(computeExtendedStateHash(B.final_snapshot), B.final_extended_state_hash);
    });

    await t.test('AI window decisions are recorded in order', () => {
      const W = B.ai_window_decisions as Obj[];
      assert.equal(W.length, B.stats.ai_window_decisions);
      let prevAction = 0;
      let prevEvents = 0;
      W.forEach((w: Obj, i: number) => {
        assert.equal(w.seq, i);
        assert.ok(w.player === 1 || w.player === 2, `decision ${i} player`);
        assert.equal(typeof w.window_id, 'string');
        assert.ok(Array.isArray(w.offers) && w.offers.length > 0, `decision ${i} has offers`);
        assert.equal(typeof w.decision.use, 'boolean');
        if (w.decision.use) {
          assert.ok(w.offers.some((o: Obj) => o.stratagem_id === w.decision.stratagem_id), `decision ${i} picks an offered stratagem`);
        }
        assert.ok(w.next_action_index >= prevAction && w.phase_events_before >= prevEvents, `decision ${i} out of order`);
        prevAction = w.next_action_index;
        prevEvents = w.phase_events_before;
      });
      for (const e of B.actions as Obj[]) assert.ok(e.ai_window_decisions_before <= W.length);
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
