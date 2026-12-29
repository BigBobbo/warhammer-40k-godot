// The official boards (Warhammer Event Companion v1.4, pages 9 to 53: Layouts A, B and C of the fifteen matchups) against
// facts read off the cards, and what the engine makes of them: one to three central objectives, the cards' territories,
// and Godot's own layouts left alone. Layouts A, B and C of Take and Hold vs Purge the Foe go by their letter alone here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { OFFICIAL_BOARDS } from '../src/data/terrain/index.ts';
import { newGameState } from '../src/phases/setup/new-game.ts';
import { areaInDeploymentZone, areaInTerritory, areaObjective, officialAreas } from '../src/missions/areas.ts';
import { buildObjectives } from '../src/missions/objectives.ts';
import { boardTerritoryPx, polygonsOverlapPx } from '../src/missions/zones.ts';
import { boobyTrapCandidates11e, centralObjectiveIds11e, enemyWhollyInMyDz11e, mmView, objectiveInEnemyTerritory11e, playerModelInTerrain11e, relicEligibleFeatures11e, unitTerrainAreaInEnemyTerritory11e, vanguardAreaHeld11e } from '../src/missions/primary/helpers.ts';
import { evaluatePrimaryRule11e } from '../src/missions/primary/rules.ts';
import { checkUnitOutsideOwnTerritory } from '../src/missions/secondary/conditions.ts';
import { isPointInPolygonPx } from '../src/geometry/godot2d.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const data = nodeEngineData();
const ID = (l: string): string => (l.length === 1 ? `ec14_take_and_hold_vs_purge_the_foe_${l}` : `ec14_${l}`);
const [TH, PF, DI, RE, PA] = ['take_and_hold', 'purge_the_foe', 'disruption', 'reconnaissance', 'priority_assets'];
// the fifteen matchups in the order of the document, three pages each from page 9
const MATCHUPS = [[TH, TH], [TH, PF], [TH, DI], [TH, RE], [TH, PA], [PF, PF], [DI, PF], [PF, RE], [PF, PA], [DI, DI], [DI, RE], [DI, PA], [RE, RE], [PA, RE], [PA, PA]];
const PAGES = MATCHUPS.flatMap((m, i) => ['a', 'b', 'c'].map((l, j) => ({ page: 9 + 3 * i + j, key: `${m.join('_vs_')}_${l}` })));
const onPage = (page: number): string => PAGES[page - 9].key;
const LETTERS = ['a', 'b', 'c'];
const areas = (l: string): Dict[] => OFFICIAL_BOARDS[ID(l)].pieces.filter((p: Dict) => p.piece_class === 'area');
const has = (l: string, kind: string, x: number, y: number, tol = 0.15): boolean => areas(l).some((p) => p.id.startsWith(`area-${kind}`) && p.polygon.some((q: number[]) => Math.hypot(q[0] - x, q[1] - y) <= tol));
const wall = (l: string, art: string, x: number, y: number): boolean => OFFICIAL_BOARDS[ID(l)].pieces.some((p: Dict) => p.id.startsWith(`ruin-${art}-`) && Math.hypot(p.polygon[0][0] - x, p.polygon[0][1] - y) <= 0.5);
const state = (l: string): Dict => newGameState({ zones: data.deploymentZones, layouts: data.terrainLayouts, terrainLayout: ID(l), deploymentType: OFFICIAL_BOARDS[ID(l)].recommended_deployments[0], armies: {} } as never) as Dict;

