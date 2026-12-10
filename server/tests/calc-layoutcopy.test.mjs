// Carrying a plan to another layout by objective role (calc/layoutcopy.mjs, Plan › 🗺 Layouts, 1.195.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleObjectives, frameOf, pairObjectives, carryTokens, intoZone, FAR } from '../public/calc/layoutcopy.mjs';
import { LAYOUTS, DEPLOYMENTS, inPoly } from '../public/calc/board.mjs';

const near = (a, b, e = 0.02) => Math.abs(a - b) <= e;
const byDep = (d) => LAYOUTS.find(l => l.deployment === d);

test('every layout has the same kinds of objective: a home and an expansion for each side, one or two central', () => {
  for (const l of LAYOUTS) for (const zA of [1, 2]) {
    const o = roleObjectives(l, zA), k = (cls, side) => o.filter(x => x.cls === cls && x.side === side).length;
    assert.equal(k('home', 'A'), 1, l.id); assert.equal(k('home', 'B'), 1, l.id);
    // (but Priority Assets vs Priority Assets A: the Event Companion v1.4 card draws three central objectives, no
    // expansion one)
    if (l.id === 'priority_assets_vs_priority_assets_1') { assert.equal(k('exp', 'A') + k('exp', 'B'), 0); assert.equal(k('central', null), 3); continue; }
    assert.equal(k('exp', 'A'), 1, l.id); assert.equal(k('exp', 'B'), 1, l.id);
    assert.ok([1, 2].includes(k('central', null)), l.id);
  }
  // a plan carries to and from it all the same
  const p51 = LAYOUTS.find(l => l.id === 'priority_assets_vs_priority_assets_1');
  for (const [a, b] of [[LAYOUTS[0], p51], [p51, LAYOUTS[0]]]) {
    const { tokens } = carryTokens({ 'A:u': { x: 20, y: 12, rot: 0 }, 'B:v': { x: 25, y: 44 } }, a, b);
    for (const t of Object.values(tokens)) assert.ok(Number.isFinite(t.x) && Number.isFinite(t.y), JSON.stringify(tokens));
  }
});

test('each objective pairs with the one of the same kind and side on the other layout', () => {
  for (const a of LAYOUTS.slice(0, 15)) for (const b of LAYOUTS.slice(30)) {
    const sa = roleObjectives(a), sb = roleObjectives(b), p = pairObjectives(sa, sb);
    for (const s of sa) { const d = p.get(s.id); assert.equal(d.cls, s.cls); assert.equal(d.side, s.side); }
  }
});

test('carried to the same layout, nothing moves', () => {
  const l = LAYOUTS[4], toks = { 'A:u1': { x: 20, y: 12, rot: 30 }, 'B:u2': { x: 25, y: 44 } };
  const { tokens } = carryTokens(toks, l, l);
  assert.deepEqual(tokens, toks);
});

test('a unit on its home objective is on its home objective on the new layout; one ahead of it stays ahead (seen from its side)', () => {
  const from = byDep('hammer_anvil'), to = byDep('dawn_of_war');
  const sf = roleObjectives(from), st = roleObjectives(to);
  const hf = sf.find(o => o.cls === 'home' && o.side === 'A'), ht = st.find(o => o.cls === 'home' && o.side === 'A');
  const ff = frameOf(sf), ft = frameOf(st);
  // 3" towards the enemy from the home objective
  const { tokens } = carryTokens({ 'A:on': { x: hf.x, y: hf.y }, 'A:ahead': { x: hf.x + 3 * ff.ux, y: hf.y + 3 * ff.uy, rot: 0 } }, from, to);
  assert.ok(near(tokens['A:on'].x, ht.x) && near(tokens['A:on'].y, ht.y), JSON.stringify({ got: tokens['A:on'], ht }));
  assert.ok(near(tokens['A:ahead'].x, ht.x + 3 * ft.ux, 0.05) && near(tokens['A:ahead'].y, ht.y + 3 * ft.uy, 0.05), JSON.stringify(tokens['A:ahead']));
  // the table turned: so does the unit's facing (rounded to 0.1 degree)
  const turn = (((ft.ang - ff.ang) % 360) + 360) % 360;
  assert.ok(near(tokens['A:ahead'].rot, Math.round(turn * 10) / 10, 0.05), `${tokens['A:ahead'].rot} vs ${turn}`);
});

