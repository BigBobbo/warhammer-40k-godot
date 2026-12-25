// Save parity: the TS serializer (src/state/serializer.ts) against Godot's real
// .w40ksave load path, on every fixture in 40k/ plus generated edge cases.
//
// Oracles (all written by 40k/tools/parity/export_save_goldens.gd, Godot 4.4.1):
//   test/fixtures/godot-save-goldens.json.gz     every .w40ksave under 40k/
//   test/fixtures/godot-save-edge-goldens.json   test/support/save-edge-cases.ts
//   test/fixtures/godot-save-roundtrip.json      Godot loading TS-written saves
// Regenerate (Godot 4.4.1, from the repo root, PATH="$HOME/bin:$PATH"):
//   godot --headless --path 40k -s tools/parity/export_save_goldens.gd -- --out=/abs/godot-save-goldens.json
//     && gzip -9 -n -c /abs/godot-save-goldens.json > test/fixtures/godot-save-goldens.json.gz
//   edge cases and round trip: see the headers of test/support/save-edge-cases.ts and save-roundtrip.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadSave,
  deserializeGameState,
  serializeGameState,
  decodeSaveBytes,
  godotStateHash,
  godotValueHash,
  isCompressed,
} from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { GodotVector2, GodotPackedVector2Array, GodotVector3 } from '../src/state/schema.ts';
import { godotStrtod } from '../src/state/godot-json.ts';
import { buildEdgeCases } from './support/save-edge-cases.ts';
import { REPO_40K, ROUNDTRIP_TIMESTAMP, jsonOfSavedText, sha256, tsResave } from './support/save-roundtrip.ts';

type Obj = { [key: string]: any };

/** The goldens' lossless float writer prints -0.0 as 0.0, so compare signed zeros as 0. */
const z = (v: unknown): unknown => (Array.isArray(v) ? v.map(z) : v === 0 ? 0 : v);

const fixture = (name: string): URL => new URL(`./fixtures/${name}`, import.meta.url);
const GOLD = JSON.parse(gunzipSync(readFileSync(fixture('godot-save-goldens.json.gz'))).toString('utf8')) as Obj;
const EDGE = JSON.parse(readFileSync(fixture('godot-save-edge-goldens.json'), 'utf8')) as Obj;
const RT = JSON.parse(readFileSync(fixture('godot-save-roundtrip.json'), 'utf8')) as Obj;
// The save-format parity oracle compares Godot's typed GameState.state (Vector2 / PackedVector2Array) and save bytes.
const opts = { codec: nodeGzipCodec, godotTypes: true };

/**
 * The parts of a loaded state Godot rebuilds from data the serializer does not
 * have (TerrainManager layout files, StratagemManager's faction registry). Both
 * are outside the state hash; see serializer.ts "What is NOT reproduced".
 */
function dataDependentSections(notes: { terrainLayoutReload?: string; stratagemListsRebuilt: boolean }): Set<string> {
  const s = new Set<string>();
  if (notes.terrainLayoutReload !== undefined) s.add('board');
  if (notes.stratagemListsRebuilt) s.add('stratagem_manager');
  return s;
}

interface Tally {
  files: number;
  loadAgree: number;
  hashEqual: number;
  deserSectionsEqual: number;
  loadedSectionsEqual: number;
  dataDependentDiffs: { [section: string]: number };
}

