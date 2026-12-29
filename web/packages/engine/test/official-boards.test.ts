// The official boards (Warhammer Event Companion v1.4, pages 12 to 14: Take and Hold vs Purge the Foe, Layouts A, B and
// C) against facts read off the cards, and what the engine makes of them: two central objectives, the cards'
// territories, and Godot's own layouts left alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { OFFICIAL_BOARDS } from '../src/data/terrain/index.ts';
import { newGameState } from '../src/phases/setup/new-game.ts';
import { buildObjectives } from '../src/missions/objectives.ts';
import { boardTerritoryPx, polygonsOverlapPx } from '../src/missions/zones.ts';
import { centralObjectiveIds11e, mmView } from '../src/missions/primary/helpers.ts';
import { evaluatePrimaryRule11e } from '../src/missions/primary/rules.ts';
import { checkUnitOutsideOwnTerritory } from '../src/missions/secondary/conditions.ts';
import { isPointInPolygonPx } from '../src/geometry/godot2d.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const data = nodeEngineData();
const ID = (l: string): string => `ec14_take_and_hold_vs_purge_the_foe_${l}`;
const LETTERS = ['a', 'b', 'c'];
const areas = (l: string): Dict[] => OFFICIAL_BOARDS[ID(l)].pieces.filter((p: Dict) => p.piece_class === 'area');
const has = (l: string, kind: string, x: number, y: number, tol = 0.15): boolean => areas(l).some((p) => p.id.startsWith(`area-${kind}`) && p.polygon.some((q: number[]) => Math.hypot(q[0] - x, q[1] - y) <= tol));
const wall = (l: string, art: string, x: number, y: number): boolean => OFFICIAL_BOARDS[ID(l)].pieces.some((p: Dict) => p.id.startsWith(`ruin-${art}-`) && Math.hypot(p.polygon[0][0] - x, p.polygon[0][1] - y) <= 0.5);
const state = (l: string): Dict => newGameState({ zones: data.deploymentZones, layouts: data.terrainLayouts, terrainLayout: ID(l), deploymentType: OFFICIAL_BOARDS[ID(l)].recommended_deployments[0], armies: {} } as never) as Dict;

test('the web game offers Layouts A, B and C for the matchup, either way round; other matchups keep their layouts', () => {
  const T = data.terrainLayouts;
  for (const [p, q] of [['take_and_hold', 'purge_the_foe'], ['purge_the_foe', 'take_and_hold']]) assert.deepEqual(T.getBoardsForMatchup(p, q).map((m) => [m.id, ...(m.recommended_deployments as string[])]), [[ID('a'), 'hammer_anvil'], [ID('b'), 'search_and_destroy'], [ID('c'), 'sweeping_engagement']]);
  assert.deepEqual(T.getBoardsForMatchup('take_and_hold', 'disruption'), T.getLayoutsForMatchup('take_and_hold', 'disruption'));
});

test("Godot's layouts are untouched: same ids, same list, same terrain", () => {
  const T = data.terrainLayouts;
  assert.equal(T.getAllLayoutIds().some((id) => id.startsWith('ec14')), false);
  assert.deepEqual(T.getLayoutsForMatchup('take_and_hold', 'purge_the_foe').map((m) => m.id), [1, 2, 3].map((n) => `take_and_hold_vs_purge_the_foe_${n}`));
  const old = T.load('take_and_hold_vs_purge_the_foe_1');
  assert.equal(old.layout_objectives.length, 5);
  assert.equal(old.territories, undefined);
});

test('every board: the kit of page 7, both halves the same, every wall on its area', () => {
  for (const l of LETTERS) {
    const b = OFFICIAL_BOARDS[ID(l)];
    const count = (re: RegExp): number => b.pieces.filter((p: Dict) => re.test(p.id)).length;
    // page 7: 6x4 x4, 10x2.5 x2, 6x2 x4, 7x11.5 x4, 8x11.5 polygon x2
    assert.deepEqual([/^area-medium/, /^area-long/, /^area-short/, /^area-large/, /^area-trapezoid/].map(count), [4, 2, 4, 4, 2], l);
    assert.deepEqual([/^ruin-ab/, /^ruin-cd/, /^ruin-ef/, /^ruin-gh/, /^ruin-short/, /^ruin-tiny/, /^generator/, /^catwalk/, /^pipe/, /^gantry/, /^barricade/].map(count), [2, 2, 2, 2, 6, 2, 2, 2, 2, 2, 4], l);
    for (const p of b.pieces as Dict[]) {
      const turned = p.polygon.map(([x, y]: number[]) => [44 - x, 60 - y]);
      const twin = (b.pieces as Dict[]).some((q) => q.polygon.length === turned.length && q.id.replace(/\d+$/, '') === p.id.replace(/\d+$/, '') && turned.every((t: number[]) => q.polygon.some((u: number[]) => Math.hypot(u[0] - t[0], u[1] - t[1]) < 0.02)));
      assert.ok(twin, `${l} ${p.id}: a twin half a turn away`);
      if (!p.id.startsWith('ruin-')) continue;
      const area = b.pieces.find((q: Dict) => q.id === p.parent_area_id).polygon.map(([x, y]: number[]) => ({ x, y }));
      for (const [x, y] of p.polygon) {
        const near = [[0, 0], [0.15, 0], [-0.15, 0], [0, 0.15], [0, -0.15]].some(([dx, dy]) => isPointInPolygonPx({ x: x + dx, y: y + dy } as never, area));
        assert.ok(near, `${l} ${p.id}: corner ${x},${y} on ${p.parent_area_id}`);
      }
    }
  }
});