test('the web game offers Layouts A, B and C for the matchup, either way round, and of every other matchup', () => {
  const T = data.terrainLayouts;
  for (const [p, q] of [['take_and_hold', 'purge_the_foe'], ['purge_the_foe', 'take_and_hold']]) assert.deepEqual(T.getBoardsForMatchup(p, q).map((m) => [m.id, ...(m.recommended_deployments as string[])]), [[ID('a'), 'hammer_anvil'], [ID('b'), 'search_and_destroy'], [ID('c'), 'sweeping_engagement']]);
  assert.equal(Object.keys(OFFICIAL_BOARDS).length, 45);
  // the deployments as the cards colour them, page 9 on
  const [TP, SD, DW, HA, SE, CB] = ['tipping_point', 'search_and_destroy', 'dawn_of_war', 'hammer_anvil', 'sweeping_engagement', 'crucible_of_battle'];
  const zones = [TP, SD, DW, HA, SD, SE, HA, CB, SE, TP, SD, DW, CB, HA, DW, SD, TP, SE, SD, TP, SE, HA, CB, DW, HA, SD, DW, CB, TP, SE, TP, SD, SE, SD, TP, SE, TP, CB, SE, CB, TP, SE, TP, CB, SE];
  for (const [i, [p, q]] of MATCHUPS.entries()) {
    const want = [0, 1, 2].map((j) => [ID(PAGES[3 * i + j].key), zones[3 * i + j], `Warhammer Event Companion v1.4, page ${9 + 3 * i + j}`]);
    for (const pair of [[p, q], [q, p]]) assert.deepEqual(T.getBoardsForMatchup(pair[0], pair[1]).map((m) => [m.id, ...(m.recommended_deployments as string[]), m.description]), want);
  }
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
  for (const { key: l } of PAGES) {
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
      const host = b.pieces.find((q: Dict) => q.id === p.parent_area_id);
      const ground = b.pieces.filter((q: Dict) => q === host || (host.link_group && q.link_group === host.link_group)).map((q: Dict) => q.polygon.map(([x, y]: number[]) => ({ x, y })));
      for (const [x, y] of p.polygon) {
        const near = [[0, 0], [0.15, 0], [-0.15, 0], [0, 0.15], [0, -0.15]].some(([dx, dy]) => ground.some((g: Dict[]) => isPointInPolygonPx({ x: x + dx, y: y + dy } as never, g as never)));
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

test('two or more labelled corners on every other card', () => {
  const CARDS: { [page: number]: Array<[string, number, number]> } = {
    9: [['trapezoid', 27.75, 35], ['medium', 17, 51], ['large', 4, 47]], 10: [['large', 35, 5], ['large', 33, 57]], 11: [['large', 30, 9], ['trapezoid', 27, 45]],
    15: [['large', 2, 40], ['large', 16, 9], ['medium', 40, 49]], 16: [['large', 5, 4], ['large', 36, 7], ['trapezoid', 27, 21]], 17: [['large', 34, 5], ['trapezoid', 12, 36]],
    18: [['large', 4, 47], ['medium', 30, 45], ['trapezoid', 27, 24.25]], 19: [['large', 9, 55], ['medium', 18, 51]], 20: [['large', 31, 5], ['large', 4, 7], ['medium', 36, 36]],
    21: [['trapezoid', 18, 41], ['large', 7, 51]], 22: [['large', 3, 41], ['medium', 12, 40]], 23: [['large', 14, 55], ['medium', 40, 7]],
    24: [['medium', 40, 15], ['medium', 7, 55]], 25: [['large', 2, 46], ['medium', 40, 41]], 26: [['large', 18, 21], ['medium', 32, 4]],
    27: [['large', 8, 53], ['large', 39, 55]], 28: [['large', 4, 46], ['medium', 35, 36]], 29: [['trapezoid', 15, 38], ['large', 22, 56]],
    30: [['trapezoid', 26, 31], ['large', 4, 41]], 31: [['large', 8, 51], ['medium', 39, 23]], 32: [['trapezoid', 27, 20], ['large', 40, 45]],
    33: [['large', 3, 41], ['trapezoid', 31, 34]], 34: [['trapezoid', 22, 22], ['large', 4, 46]], 35: [['large', 31, 4], ['trapezoid', 17, 21]],
    36: [['large', 8, 53], ['trapezoid', 29, 32]], 37: [['large', 4, 46], ['large', 38, 55]], 38: [['large', 22, 5], ['medium', 40, 8]],
    39: [['large', 25, 18], ['trapezoid', 15, 46]], 40: [['large', 31, 17], ['trapezoid', 6, 56]], 41: [['large', 24, 42], ['trapezoid', 33, 4]],
    42: [['large', 7, 55], ['medium', 17, 41]], 43: [['large', 4, 46], ['medium', 19, 24]], 44: [['large', 10, 56], ['medium', 31, 19]],
    45: [['large', 4, 46], ['trapezoid', 18, 22]], 46: [['large', 8, 53], ['trapezoid', 29, 36]], 47: [['large', 22, 5], ['trapezoid', 14, 37]],
    48: [['trapezoid', 27, 35.75], ['large', 8, 54]], 49: [['trapezoid', 16.25, 35], ['large', 5, 47]], 50: [['large', 35, 4], ['trapezoid', 17, 35.75]],
    51: [['large', 4, 46], ['medium', 18, 33]], 52: [['large', 8, 52], ['medium', 18, 33]], 53: [['medium', 19, 34], ['large', 33, 4]],
  };
  assert.equal(Object.keys(CARDS).length, 42);
  const off = Object.entries(CARDS).flatMap(([page, want]) => want.filter(([k, x, y]) => !has(onPage(+page), k, x, y, 0.3)).map((w) => `page ${page}: ${w.join(' ')}`));
  assert.deepEqual(off, []);
});

test('the bases a card joins with the open eye are one terrain area, all others are areas of their own', () => {
  // open eyes counted on each card, page 9 on
  const eyes = [3, 3, 1, 2, 0, 2, 2, 4, 2, 3, 3, 1, 4, 2, 2, 2, 2, 4, 2, 2, 0, 2, 4, 4, 4, 0, 2, 5, 3, 1, 2, 0, 0, 4, 2, 4, 2, 4, 0, 5, 3, 5, 5, 3, 1];
  for (const [i, { key, page }] of PAGES.entries()) {
    const groups: { [k: string]: Dict[] } = {};
    for (const a of areas(key)) if (a.link_group) (groups[a.link_group] ??= []).push(a);
    assert.deepEqual(Object.values(groups).map((g) => g.length), Array(eyes[i]).fill(2), `page ${page}`);
    const px = (a: Dict): never => a.polygon.map(([x, y]: number[]) => ({ x, y })) as never;
    // half an inch of play: the cards draw a joined pair touching, the printed distances leave some of them a gap
    for (const [g, h] of Object.values(groups)) assert.ok([-0.5, 0, 0.5].some((dx) => [-0.5, 0, 0.5].some((dy) => polygonsOverlapPx(px({ polygon: g.polygon.map(([x, y]: number[]) => [x + dx, y + dy]) }), px(h)))), `page ${page}: ${g.id} touches ${h.id}`);
  }
});

test('the ruin walls stand in the corners the cards draw them in', () => {
  // the outer corner of each lettered or light wall in the top half (the other half is its twin)
  assert.ok(wall('a', 'cd', 16.3, 13.8) && wall('a', 'short', 8.3, 13.6) && wall('a', 'ef', 30.5, 26) && wall('a', 'gh', 41.6, 19.4) && wall('a', 'ab', 15.5, 24.3) && wall('a', 'tiny', 26.4, 22.1), 'A');
  assert.ok(wall('b', 'cd', 11.6, 16.2) && wall('b', 'short', 11.5, 5.2) && wall('b', 'ef', 28.7, 13.7) && wall('b', 'gh', 39.8, 7.2) && wall('b', 'ab', 25.9, 21.1) && wall('b', 'tiny', 28.9, 32), 'B');
  assert.ok(wall('c', 'cd', 11.9, 16.5) && wall('c', 'short', 11.6, 5.4) && wall('c', 'ef', 27.2, 5.4) && wall('c', 'gh', 33.6, 16.3) && wall('c', 'ab', 29.8, 23.2) && wall('c', 'tiny', 27.9, 34.1), 'C');
});

test('the objectives each card marks: home, expansion and central, each on the area its icon stands on', () => {
  // central icons on each card, page 9 on; page 51 has no expansion icon
  const central = [1, 1, 1, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 3, 1, 1];
  for (const [i, { key, page }] of PAGES.entries()) {
    const s = state(key);
    const objs = buildObjectives(s, '', data.terrainLayouts.load(ID(key)).layout_objectives);
    const count = (d: string): number => objs.filter((o) => o.designation === d).length;
    assert.deepEqual([count('home'), count('expansion'), count('central')], [2, page === 51 ? 0 : 2, central[i]], `page ${page}`);
    if (page >= 12 && page <= 14) for (const o of objs) assert.match(o.source_pieces.join(), o.designation === 'central' ? /^area-trapezoid-\d$/ : /^area-large-\d+$/, `${page} ${o.id}`);
    s.board.objectives = objs;
    assert.equal(centralObjectiveIds11e(s as never).length, central[i], `page ${page}`);
    for (const o of objs) {
      // an objective on a joined area has the whole of it
      const link = areas(key).find((a) => a.id === o.source_pieces[0])!.link_group;
      assert.deepEqual([...o.source_pieces].sort(), areas(key).filter((a) => (link ? a.link_group === link : a.id === o.source_pieces[0])).map((a) => a.id).sort(), `page ${page} ${o.id}`);
    }
    for (const p of [1, 2]) {
      const zone = s.board.deployment_zones.find((z: Dict) => z.player === p).poly.map((q: Dict) => ({ x: q.x * 40, y: q.y * 40 }));
      const home = objs.find((o) => o.zone === `player${p}`)!.position;
      assert.ok(isPointInPolygonPx(home, zone), `page ${page}: player ${p}'s home objective in their zone`);
      assert.ok(isPointInPolygonPx(home, boardTerritoryPx(s, p)!), `page ${page}: player ${p}'s home objective in their territory`);
    }
  }
});

test('the territories are the halves the cards draw', () => {
  const at = (l: string, x: number, y: number): number => [1, 2].find((p) => isPointInPolygonPx({ x: x * 40, y: y * 40 } as never, boardTerritoryPx(state(l), p)!))!;
  assert.deepEqual([at('a', 5, 29), at('a', 40, 31)], [1, 2]);
  assert.deepEqual([at('b', 40, 3), at('b', 40, 8), at('b', 3, 50), at('b', 6, 55)], [1, 2, 1, 2], 'corner to corner');
  assert.deepEqual([at('c', 24, 1), at('c', 24, 15), at('c', 20, 45), at('c', 18.5, 59)], [2, 1, 2, 2], 'one straight line');
  assert.deepEqual([at('c', 22.9, 20), at('c', 23.1, 20)], [2, 1], 'the line passes 23" at 20" down');
  // Tipping Point: one straight line, 34" down on the left to 26" on the right; pages 39 and 43 draw it from 33" to 27"
  const ends = (page: number): number[] => [0.5, 43.5].map((x) => { let y = 20; while (at(onPage(page), x, y) === 1) y += 0.05; return Math.round(y * 2) / 2; });
  for (const page of [9, 18, 25, 28, 37, 45, 49, 51]) assert.deepEqual(ends(page), [34, 26], `page ${page}`);
  for (const page of [39, 43]) assert.deepEqual(ends(page), [33, 27], `page ${page}`);
  // Crucible of Battle: 45" down on the left to 15" on the right; Dawn of War: down the middle
  assert.deepEqual([16, 21, 31, 36, 46, 48, 52].map((p) => [at(onPage(p), 1, 43.5), at(onPage(p), 1, 45.5), at(onPage(p), 43, 15), at(onPage(p), 43, 17)].join()), Array(7).fill('1,2,1,2'));
  for (const p of [11, 20, 23, 32, 35]) assert.notEqual(at(onPage(p), 21.9, 30), at(onPage(p), 22.1, 30), `page ${p}`);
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

// ── joined areas and drawn territories in the missions (the cards' own words, Event Companion v1.4) ──

/** The board with one-model units of a 32 mm base: { id: [owner, x, y] } in inches. */
function withUnits(key: string, at: { [id: string]: [number, number, number] }): Dict {
  const s = state(key);
  s.board.objectives = buildObjectives(s, '', data.terrainLayouts.load(ID(key)).layout_objectives);
  s.units = Object.fromEntries(Object.entries(at).map(([id, [owner, x, y]]) => [id, { id, owner, status: 2, meta: { keywords: ['INFANTRY'] }, flags: {}, models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: x * 40, y: y * 40 } }] }]));
  return s;
}
const middle = (poly: Array<{ x: number; y: number }>): [number, number] => [poly.reduce((n, p) => n + p.x, 0) / poly.length / 40, poly.reduce((n, p) => n + p.y, 0) / poly.length / 40];

test('joined bases are one terrain area for the missions, on every board', () => {
  for (const { key, page } of PAGES) {
    const s = withUnits(key, {});
    const joined = areas(key).filter((a) => a.link_group).length / 2;
    const all = officialAreas(s)!;
    assert.equal(all.length, 16 - joined, `page ${page}`);
    // Locate and Deny: "five terrain areas not within your deployment zone", never a wall and never half an area
    for (const p of [1, 2]) {
      const ids = relicEligibleFeatures11e(s as never, p);
      assert.deepEqual(ids, all.filter((a) => !areaInDeploymentZone(s, a, p)).map((a) => a.id), `page ${page}`);
      assert.ok(ids.length >= 5, `page ${page}: ${ids.length} areas for the markers`);
    }
  }
  assert.equal(officialAreas({ board: { terrain_features: [{ id: 'a', piece_class: 'area', polygon: [] }] } }), null, "boards without their own territories keep Godot's reading");
});

test('Vanguard Operation: an enemy anywhere in the joined area stops it, and the area counts by the drawn territory', () => {
  let checked = 0;
  for (const { key, page } of PAGES) {
    for (const a of officialAreas(withUnits(key, {}))!.filter((x) => x.polys.length === 2)) {
      const [p, q] = a.polys.map((x) => middle(x as never));
      const base = withUnits(key, {});
      if (!areaInTerritory(base, a, 2)) continue;
      const alone = withUnits(key, { U: [1, ...p] });
      const watched = withUnits(key, { U: [1, ...p], E: [2, ...q] });
      assert.equal(unitTerrainAreaInEnemyTerritory11e(alone as never, 'U', 1), a.id, `page ${page}`);
      assert.deepEqual([playerModelInTerrain11e(alone as never, 2, a.feature), playerModelInTerrain11e(watched as never, 2, a.feature)], [false, true], `page ${page}`);
      assert.deepEqual([vanguardAreaHeld11e(alone as never, 1), vanguardAreaHeld11e(watched as never, 1)], [true, false], `page ${page}`);
      checked += 1;
    }
  }
  assert.ok(checked >= 40, String(checked));
});

test("Booby Trap: not an area within your own deployment zone, nor your home objective; joined bases once", () => {
  for (const { key, page } of PAGES) {
    const all = officialAreas(withUnits(key, {}))!;
    // a unit of player 1 on every base of the board
    const s = withUnits(key, Object.fromEntries(all.flatMap((a) => a.polys.map((p, i) => [`${a.id}.${i}`, [1, ...middle(p as never)]]))) as never);
    const got = boobyTrapCandidates11e(mmView(s as never), 1).map((c) => c.id).sort();
    const want = all.filter((a) => { const o = areaObjective(s, a); return (o !== null && o.zone !== 'player1') || !areaInDeploymentZone(s, a, 1); }).map((a) => a.id).sort();
    assert.deepEqual(got, want, `page ${page}`);
    assert.ok(!got.includes(all.find((a) => areaObjective(s, a)?.zone === 'player1')!.id), `page ${page}: home`);
  }
});

test("objectives in the opponent's territory: their home always, yours never, the others by the drawn line", () => {
  for (const { key, page } of PAGES) {
    const s = withUnits(key, {});
    for (const p of [1, 2]) {
      const byZone = (z: string): string => s.board.objectives.find((o: Dict) => o.zone === z).id;
      assert.deepEqual([objectiveInEnemyTerritory11e(s as never, byZone(`player${3 - p}`), p), objectiveInEnemyTerritory11e(s as never, byZone(`player${p}`), p)], [true, false], `page ${page}`);
    }
    // every other objective lies in one territory at least, and a twin half a turn away answers the other way round
    for (const o of s.board.objectives.filter((x: Dict) => x.zone === 'no_mans_land')) assert.ok(objectiveInEnemyTerritory11e(s as never, o.id, 1) || objectiveInEnemyTerritory11e(s as never, o.id, 2), `page ${page} ${o.id}`);
  }
  // page 12 (Hammer and Anvil, line at 30"): each expansion objective is wholly in one half
  const s = withUnits('a', {});
  assert.deepEqual(s.board.objectives.filter((o: Dict) => o.designation === 'expansion').map((o: Dict) => [1, 2].filter((p) => objectiveInEnemyTerritory11e(s as never, o.id, p)).length), [1, 1]);
});

test('Search and Scour: "no enemy units are wholly within your territory", not just your deployment zone', () => {
  // page 12: player 1 deploys in the top 18"; the territory line is at 30"
  const at = (y: number): boolean => enemyWhollyInMyDz11e(withUnits('a', { E: [2, 30, y] }) as never, 1);
  assert.deepEqual([at(5), at(25), at(30), at(40)], [true, true, false, false]);
});