/** Compare one TS load with one Godot record; returns failure messages. */
function compareWithGodot(id: string, bytes: Uint8Array, g: Obj, tally: Tally): string[] {
  const errs: string[] = [];
  tally.files++;
  if (g.sha256 !== undefined && g.sha256 !== sha256(bytes)) {
    return [`${id}: file bytes differ from what Godot loaded (regenerate the goldens)`];
  }
  const text = decodeSaveBytes(bytes);
  const d = deserializeGameState(text, opts);
  const r = loadSave(bytes, opts);
  if (d.ok !== g.deser_ok) errs.push(`${id}: deserialize ok TS=${d.ok} Godot=${g.deser_ok}${d.ok ? '' : ` (${d.error})`}`);
  if (r.ok !== g.load_ok) errs.push(`${id}: load ok TS=${r.ok} Godot=${g.load_ok}`);
  if (r.ok === g.load_ok) tally.loadAgree++;
  if (isCompressed(text) !== g.compressed) errs.push(`${id}: compressed TS=${isCompressed(text)} Godot=${g.compressed}`);

  if (d.ok && g.deser_ok) {
    const keys = Object.keys(d.state).sort();
    assert.deepEqual(keys, Object.keys(g.deser_sections).sort(), `${id}: deserialized sections`);
    const bad = keys.filter((k) => godotValueHash((d.state as Obj)[k]) !== g.deser_sections[k]);
    if (bad.length > 0) errs.push(`${id}: deserialized sections differ: ${bad.join(', ')}`);
    else tally.deserSectionsEqual++;
  }
  if (r.ok && g.load_ok) {
    const h = godotStateHash(r.state);
    if (h !== g.state_hash) errs.push(`${id}: state hash TS=${h} Godot=${g.state_hash}`);
    else tally.hashEqual++;

    const allowed = dataDependentSections(r.notes);
    const keys = Object.keys(r.state).sort();
    assert.deepEqual(keys, Object.keys(g.loaded_sections).sort(), `${id}: loaded sections`);
    let allEqual = true;
    for (const k of keys) {
      if (godotValueHash((r.state as Obj)[k]) === g.loaded_sections[k]) continue;
      allEqual = false;
      if (allowed.has(k)) tally.dataDependentDiffs[k] = (tally.dataDependentDiffs[k] ?? 0) + 1;
      else errs.push(`${id}: loaded section '${k}' differs`);
    }
    if (allEqual) tally.loadedSectionsEqual++;

    const s = r.state as Obj;
    const sp = g.spot as Obj;
    assert.equal(Object.keys(s.units).length, sp.units, `${id}: unit count`);
    for (const k of ['battle_round', 'phase', 'turn_number', 'active_player']) {
      assert.equal(s.meta[k] ?? null, sp[k], `${id}: meta.${k}`);
    }
    if (sp.parity_probe !== undefined) assert.deepEqual(z(s.meta.parity_probe), sp.parity_probe, `${id}: parsed number probes`);
    if (sp.model_position !== undefined) {
      const mp = sp.model_position;
      const pos = s.units[mp.unit].models[mp.model].position;
      if (mp.type === 'Vector2') assert.ok(pos instanceof GodotVector2, `${id}: position type`);
      else if (mp.type === 'Dictionary') assert.ok(pos !== null && typeof pos === 'object' && !(pos instanceof GodotVector2), `${id}: position type`);
      if (mp.x !== undefined) {
        assert.equal(z(pos.x), mp.x, `${id}: first placed model x (lossless)`);
        assert.equal(z(pos.y), mp.y, `${id}: first placed model y (lossless)`);
      } else {
        assert.equal(String(pos), mp.text, `${id}: position text`);
      }
    }
  }
  return errs;
}

function newTally(): Tally {
  return { files: 0, loadAgree: 0, hashEqual: 0, deserSectionsEqual: 0, loadedSectionsEqual: 0, dataDependentDiffs: {} };
}

test('goldens were written by Godot 4.4 over all fixtures', () => {
  assert.equal(GOLD.format, 'w40k-save-goldens');
  assert.equal(GOLD.mode, 'fixtures');
  assert.match(GOLD.godot_version, /^4\.4/);
  assert.equal(GOLD.serializer_version, '1.3.0');
  assert.equal(GOLD.max_history_entries, 200);
  assert.ok(GOLD.files.length >= 827, `only ${GOLD.files.length} fixtures`);
});

test('the golden fixture list matches the .w40ksave files in 40k/', () => {
  const root = fileURLToPath(REPO_40K);
  const found: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) walk(join(dir, e.name), `${rel}${e.name}/`);
      else if (e.name.endsWith('.w40ksave')) found.push(`${rel}${e.name}`);
    }
  };
  walk(root, '');
  const golden = new Set<string>(GOLD.files.map((f: Obj) => f.id));
  const missing = found.filter((f) => !golden.has(f));
  const gone = [...golden].filter((f) => !found.includes(f));
  assert.deepEqual({ missing, gone }, { missing: [], gone: [] }, 'fixtures added/removed since the goldens: regenerate them');
});

test('every 40k/ fixture: TS load matches Godot (success, state hash, sections, spot values)', (t) => {
  const tally = newTally();
  const errs: string[] = [];
  for (const g of GOLD.files) {
    const bytes = new Uint8Array(readFileSync(new URL(g.id, REPO_40K)));
    errs.push(...compareWithGodot(g.id, bytes, g, tally));
  }
  t.diagnostic(`fixtures=${tally.files} loadAgree=${tally.loadAgree} hashEqual=${tally.hashEqual} deserSectionsEqual=${tally.deserSectionsEqual} loadedSectionsEqual=${tally.loadedSectionsEqual} dataDependentDiffs=${JSON.stringify(tally.dataDependentDiffs)}`);
  assert.deepEqual(errs, []);
  assert.equal(tally.hashEqual, GOLD.files.filter((f: Obj) => f.load_ok).length);
});