test('the distances printed on the cards', () => {
  // [kind, x, y] of labelled corners: the whole numbers are the ones printed on the card, the rest is as drawn
  const A: Array<[string, number, number]> = [['large', 2, 34], ['trapezoid', 15, 24], ['trapezoid', 26.33, 22], ['medium', 27, 9], ['long-line', 27, 44], ['large', 39, 53], ['medium', 35, 41], ['short-line', 39, 9], ['short-line', 40, 33]];
  const B: Array<[string, number, number]> = [['large', 40, 7], ['large', 40, 14], ['trapezoid', 26, 21], ['trapezoid', 29, 32], ['medium', 40, 34], ['short-line', 34, 40], ['medium', 28, 45], ['short-line', 22, 51], ['large', 39, 43.5], ['large', 39, 55], ['long-line', 5, 42]];
  const C: Array<[string, number, number]> = [['large', 27, 5], ['large', 34, 5], ['short-line', 40, 16.68], ['trapezoid', 30, 23], ['medium', 5, 22.79], ['medium', 10, 26.29], ['long-line', 6, 36], ['trapezoid', 28, 34.32], ['large', 39, 43.5], ['large', 32, 55], ['large', 39, 55]];
  for (const [l, want] of [['a', A], ['b', B], ['c', C]] as const) for (const [kind, x, y] of want) assert.ok(has(l, kind, x, y, 0.2), `layout ${l}: a ${kind} corner at ${x}, ${y}`);
});

test('the ruin walls stand in the corners the cards draw them in', () => {
  // the outer corner of each lettered or light wall in the top half (the other half is its twin)
  assert.ok(wall('a', 'cd', 16.3, 13.8) && wall('a', 'short', 8.3, 13.6) && wall('a', 'ef', 30.5, 26) && wall('a', 'gh', 41.6, 19.4) && wall('a', 'ab', 15.5, 24.3) && wall('a', 'tiny', 26.4, 22.1), 'A');
  assert.ok(wall('b', 'cd', 11.6, 16.2) && wall('b', 'short', 11.5, 5.2) && wall('b', 'ef', 28.7, 13.7) && wall('b', 'gh', 39.8, 7.2) && wall('b', 'ab', 25.9, 21.1) && wall('b', 'tiny', 28.9, 32), 'B');
  assert.ok(wall('c', 'cd', 11.9, 16.5) && wall('c', 'short', 11.6, 5.4) && wall('c', 'ef', 27.2, 5.4) && wall('c', 'gh', 33.6, 16.3) && wall('c', 'ab', 29.8, 23.2) && wall('c', 'tiny', 27.9, 34.1), 'C');
});

test('six objectives: two home, two expansion, two central, each on the area its icon marks', () => {
  for (const l of LETTERS) {
    const s = state(l);
    const objs = buildObjectives(s, '', data.terrainLayouts.load(ID(l)).layout_objectives);
    const count = (d: string): number => objs.filter((o) => o.designation === d).length;
    assert.deepEqual([count('home'), count('expansion'), count('central')], [2, 2, 2], l);
    for (const o of objs) assert.match(o.source_pieces.join(), o.designation === 'central' ? /^area-trapezoid-\d$/ : /^area-large-\d+$/, `${l} ${o.id}`);
    s.board.objectives = objs;
    assert.equal(centralObjectiveIds11e(s as never).length, 2);
    for (const p of [1, 2]) {
      const zone = s.board.deployment_zones.find((z: Dict) => z.player === p).poly.map((q: Dict) => ({ x: q.x * 40, y: q.y * 40 }));
      assert.ok(isPointInPolygonPx(objs.find((o) => o.zone === `player${p}`)!.position, zone), `${l}: player ${p}'s home objective in their zone`);
    }
  }
});

