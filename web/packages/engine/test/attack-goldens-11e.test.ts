// Sanity checks for the 11e attack goldens (parity oracle O6, plan §10 decision 1).
// Fixture: test/fixtures/godot-attack-goldens-11e.json.gz, written by
//   godot --headless --path 40k -s tools/parity/export_attack_goldens_11e.gd -- --require-clean --out=<file>
// then gzip -9 -n (see 40k/tools/parity/README.md).
//
// This file checks the fixture's FORMAT and that every recorded die is what the web
// engine's GodotRng produces from the recorded seed (same draw order, same final PCG
// state). It does NOT check attack resolution: that logic is ported in Phase 2, and its
// test will compare the port's dice/diffs with `output` case by case.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng, SeedSource } from '../src/rng/index.ts';

type Obj = { [key: string]: any };

const FIXTURE = new URL('./fixtures/godot-attack-goldens-11e.json.gz', import.meta.url);
const G = JSON.parse(gunzipSync(readFileSync(FIXTURE)).toString('utf8')) as Obj;

const SEEDS = [11, 22, 33];
const CONTEXTS = ['ai_defender', 'human_default'];
// The 21 configurations of 40k/tests/fixtures/attack_goldens.json (10e), as ids.
const RANGED = ['plain', 'sustained_hits_1', 'sustained_hits_d3', 'lethal_hits', 'devastating_wounds',
  'anti-infantry_4+', 'anti-infantry_4++devastating_wounds', 'rapid_fire_1', 'blast', 'torrent', 'melta_2',
  'twin-linked', 'heavy', 'sustained_hits_1+lethal_hits+twin-linked'];
const MELEE = ['plain', 'sustained_hits_1', 'lethal_hits', 'devastating_wounds', 'twin-linked', 'lance', 'precision'];

const resolutionCases = (): Obj[] => [
  ...G.matrix,
  ...G.abilities,
  ...G.iss041b.cases.filter((c: Obj) => c.rng),
];

/** Replay a case's recorded draws on a fresh GodotRng; returns the values it produced. */
function replay(seed: number, calls: unknown[][]): { rng: GodotRng; produced: unknown[][] } {
  const rng = new GodotRng(BigInt(seed));
  const produced = calls.map((c) => {
    switch (c[0]) {
      case 'roll_d6': return ['roll_d6', c[1], rng.rollD6(c[1] as number)];
      case 'randi_range': return ['randi_range', c[1], c[2], rng.randiRange(c[1] as number, c[2] as number)];
      case 'randi': return ['randi', rng.randi()];
      case 'randf': return ['randf', rng.randf()];
      case 'randf_range': return ['randf_range', c[1], c[2], rng.randfRange(c[1] as number, c[2] as number)];
      default: throw new Error(`unknown draw kind ${String(c[0])}`);
    }
  });
  return { rng, produced };
}

test('fixture header: 11e, direct seeds, clean Godot commit, nothing flagged', () => {
  assert.equal(G.format, 'w40k-attack-goldens-11e');
  assert.equal(G.version, 1);
  assert.equal(G.edition, 11);
  assert.match(G.godot_version, /^4\.4/);
  assert.match(G.git_commit, /^[0-9a-f]{40}$/, 'exported from a clean tree (--require-clean)');
  assert.equal(G.seed_scheme.mode, 'direct');
  assert.deepEqual(G.seed_scheme.seeds, SEEDS);
  assert.deepEqual(G.stats.rng_logs_incomplete, []);
  assert.deepEqual(G.stats.counter_violations, []);
  assert.deepEqual(G.stats.resolutions_unsuccessful, []);
  assert.deepEqual(G.stats.effect_unexpected, []);
});

test('matrix: the 21 attack_goldens configurations x 3 seeds x 2 allocation contexts', () => {
  const want = new Set<string>();
  for (const ctx of CONTEXTS) for (const s of SEEDS) {
    for (const c of RANGED) want.add(`ranged.${c}|seed${s}|${ctx}`);
    for (const c of MELEE) want.add(`melee.${c}|seed${s}|${ctx}`);
  }
  assert.equal(G.matrix.length, 126);
  assert.deepEqual(new Set(G.matrix.map((c: Obj) => c.key)), want);
});

test('every case key is unique and every resolution case has inputs and outputs', () => {
  const keys = resolutionCases().map((c) => c.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const c of resolutionCases()) {
    assert.ok(c.input.board.units, `${c.key}: board`);
    assert.ok(['SHOOT', 'FIGHT'].includes(c.input.action.type), `${c.key}: action`);
    assert.equal(c.seed_mode, 'direct');
    assert.equal(c.output.success, true, `${c.key}: success`);
    assert.ok(Array.isArray(c.output.dice) && Array.isArray(c.output.diffs), `${c.key}: output`);
    assert.ok(Array.isArray(c.board_delta), `${c.key}: board_delta`);
    assert.ok(c.summary && Array.isArray(c.summary.models_slain), `${c.key}: summary`);
  }
});