test('edge cases: failures, repairs, migrations, value types and number parsing match Godot', (t) => {
  assert.equal(EDGE.mode, 'manifest');
  const cases = buildEdgeCases();
  assert.deepEqual(cases.map((c) => c.name), EDGE.files.map((f: Obj) => f.id), 'edge case list changed: regenerate the edge goldens');
  const tally = newTally();
  const errs: string[] = [];
  cases.forEach((c, i) => errs.push(...compareWithGodot(c.name, c.bytes, EDGE.files[i], tally)));
  t.diagnostic(`edge=${tally.files} loadAgree=${tally.loadAgree} hashEqual=${tally.hashEqual} godotFailures=${EDGE.files.filter((f: Obj) => !f.load_ok).length}`);
  assert.deepEqual(errs, []);
  assert.ok(EDGE.files.some((f: Obj) => !f.load_ok) && EDGE.files.some((f: Obj) => f.load_ok));
});

test('round trip: TS load -> TS save -> TS load keeps every section of every fixture', () => {
  const bad: string[] = [];
  for (const g of GOLD.files) {
    const r = loadSave(readFileSync(new URL(g.id, REPO_40K)), opts);
    assert.ok(r.ok, g.id);
    const saved = serializeGameState(r.state, { timestamp: ROUNDTRIP_TIMESTAMP, codec: nodeGzipCodec });
    const r2 = loadSave(saved, opts);
    assert.ok(r2.ok, `${g.id}: reload of TS save`);
    if (godotStateHash(r2.state) !== godotStateHash(r.state)) bad.push(`${g.id}: state hash`);
    const keys = new Set([...Object.keys(r.state), ...Object.keys(r2.state)]);
    for (const k of keys) if (godotValueHash((r.state as Obj)[k]) !== godotValueHash((r2.state as Obj)[k])) bad.push(`${g.id}: ${k}`);
  }
  assert.deepEqual(bad, []);
});

test('round trip: Godot loads TS-written saves to the same state hash as the originals', (t) => {
  assert.equal(RT.format, 'w40k-save-roundtrip');
  assert.equal(RT.timestamp, ROUNDTRIP_TIMESTAMP);
  const byId = new Map<string, Obj>(GOLD.files.map((f: Obj) => [f.id, f]));
  let compressed = 0;
  for (const rec of RT.files) {
    const { text, jsonSha256 } = tsResave(rec.id);
    assert.equal(jsonSha256, rec.json_sha256, `${rec.id}: TS save output changed since Godot checked it (regenerate godot-save-roundtrip.json)`);
    assert.equal(sha256(jsonOfSavedText(text)), jsonSha256);
    assert.equal(rec.load_ok, true, `${rec.id}: Godot failed to load the TS save`);
    const orig = byId.get(rec.id) as Obj;
    assert.equal(rec.state_hash, orig.state_hash, `${rec.id}: Godot hash of TS save vs Godot hash of original`);
    for (const k of Object.keys(orig.loaded_sections)) {
      if (k === 'board' || k === 'stratagem_manager') continue; // rebuilt by Godot from its data on both loads
      assert.equal(rec.loaded_sections[k], orig.loaded_sections[k], `${rec.id}: Godot section '${k}' after loading the TS save`);
    }
    if (rec.compressed) compressed++;
  }
  t.diagnostic(`Godot loaded ${RT.files.length} TS-written saves (${compressed} compressed), all hash-equal to the originals`);
  assert.ok(RT.files.length >= 50);
  assert.ok(compressed > 0);
});

