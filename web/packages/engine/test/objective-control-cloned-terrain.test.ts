// Objective control on a state whose terrain polygons are in the structured-clone form ({data: [...]}
// instead of a GodotPackedVector2Array). Fixture: Z1's hot-seat Orks vs Custodes play-test, round 2
// Command phase (__game.getState()), where every objective stayed uncontrolled all game.
//
// The @w40k/net Room restored a rejected action's state from a structuredClone, which turns the Godot
// value classes into plain objects; missions/util.ts polygonPx read the plain {data} form as no
// polygon at all, so every objective in an area piece had an empty host area (11e 14.01) and no model
// was ever in range. Godot holds the polygon as a PackedVector2Array: the same state with the class
// restored is the reference, and both forms must give the same control (the class form's control is
// the Godot-verified one: test/objective-gap-goldens, new-game-mission goldens).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { createContext } from '../src/core/index.ts';
import { checkAllObjectives } from '../src/missions/control.ts';
import { polygonPx, stateTerrainPieces } from '../src/missions/util.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { stampTokenLoadouts } from '../src/replay/token-stamping.ts';
import { SeedSource } from '../src/rng/index.ts';
import { GodotPackedVector2Array, GodotVector2 } from '../src/state/schema.ts';

type Obj = { [k: string]: any };

const FIXTURE = join(import.meta.dirname, 'fixtures', 'z1-oc-cloned-terrain-r2.json.gz');
const data = nodeEngineData();

function load(): Obj {
  const s = JSON.parse(gunzipSync(readFileSync(FIXTURE)).toString()) as Obj;
  stampTokenLoadouts(s as never, data.loadout);
  return s;
}

/** The same state with every terrain polygon back in Godot's PackedVector2Array form. */
function revived(s: Obj): Obj {
  for (const f of s.board.terrain_features as Obj[]) {
    f.polygon = new GodotPackedVector2Array((f.polygon.data as Obj[]).map((p) => new GodotVector2(p.x, p.y)));
  }
  return s;
}

const ctx = () => createContext({ data, seeds: new SeedSource({ testModeSeed: 1 }) } as never);

test('polygonPx reads the structured-clone {data} form as the PackedVector2Array it was', () => {
  const pts = [new GodotVector2(160, 660), new GodotVector2(160, 200), new GodotVector2(440, 200)];
  const cls = polygonPx(new GodotPackedVector2Array(pts));
  assert.equal(cls.length, 3);
  assert.deepEqual(polygonPx(structuredClone(new GodotPackedVector2Array(pts))), cls);
  assert.deepEqual(polygonPx(pts.map((p) => ({ x: p.x, y: p.y }))), cls);
});

test('Z1 R2: terrain polygons in the {data} form give the same pieces and control as Godot\'s class form', () => {
  const cloned = load();
  assert.ok(!(cloned.board.terrain_features[0].polygon instanceof GodotPackedVector2Array) && Array.isArray(cloned.board.terrain_features[0].polygon.data), 'fixture holds the {data} form');
  const reference = revived(load());
  assert.deepEqual(stateTerrainPieces(cloned), stateTerrainPieces(reference));
  assert.ok(stateTerrainPieces(cloned).every((p) => p.polygon.length >= 3), 'every piece keeps its polygon');

  const got = checkAllObjectives(cloned, ctx());
  const want = checkAllObjectives(reference, ctx());
  assert.deepEqual(got.control, want.control);
  assert.deepEqual(got.contested, want.contested);
  // Deffkoptas (P1, OC 2) inside area-large-29 hosting obj_home_1; the Telemon (P2, OC 4) and the
  // Caladius (P2, OC 4) inside area-large-30 hosting obj_home_2 (Z1's measurements).
  assert.equal(got.control.obj_home_1, 1);
  assert.equal(got.control.obj_home_2, 2);
});
