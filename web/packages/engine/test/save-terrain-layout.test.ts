// loadSave with LoadOptions.layouts reloads a save's board.terrain_layout as Godot does
// (GameState.load_from_snapshot -> TerrainManager.load_terrain_layout, which mirrors the
// features into board.terrain; then board.terrain_features = a copy when any were loaded).
// Oracle: the terrain Godot had loaded for each test save, recorded by
// 40k/tools/parity/export_actions_goldens.gd (Y1) as each board's `terrain`
// (TerrainManager.terrain_features as id / type / piece_class / position / polygon).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

type Obj = { [k: string]: any };

const golden = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-actions-11e.json.gz', import.meta.url))).toString('utf8')) as Obj;

/** export_actions_goldens.gd _terrain_view over TS features (PackedVector2Array of Vector2, or a dict-form array). */
function view(features: unknown[]): Obj[] {
  const xy = (p: any): Obj => ({ x: Math.fround(Number(p?.x ?? 0)), y: Math.fround(Number(p?.y ?? 0)) });
  return features.map((t: any) => {
    const poly = Array.isArray(t?.polygon?.data) ? t.polygon.data : Array.isArray(t?.polygon) ? t.polygon : [];
    return { id: String(t?.id ?? ''), type: String(t?.type ?? ''), piece_class: String(t?.piece_class ?? ''), position: xy(t?.position), polygon: poly.map(xy) };
  });
}
const godotView = (terrain: Obj[]): Obj[] => terrain.map((t) => ({ ...t, position: { x: Math.fround(t.position.x), y: Math.fround(t.position.y) }, polygon: t.polygon.map((q: Obj) => ({ x: Math.fround(q.x), y: Math.fround(q.y) })) }));

test('loadSave + layouts: every golden save gets the terrain Godot loaded (a named layout reloaded, as TerrainManager does)', () => {
  const layouts = nodeEngineData().terrainLayouts!;
  const seen = new Map<string, Obj[]>();
  for (const b of golden.boards as Obj[]) if (!seen.has(b.save)) seen.set(b.save, b.terrain);
  let reloaded = 0;
  for (const [save, terrain] of seen) {
    const bytes = readFileSync(new URL(`tests/saves/${save}`, REPO_40K));
    const r = loadSave(bytes, { codec: nodeGzipCodec, layouts }) as Obj;
    assert.ok(r.ok, save);
    const board = r.state.board ?? {};
    assert.deepEqual(view(board.terrain_features ?? []), godotView(terrain), `${save}: board.terrain_features as Godot loaded them`);
    if (r.notes.terrainLayoutLoaded !== undefined) {
      reloaded++;
      assert.equal(r.notes.terrainLayoutReload, undefined, `${save}: no reload note once loaded`);
      assert.deepEqual(view(board.terrain ?? []), godotView(terrain), `${save}: TerrainManager's board.terrain mirror`);
      // Without the layouts the saved features stay (and the note says Godot would reload).
      const plain = loadSave(bytes, { codec: nodeGzipCodec }) as Obj;
      assert.equal(plain.notes.terrainLayoutReload, r.notes.terrainLayoutLoaded);
    }
  }
  assert.ok(reloaded >= 2, `saves with a terrain_layout reloaded: ${reloaded}`);
});