test('on the Deploy step every unit is inside its own deployment zone afterwards, for every pair of deployments', () => {
  const deps = Object.keys(DEPLOYMENTS);
  for (const fd of deps) for (const td of deps) {
    const from = byDep(fd), to = byDep(td), zs = DEPLOYMENTS[fd].zones, zt = DEPLOYMENTS[td].zones;
    const toks = {};
    // a spread of units over each zone of the old layout (side A has zone 1, B zone 2)
    for (const [side, z] of [['A', zs.find(x => x.player === 1)], ['B', zs.find(x => x.player === 2)]]) {
      let n = 0;
      for (let x = 1; x < 44; x += 4) for (let y = 1; y < 60; y += 4) if (inPoly(x, y, z.poly)) toks[`${side}:u${n++}`] = { x, y };
    }
    const { tokens } = carryTokens(toks, from, to, { deploy: true, radius: () => 1.5 });
    for (const [tk, p] of Object.entries(tokens)) {
      const z = zt.find(x => x.player === (tk[0] === 'A' ? 1 : 2));
      assert.ok(inPoly(p.x, p.y, z.poly), `${fd} -> ${td}: ${tk} at ${p.x},${p.y}`);
    }
  }
});

test('the other side of the table: zone 2 for side A is respected too', () => {
  const from = byDep('tipping_point'), to = byDep('search_and_destroy');
  const zt = DEPLOYMENTS.search_and_destroy.zones.find(z => z.player === 2);
  const { tokens } = carryTokens({ 'A:u': { x: 22, y: 55 } }, from, to, { zoneA: 2, deploy: true });
  assert.ok(inPoly(tokens['A:u'].x, tokens['A:u'].y, zt.poly), JSON.stringify(tokens['A:u']));
});

test('units with no position (in a transport) are copied as they are; flags say what to check', () => {
  const from = byDep('crucible_of_battle'), to = byDep('hammer_anvil');
  const { tokens, flags } = carryTokens({ 'A:inside': { in: 'A:rhino' }, 'A:far': { x: 43, y: 59 } }, from, to);
  assert.deepEqual(tokens['A:inside'], { in: 'A:rhino' });
  const so = roleObjectives(from), d = Math.min(...so.map(o => Math.hypot(o.x - 43, o.y - 59)));
  assert.equal(flags['A:far'] === 'far', d > FAR);
});

test('models moved one by one turn with the unit; a Scout move goes with it', () => {
  const from = byDep('hammer_anvil'), to = byDep('dawn_of_war');
  const { tokens } = carryTokens({ 'A:u': { x: 20, y: 10, mo: { 0: [1, 0] }, scout: { x: 20, y: 15 } } }, from, to);
  const [dx, dy] = tokens['A:u'].mo[0];
  assert.ok(near(Math.hypot(dx, dy), 1));
  assert.ok(near(Math.hypot(tokens['A:u'].scout.x - tokens['A:u'].x, tokens['A:u'].scout.y - tokens['A:u'].y), 5, 0.05));
});

test('intoZone: a point already inside with room stays; one outside goes to the nearest room inside', () => {
  const poly = DEPLOYMENTS.hammer_anvil.zones[0].poly; // y 0..18
  assert.deepEqual(intoZone(20, 9, poly, 1.5), { x: 20, y: 9 });
  const p = intoZone(20, 25, poly, 1.5);
  assert.ok(inPoly(p.x, p.y, poly) && p.y <= 16.5 && p.y >= 16 && near(p.x, 20, 0.3), JSON.stringify(p));
});

test('on the Deploy step units do not end up on top of each other (a wide line into a small zone)', () => {
  const from = byDep('hammer_anvil'), to = byDep('search_and_destroy'), toks = {};
  for (let i = 0; i < 8; i++) toks[`A:u${i}`] = { x: 3 + i * 5, y: 8 };
  const R = 2.5, { tokens } = carryTokens(toks, from, to, { deploy: true, radius: () => R });
  const ps = Object.values(tokens);
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) assert.ok(Math.hypot(ps[i].x - ps[j].x, ps[i].y - ps[j].y) >= 2 * R + 0.49, `${i} ${j}`);
});
