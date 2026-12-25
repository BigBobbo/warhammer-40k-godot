// Seed scheme parity with Godot (RulesEngine.rng_for_action / make_rng).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng, godotHash, SeedSource } from '../src/rng/index.ts';

const B = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/replay-bundle-asym-1001.json.gz', import.meta.url))).toString('utf8'));

// Exporter semantics: rng_test_counter_before/after bracket the action itself; a
// phase change between two actions can draw generators too (phase setup calls
// make_rng), and the counter after that is recorded in phase_events.
test('real Godot game: first-turn roll-off is reproduced from the test-mode counter', () => {
  // FirstTurnRollOffPhase: _rng = RulesEngine.make_rng() at phase entry, then randi_range(1, 6) for P1 and P2.
  const entry = B.actions.find((a: { action: { type: string } }) => a.action.type === 'ROLL_OFF_FIRST_TURN');
  assert.ok(entry, 'bundle has a ROLL_OFF_FIRST_TURN action');
  const m = /Player 1 = (\d+), Player 2 = (\d+)/.exec(entry.action._log_text);
  assert.ok(m, entry.action._log_text);
  const prev = B.actions.find((a: { index: number }) => a.index === entry.index - 1);
  const phaseEntry = B.phase_events.filter((e: { after_action_index: number }) => e.after_action_index === prev.index).at(-1);
  const seeds = new SeedSource({ testModeSeed: B.seed.rules_engine_test_mode_seed, counter: prev.rng_test_counter_after });
  const rng = seeds.make('FirstTurnRollOffPhase'); // the phase-entry draw
  assert.equal(seeds.counter, phaseEntry.rng_test_counter, 'phase entry drew exactly one generator');
  assert.deepEqual([rng.randiRange(1, 6), rng.randiRange(1, 6)], [Number(m[1]), Number(m[2])]);
});

test('real Godot game: the counter never goes backwards across actions and phase events', () => {
  assert.equal(B.seed.initial_rng_test_counter, 0);
  type Pt = { at: number; order: number; n: number; what: string };
  const pts: Pt[] = [];
  for (const a of B.actions) {
    pts.push({ at: a.index, order: 0, n: a.rng_test_counter_before, what: `action ${a.index} before` });
    pts.push({ at: a.index, order: 1, n: a.rng_test_counter_after, what: `action ${a.index} after` });
    assert.equal(a.has_payload_rng_seed, false, 'benchmark games record no payload seed');
  }
  B.phase_events.forEach((e: { after_action_index: number; rng_test_counter: number }, i: number) =>
    pts.push({ at: e.after_action_index, order: 2 + i / 1e6, n: e.rng_test_counter, what: `phase event ${i}` }));
  pts.sort((x, y) => x.at - y.at || x.order - y.order);
  let last = 0, lastWhat = 'start';
  let between = 0;
  for (const p of pts) {
    if (p.what.endsWith('before') && p.n < last) {
      // "before" is the previous action's "after"; draws made by a phase change in between are not in it.
      between += last - p.n;
      continue;
    }
    assert.ok(p.n >= last, `${p.what} (${p.n}) < ${lastWhat} (${last})`);
    last = p.n; lastWhat = p.what;
  }
  assert.ok(last > 100, `counter reached ${last}`);
  assert.ok(between > 0, 'some generators are drawn by phase changes, outside actions');
});

test('test mode: seed = hash([testModeSeed, ++counter]), no payload written', () => {
  const s = new SeedSource({ testModeSeed: 1001 });
  const action: { type: string; payload?: Record<string, unknown> } = { type: 'X' };
  const expected = new GodotRng(godotHash([1001, 1])).randi();
  assert.equal(s.peekTestSeed(), godotHash([1001, 1]));
  assert.equal(s.forAction(action).randi(), expected);
  assert.equal(action.payload, undefined);
  assert.equal(s.counter, 1);
  s.make();
  assert.equal(s.counter, 2);
});

test('explicit payload.rng_seed wins and does not advance the counter', () => {
  const s = new SeedSource({ testModeSeed: 7, counter: 5 });
  assert.equal(s.forAction({ payload: { rng_seed: 42 } }).randi(), new GodotRng(42).randi());
  assert.equal(s.counter, 5);
});

test('normal mode records the fresh seed into the payload (replayable)', () => {
  const s = new SeedSource({ freshSeed: () => 0xfedcba98 });
  const action: { payload?: Record<string, unknown> } = {};
  const r = s.forAction(action);
  assert.equal(action.payload?.rng_seed, 0xfedcba98 & 0x7fffffff);
  assert.equal(r.randi(), new GodotRng(0xfedcba98 & 0x7fffffff).randi());
});

test('no seed and nothing injected is an error, never Math.random', () => {
  assert.throws(() => new SeedSource().forAction({}), /no seed available/);
});

test('snapshot/restore continues the same stream', () => {
  const a = new SeedSource({ testModeSeed: 1001 });
  a.make(); a.make();
  const b = SeedSource.restore(a.snapshot());
  assert.equal(b.make().randi(), a.make().randi());
});