test('TS save text matches Godot pretty-print byte for byte (Godot-written 1.3.0 plain fixtures)', (t) => {
  // A loaded state cannot tell int 3 from float 3.0 (both are JS numbers), so
  // Godot's "3.0" for integral floats is normalised to "3" before comparing.
  let same = 0;
  let total = 0;
  const differ: string[] = [];
  for (const g of GOLD.files) {
    const text = readFileSync(new URL(g.id, REPO_40K), 'utf8');
    if (isCompressed(text)) continue;
    const raw = JSON.parse(text);
    if (raw._serialization?.version !== '1.3.0' || raw._serialization?.serializer !== 'StateSerializer') continue;
    total++;
    const d = deserializeGameState(text, opts);
    assert.ok(d.ok);
    const mine = serializeGameState(d.state, { timestamp: raw._serialization.timestamp, compression: false });
    const norm = text.replace(/(?<=[:[\s,])(-?\d+)\.0(?=[,\n\]}])/g, '$1');
    if (mine === norm) same++;
    else differ.push(g.id);
  }
  t.diagnostic(`identical=${same}/${total}; differ: ${differ.join(', ')}`);
  // tests/fixtures/saves/v1_3_0.w40ksave is hand-written (space-indented, game_version 1.2.0), not Godot output.
  assert.deepEqual(differ, ['tests/fixtures/saves/v1_3_0.w40ksave']);
  assert.ok(same >= 40);
});

test('save format: _serialization block, compression threshold, Godot value types', () => {
  const d = deserializeGameState(readFileSync(new URL('tests/saves/deployment_start.w40ksave', REPO_40K), 'utf8'), opts);
  assert.ok(d.ok);
  assert.equal(d.fileVersion, '1.0.0');
  assert.equal(d.migrationSteps, 3);
  const s = d.state as Obj;
  s.board.v2 = new GodotVector2(0.1, 2);
  s.board.v3 = new GodotVector3(1, 2, 3.3);
  s.board.pk = new GodotPackedVector2Array([new GodotVector2(1, 2)]);
  const text = serializeGameState(s, { timestamp: 12.5, compression: false });
  const raw = JSON.parse(text);
  assert.deepEqual(raw._serialization, { game_version: '1.3.0', serializer: 'StateSerializer', timestamp: 12.5, version: '1.3.0' });
  // Godot prints floats with 14 significant digits (lossy, as in Godot's own saves)
  assert.deepEqual(raw.board.v2, { _type: 'Vector2', x: 0.100000001490116, y: 2 });
  assert.equal(raw.board.v3._type, 'Vector3');
  assert.deepEqual(raw.board.pk, { _type: 'PackedVector2Array', data: [{ _type: 'Vector2', x: 1, y: 2 }] });
  assert.ok(text.startsWith('{\n\t"_serialization": {\n\t\t"game_version"'));
  assert.equal(isCompressed(text), false, 'small saves stay plain');
  const back = deserializeGameState(text, opts);
  assert.ok(back.ok);
  assert.ok((back.state as Obj).board.v2 instanceof GodotVector2);
  assert.equal((back.state as Obj).board.v2.x, Math.fround(0.1));
  // >= 50 KB of JSON is gzip+base64
  s.board.padding = 'x'.repeat(60 * 1024);
  const big = serializeGameState(s, { timestamp: 0, codec: nodeGzipCodec });
  assert.ok(isCompressed(big));
  assert.throws(() => serializeGameState(s, { timestamp: 0 }), /codec/);
  const bigBack = loadSave(big, opts);
  assert.ok(bigBack.ok);
  assert.equal((bigBack.state as Obj).board.padding.length, 60 * 1024);
  assert.equal(godotStateHash(bigBack.state), godotStateHash(s));
});

test('godotStrtod reproduces Godot 4.4.1 String::to_float on the probe literals', () => {
  // Expected values: the Godot-side parse recorded in the edge goldens (spot.parity_probe).
  const probe = EDGE.files.find((f: Obj) => f.id === 'ok_value_types_and_numbers').spot.parity_probe;
  const literals = [
    '0.1', '0.30000000000000004', '123.45678901234567', '1.7976931348623157e308', '5e-324', '2.2250738585072014e-308',
    '9007199254740993', '12345678901234567890', '1e23', '8.98846567431158e307', '1.00000000000000011102230246251565404236316680908203125',
    '-0.0', '-0', '0', '1E5', '1e-5', '-123.456e-3', '3.0', '100', '0.000001234567890123456789', '1234567.8901234567',
    '4.35', '2.675', '1.0000000000000002', '0.9999999999999999', '1.5e300', '33.333333333333336', '1792306598.05115',
  ];
  assert.deepEqual(z(literals.map((l) => godotStrtod(l).value)), probe);
  // where Godot and a correctly rounded parse disagree
  assert.notEqual(godotStrtod('123.45678901234567').value, 123.45678901234567);
  assert.equal(godotStrtod('5e-324').value, 0);
});
