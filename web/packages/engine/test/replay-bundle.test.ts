// Parity: the web engine recomputes Godot's state hash (NetworkManager.compute_state_hash)
// from a Godot replay bundle's snapshots, bit for bit.
// Fixture: test/fixtures/replay-bundle-asym-1001.json.gz, written by
//   godot --headless --path 40k -s tools/parity/export_replay_bundle.gd -- --ai-benchmark ...
// (see 40k/tools/parity/README.md for the exact command and how it was trimmed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  parseGodotJson,
  computeStateHash,
  canonicalStateJson,
  godotJsonFloat,
  printfFixed,
  godotStringify,
  compareCodePoints,
  GodotFloat,
} from '../src/state/index.ts';

type Obj = { [key: string]: any };

const FIXTURE = new URL('./fixtures/replay-bundle-asym-1001.json.gz', import.meta.url);
const B = parseGodotJson(gunzipSync(readFileSync(FIXTURE)).toString('utf8')) as Obj;

test('fixture is a Godot replay bundle', () => {
  assert.equal(B.format, 'w40k-replay-bundle');
  assert.equal(B.version, 1);
  assert.match(B.godot_version, /^4\.4/);
  assert.ok(B.actions.length > 100, `only ${B.actions.length} actions`);
  B.actions.forEach((e: Obj, i: number) => {
    assert.equal(e.index, i);
    assert.equal(typeof e.action.type, 'string');
    assert.equal(typeof e.state_hash_after, 'number');
  });
  assert.ok(Object.keys(B.snapshots).length >= 3);
});

test('initial_snapshot hash matches Godot', () => {
  assert.equal(computeStateHash(B.initial_snapshot), B.initial_state_hash);
});

test('every sampled snapshot hash matches Godot state_hash_after', () => {
  const idx = Object.keys(B.snapshots).map(Number).sort((a, b) => a - b);
  for (const i of idx) {
    assert.equal(computeStateHash(B.snapshots[String(i)]), B.actions[i].state_hash_after, `snapshot after action ${i} (${B.actions[i].action.type})`);
  }
});

test('final_snapshot hash matches Godot', () => {
  assert.equal(computeStateHash(B.final_snapshot), B.final_state_hash);
});

test('hash is sensitive to state (moving one model changes it)', () => {
  const s = structuredClone(B.final_snapshot) as Obj;
  const unit = Object.values(s.units as Obj).find((u: Obj) => u.models?.some((m: Obj) => m.position)) as Obj;
  const model = unit.models.find((m: Obj) => m.position);
  model.position.x += 0.5;
  assert.notEqual(computeStateHash(s), B.final_state_hash);
  // and the canonical text has no whitespace and sorted top-level keys
  const text = canonicalStateJson(B.final_snapshot);
  assert.ok(text.startsWith('{"factions":{'));
});

test("float text matches Godot's JSON.stringify for the bundle's edge-case doubles", () => {
  const goldens = B.float_format_goldens as [string, string][];
  assert.ok(goldens.length > 100);
  for (const [lossless, godotText] of goldens) {
    assert.equal(godotJsonFloat(Number(lossless)), godotText, `value ${lossless}`);
  }
});

test('printf %.Nf: exact expansion, ties to even (glibc)', () => {
  assert.equal(printfFixed(0.5, 0), '0');
  assert.equal(printfFixed(2.5, 0), '2');
  assert.equal(printfFixed(1 + 1 / 32768, 14), '1.00003051757812');
  assert.equal(printfFixed(-0.001, 2), '-0.00');
  assert.equal(printfFixed(0.1, 20), '0.10000000000000000555');
});

test('godotStringify basics', () => {
  assert.equal(godotStringify({ b: 1, a: [1.5, 'x"\n', null, true], A: {} }), '{"A":{},"a":[1.5,"x\\"\\n",null,true],"b":1}');
  assert.equal(godotStringify(new GodotFloat(1e16)), '10000000000000000.0');
  assert.equal(godotStringify(0.1), '0.1');
  assert.ok(compareCodePoints('\u{1F600}', '\uFFFF') > 0); // UTF-32 order, not UTF-16
});
