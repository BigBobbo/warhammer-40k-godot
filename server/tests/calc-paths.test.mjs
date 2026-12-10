// Combat Calc — moves round dense terrain (paths.mjs). The route and the play-out are tested in
// calc-playout.test.mjs; here the geometry on its own.
// Run: node --test server/tests/calc-paths.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const T = await import(new URL('../public/calc/paths.mjs', import.meta.url).href);
const L = await import(new URL('../public/calc/terrain-11e.mjs', import.meta.url).href);
const tank = (x, y) => ({ key: 't', x, y, models: [{ dx: 0, dy: 0, fp: { shape: 'round', r: 2 } }], keywords: ['VEHICLE'] });

test('along: a point a distance down a path, and its end when the path is shorter', () => {
  const pts = [[0, 0], [3, 0], [3, 4]];
  assert.deepEqual(T.along(pts, 2), { x: 2, y: 0, dist: 2 });
  assert.deepEqual(T.along(pts, 5), { x: 3, y: 2, dist: 5 });
  assert.deepEqual(T.along(pts, 99), { x: 3, y: 4, dist: 7 });
});

test('clearWay keeps a base\'s width from a wall; a unit standing in a feature can walk out of it', () => {
  const wall = { cls: 'feature', cat: 'dense', h: 4, poly: [[10, 10], [20, 10], [20, 11], [10, 11]] };
  assert.equal(T.clearWay([5, 5], [25, 5], [wall], 2), true);
  assert.equal(T.clearWay([5, 8.5], [25, 8.5], [wall], 2), false, '1.5" from the wall with a 2" base');
  assert.equal(T.clearWay([15, 5], [15, 15], [wall], 0.5), false);
  assert.equal(T.clearWay([15, 10.5], [15, 20], [wall], 0.5), true);
});

test('on every official layout a vehicle finds a way between any two objectives that is never shorter than the straight line', () => {
  let routes = 0, round = 0, blocked = 0;
  for (const l of L.LAYOUTS.slice(0, 12)) {
    for (const a of l.objectives) for (const b of l.objectives) {
      if (a === b) continue;
      const rt = T.route(tank(a.x, a.y), b.x, b.y, l.pieces);
      const straight = Math.hypot(a.x - b.x, a.y - b.y);
      routes++; if (!rt.direct) round++; if (rt.blocked) blocked++;
      assert.ok(rt.len >= straight - 1e-6, `${l.id}: ${rt.len} < ${straight}`);
      // (4x since the Event Companion v1.4's redraws: Disruption vs Priority Assets A puts each centre objective against
      // a generator, so a 4" base goes round both through the 4" gap between them, 36" for 13"; Disruption vs
      // Reconnaissance A puts them inside large ruins walled on two sides, 48" for 13")
      assert.ok(rt.len <= straight * 4 + 6, `${l.id} ${a.id}>${b.id}: a detour of ${rt.len} for ${straight}`);
      for (const q of rt.pts) assert.ok(q[0] >= 0 && q[0] <= 44 && q[1] >= 0 && q[1] <= 60);
    }
  }
  assert.ok(round > 0, 'some of them go round something');
  assert.ok(blocked <= routes * 0.1, `${blocked} of ${routes} found no way`);
  console.log(`  ${routes} routes, ${round} go round terrain, ${blocked} found no way`);
});

test('a unit that can FLY is moved straight over a wall at its full move: the Board\'s help says the 2" of taking to the skies are not taken off (21.03)', async () => {
  const WALL = { cls: 'feature', cat: 'dense', h: 5, poly: [[14, 29], [30, 29], [30, 31], [14, 31]] };
  const flyer = { ...tank(26, 26), keywords: ['VEHICLE', 'FLY'] };
  // what the code does (not modelled: Move - 2" for a unit that takes to the skies, unless it has Hover)
  assert.equal(T.goesRound(flyer), false);
  const rt = T.route(flyer, 26, 38, [WALL]);
  assert.equal(rt.direct, true); assert.equal(rt.len, 12);
  assert.ok(T.route(tank(26, 26), 26, 38, [WALL]).len > 12, 'a vehicle that does not fly goes round the wall');
  // 21.03: "the active player can declare that it will take to the skies. If it does, while resolving that move:
  // Subtract 2" from the maximum distance. ... It can move horizontally and vertically through all categories of
  // terrain feature." 24.17 Hover: "do not subtract 2" from the maximum distance."
  assert.match(T.FLY_NOTE, /taking to the skies, which takes 2" off that move \(21\.03; not with Hover, 24\.17\)/);
  assert.match(T.FLY_NOTE, /The 2" are not taken off here/);
  assert.match(T.FLY_NOTE, /unless it is Infantry, Beasts, Swarm or Mobile/, '13.06: those pass dense terrain without flying');
  const { readFileSync } = await import('node:fs');
  const board = readFileSync(new URL('../public/calc/boardview.mjs', import.meta.url), 'utf8');
  assert.equal(board.split('ctx.esc(FLY_NOTE)').length - 1, 2, 'in both help texts of the Board: "Your turn" and the play-out');
});