test('abilities: every configuration has a baseline comparison that came out as expected', () => {
  const ids = new Set(G.abilities.map((c: Obj) => c.id));
  assert.deepEqual(new Set(G.configs.abilities), ids);
  for (const e of G.effect_report) {
    assert.equal(e.baseline_missing, false, `${e.id}: baseline ${e.baseline} missing`);
    assert.equal(e.as_expected, true, `${e.id}: effect_observed=${e.effect_observed}, expected ${e.expect_effect}`);
  }
  for (const id of ids) {
    const n = G.abilities.filter((c: Obj) => c.id === id).length;
    assert.ok(n === 3 || n === 6, `${id}: ${n} cases`);
  }
});

test('iss041b: the 24 11e checks of test_iss041b_resolution_11e all passed in Godot', () => {
  assert.equal(G.iss041b.checks.length, 24);
  for (const c of G.iss041b.checks) assert.equal(c.pass, true, c.label);
  assert.equal(G.iss041b.excluded.length, 1, 'the edition-10 check is excluded (11e only)');
});

test('dice replay: GodotRng reproduces every recorded draw and the final PCG state', () => {
  let draws = 0;
  for (const c of resolutionCases()) {
    assert.equal(c.rng.seed, c.seed, c.key);
    assert.equal(c.rng.log_complete, true, `${c.key}: Godot saw an unlogged draw`);
    const { rng, produced } = replay(c.seed, c.rng.calls);
    // randf / randf_range are float32 values in Godot; none occur in this corpus today
    assert.deepEqual(produced, c.rng.calls, `${c.key}: draws`);
    assert.equal(BigInt.asIntN(64, rng.state), BigInt(c.rng.final_state), `${c.key}: final state`);
    const n = c.rng.calls.reduce((a: number, k: unknown[]) => a + (k[0] === 'roll_d6' ? (k[1] as number) : 1), 0);
    assert.equal(n, c.rng.draw_count, `${c.key}: draw_count`);
    draws += n;
  }
  assert.ok(draws > 5_000, `only ${draws} draws`);
});

test('seed scheme: SeedSource.newRng(seed) is the direct seed (no test-mode counter)', () => {
  for (const s of SEEDS) {
    const src = new SeedSource();
    const a = src.newRng(s);
    const b = new GodotRng(BigInt(s));
    assert.equal(a.state, b.state);
    assert.deepEqual(a.rollD6(20), b.rollD6(20));
    assert.equal(src.counter, 0);
  }
});

test('dice log consistency: every rolls_raw block in the output is one recorded roll_d6 call', () => {
  for (const c of resolutionCases()) {
    const runs = new Set(c.rng.calls.filter((k: unknown[]) => k[0] === 'roll_d6').map((k: unknown[]) => JSON.stringify(k[2])));
    for (const d of c.output.dice) {
      if (Array.isArray(d.rolls_raw) && d.rolls_raw.length > 0) {
        assert.ok(runs.has(JSON.stringify(d.rolls_raw)), `${c.key}: ${d.context} rolls_raw ${JSON.stringify(d.rolls_raw)}`);
      }
    }
  }
});

test('iss041b seed searches: the recorded seeds are what the GD test finds with GodotRng', () => {
  // first s in 0..499 whose roll_d6(6) has exactly four rolls >= 2
  let seed = -1;
  for (let s = 0; s < 500 && seed < 0; s++) if (new GodotRng(s).rollD6(6).filter((r) => r >= 2).length === 4) seed = s;
  // first s in 0..1999 with >= 1 six, >= 1 of 2..5, at most 3 rolls >= 2
  let dseed = -1;
  for (let s = 0; s < 2000 && dseed < 0; s++) {
    const r = new GodotRng(s).rollD6(6);
    const crit = r.filter((x) => x === 6).length;
    const reg = r.filter((x) => x >= 2 && x < 6).length;
    if (crit >= 1 && reg >= 1 && crit + reg <= 3) dseed = s;
  }
  const byKey = new Map(G.iss041b.cases.map((c: Obj) => [c.key, c]));
  assert.equal((byKey.get('iss041b.resolve_shoot|allocation groups, CHARACTERs last') as Obj).seed, seed);
  assert.equal((byKey.get('iss041b.resolve_shoot|devastating wounds per crit') as Obj).seed, dseed);
});
