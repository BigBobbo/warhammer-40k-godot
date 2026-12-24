// One-board S3 gate and decision D2 (.llm/one-board-plan.md "S3 finding"): the calc's own table geometry (the official
// Event Companion layouts, @w40k/data/terrain-11e) through the engine (src/enginegeo.mjs).
//   S3: for every layout, the shared board's map (calcMapView -> @w40k/board calcBoardView) = the zones / terrain /
//       objectives boardview.mjs draws (DEPLOYMENTS[l.deployment].zones, l.pieces, l.objectives), in board px (x 40).
//   D2: a game / what-if started from a calc live table plays on the calc's table: its terrain, objectives and zones,
//       and keeps them while the engine plays a turn with its default (Godot) data.
// Run: node --test web/apps/calc/tests/calc-enginegeo.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const { LAYOUTS, DEPLOYMENTS } = await import('@w40k/data/terrain-11e');
const G = await import('../src/enginegeo.mjs');
const { startPhase, dispatch } = await import('@w40k/engine/core');
const { createEngineContext } = await import('@w40k/engine/engine-context');
const { nodeEngineData } = await import('@w40k/engine/replay/node-data');

// The engine keeps positions as float32 px: a calc coordinate (2 decimals) comes back within float32 rounding.
const TOL = 1e-4;
const near = (a, b) => Math.abs(a - b) <= TOL;
const polyEq = (calc, px) => calc.length === px.length && calc.every(([x, y], i) => near(px[i].x / 40, x) && near(px[i].y / 40, y));
const pxPoint = (p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : { x: Number(p.x), y: Number(p.y) });

test('S3 gate: every layout\'s map on the shared board = the calc\'s own zones, terrain and objectives (x 40)', () => {
  assert.equal(LAYOUTS.length, 45);
  for (const l of LAYOUTS) {
    const v = G.calcMapView(l.id);
    const zones = DEPLOYMENTS[l.deployment].zones;
    assert.equal(v.zones.length, zones.length, `${l.id}: zone count`);
    for (const z of zones) assert.ok(v.zones.some((w) => w.player === z.player && polyEq(z.poly, w.points)), `${l.id}: zone of player ${z.player}`);
    assert.deepEqual(v.terrain.map((t) => t.id), l.pieces.map((p) => p.id), `${l.id}: the same pieces, in order`);
    v.terrain.forEach((t, i) => {
      const p = l.pieces[i];
      assert.ok(polyEq(p.poly, t.points), `${l.id} ${p.id}: polygon`);
      assert.equal(t.category, p.cat ?? '', `${l.id} ${p.id}: category`);
      assert.equal(t.heightCategory, p.height ?? 'tall', `${l.id} ${p.id}: height`);
    });
    assert.deepEqual(v.objectives.map((o) => o.id), l.objectives.map((o) => o.id), `${l.id}: the same objectives`);
    v.objectives.forEach((o, i) => assert.ok(near(o.x / 40, l.objectives[i].x) && near(o.y / 40, l.objectives[i].y), `${l.id} ${o.id}: position`));
  }
});

test('the engine files written from terrain-11e load back to the calc\'s pieces (every field the mapping carries)', () => {
  const g = G.calcEngineGeometry();
  for (const l of LAYOUTS) {
    const loaded = g.terrainLayouts.load(l.id);
    assert.equal(loaded.current_layout, l.id);
    assert.equal(loaded.terrain_features.length, l.pieces.length);
    loaded.terrain_features.forEach((f, i) => {
      const p = l.pieces[i];
      assert.equal(f.id, p.id);
      assert.equal(f.piece_class, p.cls, `${l.id} ${p.id}: class`);
      assert.deepEqual([...f.traits], p.traits ?? [], `${l.id} ${p.id}: traits`);
      assert.equal(f.parent_area_id ?? null, p.parent ?? null, `${l.id} ${p.id}: parent`);
      assert.equal(f.link_group ?? null, p.link ?? null, `${l.id} ${p.id}: link`);
      assert.equal(f.height_inches ?? null, p.h ?? null, `${l.id} ${p.id}: height inches`);
    });
    assert.deepEqual(loaded.layout_objectives.map((o) => [o.id, ...o.position, o.zone, o.source_pieces]), l.objectives.map((o) => [o.id, o.x, o.y, o.zone, o.host]));
  }
});

const fixture = (name) => JSON.parse(gunzipSync(readFileSync(fileURLToPath(new URL(`../../../packages/whatif/test/fixtures/calc-live-${name}.json.gz`, import.meta.url)))).toString());

for (const name of ['orks-vs-custodes', 'ironhands-vs-wolves']) {
  test(`D2 ${name}: a game started from the calc table is on the calc's table, and stays on it through a turn`, () => {
    const table = fixture(name);
    const l = LAYOUTS.find((x) => x.id === table.layout);
    const { state } = G.calcEngineState(table, 'calc-d2-test');
    const board = state.board;
    assert.equal(board.layout_source, G.CALC_LAYOUT_SOURCE);
    assert.equal(board.terrain_layout, l.id);
    assert.deepEqual(board.terrain_features.map((f) => f.id), l.pieces.map((p) => p.id), 'terrain: the calc pieces');
    board.terrain_features.forEach((f, i) => assert.ok(polyEq(l.pieces[i].poly, (f.polygon.data ?? f.polygon).map(pxPoint)), `${f.id}: the calc polygon`));
    const objectives = () => state.board.objectives.map((o) => { const p = pxPoint(o.position); return [o.id, Math.round(p.x / 40 * 100) / 100, Math.round(p.y / 40 * 100) / 100]; });
    const want = l.objectives.map((o) => [o.id, o.x, o.y]);
    assert.deepEqual(objectives(), want, 'objectives: the calc objectives, placed with the table');
    const zones = DEPLOYMENTS[table.deployment].zones;
    for (const z of zones) assert.ok(board.deployment_zones.some((w) => w.player === z.player && w.poly.length === z.poly.length && z.poly.every(([x, y], i) => near(pxPoint((w.poly.data ?? w.poly)[i]).x, x) && near(pxPoint((w.poly.data ?? w.poly)[i]).y, y))), `zone of player ${z.player}`);

    // Play the turn with the engine's default data (Godot's layouts): the calc's objectives and terrain stay.
    const ctx = createEngineContext(nodeEngineData(), { initialState: state, rng: { testModeSeed: 4242, counter: 0 } }, { windowDecider: { decide: () => ({ use: false }) } });
    const terrainBefore = JSON.stringify(board.terrain_features);
    let steps = 0;
    const run = (f) => { try { const r = f(); steps += r.success ? 1 : 0; return r.success; } catch { return false; } };
    if (run(() => startPhase(ctx, state))) {
      for (const type of ['END_COMMAND', 'END_MOVEMENT', 'END_SHOOTING', 'END_CHARGE', 'END_FIGHT', 'END_SCORING']) if (!run(() => dispatch(ctx, state, { type, player: Number(state.meta.active_player) }))) break;
    }
    assert.ok(steps >= 2, `the engine played the table (${steps} steps)`);
    assert.deepEqual(objectives(), want, 'objectives after the turn: still the calc\'s');
    assert.equal(JSON.stringify(state.board.terrain_features), terrainBefore, 'terrain after the turn: unchanged');
  });
}
