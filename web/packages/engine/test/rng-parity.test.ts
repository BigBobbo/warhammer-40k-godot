// Parity: the web engine's RNG and hash() must match Godot bit for bit.
// Fixture: test/fixtures/godot-rng-goldens.json, written by
//   godot --headless --path 40k --script res://tools/parity/export_rng_goldens.gd -- <out.json>
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GodotRng, godotHash, gdFloat } from '../src/rng/index.ts';
import type { GodotValue } from '../src/rng/index.ts';

const G = JSON.parse(readFileSync(new URL('./fixtures/godot-rng-goldens.json', import.meta.url), 'utf8'));
const rngFor = (seed: string) => new GodotRng(BigInt(seed));
// Godot's JSON.stringify(full_precision) prints 15 significant digits. randf and
// randf_range return float32, which 15 digits identify uniquely, so rounding the
// expected value to float32 recovers Godot's exact value: this is still a bit-exact check.
const f32 = (xs: number[]) => xs.map((x) => (Number.isInteger(x) ? x : Math.fround(x)));

test('fixture is the Godot export', () => {
  assert.equal(G.format, 'w40k-rng-goldens');
  assert.ok(G.per_seed.length >= 10);
});

for (const row of G.per_seed) {
  test(`seed ${row.seed}: randi, d6, ranges, randf, randf_range, mixed`, () => {
    let r = rngFor(row.seed);
    assert.deepEqual(row.randi.map(() => r.randi()), row.randi, 'randi');

    r = rngFor(row.seed);
    assert.deepEqual(row.d6.map(() => r.randiRange(1, 6)), row.d6, 'randi_range(1, 6)');

    r = rngFor(row.seed);
    for (const [from, to, want] of row.ranges) assert.equal(r.randiRange(from, to), want, `randi_range(${from}, ${to})`);

    r = rngFor(row.seed);
    assert.deepEqual(row.randf.map(() => r.randf()), f32(row.randf), 'randf');

    r = rngFor(row.seed);
    for (const [from, to, want] of row.franges) assert.equal(r.randfRange(from, to), Math.fround(want), `randf_range(${from}, ${to})`);

    r = rngFor(row.seed);
    const got: number[] = [];
    for (let i = 0; i < row.mixed.length / 4; i++) got.push(r.randiRange(1, 6), r.randf(), r.randi(), r.randfRange(-1, 1));
    // d6 and randi are integers; randf values are float32
    assert.deepEqual(got, f32(row.mixed), 'interleaved stream');
  });
}

test('1,000 d6 rolls: seeds 0..199, roll_d6(5) each', () => {
  const got = G.bulk_d6_seeds_0_199.map((_: number[], s: number) => new GodotRng(s).rollD6(5));
  assert.deepEqual(got, G.bulk_d6_seeds_0_199);
});

// JSON loses Godot's int/float distinction; rebuild it from the exported type names.
function typed(value: unknown, type: string, str: string): GodotValue {
  if (type === 'int') return BigInt(str);
  if (type === 'float') return gdFloat(value as number);
  if (type === 'Array') return (value as unknown[]).map(retype);
  return value as GodotValue;
}
// Nested array items: integers in the samples are ints, non-integers floats (1.5).
function retype(v: unknown): GodotValue {
  if (Array.isArray(v)) return v.map(retype);
  if (typeof v === 'number') return Number.isInteger(v) ? v : gdFloat(v);
  return v as GodotValue;
}

for (const h of G.hashes) {
  test(`hash(${h.type} ${h.str})`, () => {
    assert.equal(godotHash(typed(h.value, h.type, h.str)), h.hash);
  });
}

test('seeding matches the call sites the game uses', () => {
  // SecondaryMissionManager: rng.seed = hash([shared_seed, player, "secondary_deck"])
  const deck = new GodotRng(godotHash([12345, 1, 'secondary_deck']));
  assert.equal(deck.seed, BigInt(G.hashes.find((h: { str: string }) => h.str === '[12345, 1, "secondary_deck"]').hash));
});