test('the territories are the halves the cards draw', () => {
  const at = (l: string, x: number, y: number): number => [1, 2].find((p) => isPointInPolygonPx({ x: x * 40, y: y * 40 } as never, boardTerritoryPx(state(l), p)!))!;
  assert.deepEqual([at('a', 5, 29), at('a', 40, 31)], [1, 2]);
  assert.deepEqual([at('b', 40, 3), at('b', 40, 8), at('b', 3, 50), at('b', 6, 55)], [1, 2, 1, 2], 'corner to corner');
  assert.deepEqual([at('c', 24, 1), at('c', 24, 15), at('c', 20, 45), at('c', 18.5, 59)], [2, 1, 2, 2], 'one straight line');
  assert.deepEqual([at('c', 22.9, 20), at('c', 23.1, 20)], [2, 1], 'the line passes 23" at 20" down');
});

test('polygonsOverlapPx: apart, crossing without a corner inside, one inside the other', () => {
  const r = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x, y })) as never;
  assert.equal(polygonsOverlapPx(r(0, 0, 10, 10), r(20, 0, 30, 10)), false);
  assert.equal(polygonsOverlapPx(r(0, 4, 10, 6), r(4, 0, 6, 10)), true);
  assert.equal(polygonsOverlapPx(r(0, 0, 10, 10), r(4, 4, 6, 6)), true);
});

// ---- scoring on two central objectives ("You control one or more central objectives", both mission cards)

const held = (control: Dict, primary: Dict = {}): Dict => {
  const s = state('a');
  s.board.objectives = buildObjectives(s, '', data.terrainLayouts.load(ID('a')).layout_objectives);
  s.mission_manager = { ...(s.mission_manager ?? {}), objective_control_state: control, removed_objectives: [], primary_state_11e: { '1': primary, '2': {} }, player_primary_missions: { '1': {}, '2': {} } };
  return s;
};
const vp = (s: Dict, rule: Dict): number => evaluatePrimaryRule11e(mmView(s as never), 1, rule, 2);

test('holding either central objective scores, holding both scores once', () => {
  const rule = { when: 'eot', type: 'hold_central', vp: 3 };
  assert.deepEqual([{}, { obj_center_1: 1 }, { obj_center_2: 1 }, { obj_center_1: 1, obj_center_2: 1 }, { obj_center_1: 2, obj_nml_1: 1 }].map((c) => vp(held(c), rule)), [0, 3, 3, 3, 0]);
});

test('"one or more central objectives and one or more expansion objectives": the second central is not an expansion', () => {
  const rule = { when: 'eot', type: 'hold_central_plus_nml', vp: 3 };
  assert.deepEqual([{ obj_center_1: 1, obj_center_2: 1 }, { obj_center_2: 1, obj_nml_1: 1 }, { obj_nml_1: 1, obj_nml_2: 1 }].map((c) => vp(held(c), rule)), [0, 3, 0]);
});

test('Vital Link: only the markers on central objectives you control count (Event Companion FAQ)', () => {
  const rule = { when: 'eot', type: 'central_operation_markers', vp: 2, vp_per_marker: 1 };
  const markers = { operation_markers: 3, operation_markers_at: { obj_center_1: 2, obj_center_2: 1 } };
  assert.deepEqual([{ obj_center_1: 1 }, { obj_center_2: 1 }, { obj_center_1: 1, obj_center_2: 1 }, {}].map((c) => vp(held(c, markers), rule)), [4, 3, 5, 0]);
});

test('Outflank and Beacon read the real territory: Layout B is split corner to corner', () => {
  // (40, 12) is in the defender's half; the old rule took the top half of the board for the attacker's
  const s = state('b');
  s.units = { U: { id: 'U', owner: 1, status: 2, meta: { keywords: ['INFANTRY'] }, flags: {}, models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: 40 * 40, y: 12 * 40 } }] } };
  const move = (x: number, y: number): Dict => ({ ...s, units: { U: { ...s.units.U, models: [{ ...s.units.U.models[0], position: { x: x * 40, y: y * 40 } }] } } });
  const beacon = (st: Dict): boolean => checkUnitOutsideOwnTerritory({ state: st } as never, 1, {}, { mission_data: { beacon_unit_id: 'U' } });
  assert.deepEqual([beacon(s), beacon(move(40, 3)), beacon(move(3, 50)), beacon(move(10, 55))], [true, false, false, true]);
});
