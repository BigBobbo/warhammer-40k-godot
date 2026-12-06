// Combat Calc — the arena: a whole game played with dice, each player following a policy (how the app's advice is tested).
// Run: node --test server/tests/calc-arena.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const AR = await import(new URL('../public/calc/arena.mjs', import.meta.url).href);
const N = await import(new URL('../public/calc/nextturn.mjs', import.meta.url).href);
const B = await import(new URL('../public/calc/board.mjs', import.meta.url).href);
const PE = await import(new URL('../public/calc/planeval.mjs', import.meta.url).href);
const { mulberry32 } = await import(new URL('../public/calc/forecast.mjs', import.meta.url).href);

const dep = B.DEPLOYMENTS.hammer_anvil;
const OBJS = [
  { id: 'hA', cls: 'home', side: 'A', label: 'A home', x: 22, y: 6, host: [] },
  { id: 'c', cls: 'central', side: null, label: 'Centre', x: 22, y: 30, host: [] },
  { id: 'e1', cls: 'exp', side: 'A', label: 'A-side', x: 8, y: 22, host: [] },
  { id: 'e2', cls: 'exp', side: 'B', label: 'B-side', x: 36, y: 38, host: [] },
  { id: 'hB', cls: 'home', side: 'B', label: 'B home', x: 22, y: 54, host: [] },
];
const GEO = {
  zones: { A: dep.zones.find(z => z.player === 1).poly, B: dep.zones.find(z => z.player === 2).poly },
  territories: { A: dep.territories.find(t => t.player === 1).poly, B: dep.territories.find(t => t.player === 2).poly },
  pieces: [], objectives: OBJS,
};
const TABLE = { geo: GEO, objs: OBJS };
const INF = B.footprint({ shape: 'round', diameter: 32 });
const unit = (key, n = 5, o = {}) => ({ key, name: key, x: 0, y: 0, models: B.formation([{ count: n, fp: INF, oc: 2 }]).map(m => ({ ...m, oc: 2 })), move: 6, ranges: [24], assaultRanges: [], melee: true, oc: 2 * n, points: 100,
  left: n, total: n, wTot: n, ld: 6, keywords: [], ...o });
// every unit removes `s` wounds a turn by shooting and `f` in a fight, give or take one
const hist = (mu) => { const h = Array(Math.round(mu) + 2).fill(0); h[Math.max(0, Math.round(mu) - 1)] = 0.25; h[Math.round(mu)] = 0.5; h[Math.round(mu) + 1] = 0.25; return h; };
const cell = (s, f, W) => ({ shoot: 0.1, fight: 0.3, sMu: s, sSd: 0.7, fMu: f, fSd: 0.7, W, sH: hist(s), fH: hist(f) });
const pairOf = (A, Bs, s = 1, f = 3) => { const t = {}; for (const a of [...A, ...Bs]) { t[a.key] = {}; for (const d of [...A, ...Bs]) if (a.key[0] !== d.key[0]) t[a.key][d.key] = cell(s, f, d.wTot); } return t; };
const armies = () => ({
  A: [unit('A:1'), unit('A:2'), unit('A:3'), unit('A:4', 10, { points: 200 })],
  B: [unit('B:1'), unit('B:2'), unit('B:3'), unit('B:4', 10, { points: 200 })],
});
const setup = (seed = 3, o = {}) => {
  const { A, B: Bs } = armies(), rnd = mulberry32(seed);
  return { A: AR.autoDeploy(A, 'A', TABLE, rnd), B: AR.autoDeploy(Bs, 'B', TABLE, rnd), pair: pairOf(A, Bs), objs: OBJS, geo: GEO, first: 'A', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' }, ...o };
};
const idle = { name: 'idle', plan: () => [], targets: () => null };
const rush = { name: 'rush', plan: (c) => c.mine.map(u => {
  let best = null;
  for (const o of c.objs) { const g = N.objectiveGap(u, o, []); if (g > 0 && (!best || g < best.g)) best = { o, g }; }
  if (!best) return { unit: u.key, kind: 'stay', x: u.x, y: u.y, dist: 0 };
  const len = Math.hypot(best.o.x - u.x, best.o.y - u.y) || 1, d = Math.min(u.move, best.g + 0.75);
  return { unit: u.key, kind: 'take', obj: best.o.id, label: best.o.label, x: u.x + (best.o.x - u.x) / len * d, y: u.y + (best.o.y - u.y) / len * d, dist: d };
}), targets: () => null };

test('wounds are drawn from the calculator\'s distribution and scaled to the situation', () => {
  const rnd = mulberry32(5);
  let sum = 0;
  for (let i = 0; i < 4000; i++) sum += AR.sampleWounds(hist(4), 4, 0.7, 2, rnd);       // half of the unit is left: half the wounds
  assert.ok(Math.abs(sum / 4000 - 2) < 0.08, `mean ${sum / 4000}`);
  assert.equal(AR.sampleWounds(hist(4), 4, 0.7, 0, rnd), 0);
  assert.equal(AR.sampleWounds(null, 0, 0, 3, rnd), 0);
  let s2 = 0;
  for (let i = 0; i < 4000; i++) s2 += AR.sampleWounds(null, 5, 1, 5, rnd);              // no histogram: a normal curve
  assert.ok(Math.abs(s2 / 4000 - 5) < 0.12, `mean ${s2 / 4000}`);
});

test('wounds take the plain models first and the leader last; OC follows the models left', () => {
  const u = { w: 12, wTot: 12, total: 6, models: [{ leader: true, oc: 1 }, { oc: 2 }, { oc: 2 }, { oc: 2 }, { oc: 2 }, { oc: 2 }] };
  AR.hurt(u, 4);
  assert.equal(u.models.length, 4); assert.ok(u.models.some(m => m.leader), 'the leader is still there');
  assert.equal(u.left, 4); assert.equal(u.oc, 7); assert.ok(Math.abs(u.wFrac - 8 / 12) < 1e-9);
  AR.hurt(u, 7);
  assert.equal(u.models.length, 1); assert.ok(u.models[0].leader);
  AR.hurt(u, 5);
  assert.equal(u.w, 0); assert.equal(u.models.length, 0);
});

test('control: the greater OC in range, a tie is nobody\'s, a battle-shocked unit counts for nothing', () => {
  const a = { ...unit('A:1'), x: 22, y: 30 }, b = { ...unit('B:1'), x: 22, y: 32 };
  assert.equal(AR.control({ A: [a], B: [b] }, OBJS, []).owner.c, null);
  assert.equal(AR.control({ A: [a], B: [{ ...b, shocked: true }] }, OBJS, []).owner.c, 'A');
  assert.equal(AR.control({ A: [a], B: [{ ...unit('B:1', 10), x: 22, y: 32 }] }, OBJS, []).owner.c, 'B');
  assert.equal(AR.control({ A: [a], B: [b] }, OBJS, []).owner.hA, null, 'nobody near it');
});

test('the deployment sets every unit up wholly within its zone, clear of the others, one on the home objective', () => {
  for (const X of ['A', 'B']) {
    const us = armies()[X], out = AR.autoDeploy(us, X, TABLE, mulberry32(9));
    assert.equal(out.length, us.length, 'every unit is set up');
    assert.deepEqual(out.map(u => u.key), us.map(u => u.key), 'in the army\'s order');
    for (const u of out) for (const m of u.models) assert.ok(PE.baseWhollyWithin(u.x + m.dx, u.y + m.dy, m.fp.r, GEO.zones[X]), `${u.key} in its zone`);
    for (const u of out) for (const v of out) if (u !== v) assert.ok(B.unitGap(u, v) > 0.2, `${u.key} clear of ${v.key}`);
    const home = OBJS.find(o => o.cls === 'home' && o.side === X);
    assert.ok(out.some(u => N.objectiveGap(u, home, []) <= 0), 'the home objective is held');
  }
});

test('a zone narrower than a unit is wide: the formation is turned, the unit is still set up', () => {
  const narrow = { geo: { ...GEO, zones: { A: [[0, 0], [5, 0], [5, 60], [0, 60]], B: GEO.zones.B } }, objs: OBJS };
  const wide = unit('A:w', 10);
  const span = Math.max(...wide.models.map(m => m.dx)) - Math.min(...wide.models.map(m => m.dx));
  assert.ok(span > 5, 'the unit is wider than the zone as it comes');
  const out = AR.autoDeploy([wide, unit('A:2')], 'A', narrow, mulberry32(2));
  assert.equal(out.length, 2);
  for (const u of out) for (const m of u.models) assert.ok(PE.baseWhollyWithin(u.x + m.dx, u.y + m.dy, m.fp.r, narrow.geo.zones.A));
});

test('the cards are scored from the table', () => {
  const st = { A: [{ ...unit('A:1'), x: 22, y: 30 }], B: [{ ...unit('B:1'), x: 22, y: 54 }] };
  const facts = (u, Z) => PE.unitFacts(u, Z, GEO);
  const own = AR.control(st, OBJS, []).owner;
  const e = { X: 'A', r: 2, st, own, objs: OBJS, geo: GEO, facts, kills: [], acting: new Set(), side: {}, h: { nml: 1, total: 1, home: 0, oppHome: 0 } };
  assert.equal(AR.cardVp('centre-ground', e), 5, 'mine within 3" of the centre, none of theirs within 6"');
  assert.equal(AR.cardVp('secure-no-mans-land', e), 0);
  assert.equal(AR.cardVp('secure-no-mans-land', { ...e, h: { ...e.h, nml: 2 } }), 5);
  assert.equal(AR.cardVp('no-prisoners', { ...e, kills: [{}, {}] }), 4);
  assert.equal(AR.cardVp('assassination', { ...e, kills: [{ chars: 1 }] }), 5);
  assert.equal(AR.cardVp('assassination', { ...e, kills: [{ chars: 0 }] }), 0);
  assert.equal(AR.cardVp('burden-of-trust', { ...e, h: { ...e.h, total: 3 } }), 5);
  assert.equal(AR.cardVp('a-tempting-target', { ...e, side: { tempting: 'c' } }), 5);
});

test('a game: the same seed gives the same game, another seed another; the score keeps to the limits', () => {
  const g1 = AR.playGame(setup(), { A: rush, B: rush }, { seed: 11, log: true });
  const g2 = AR.playGame(setup(), { A: rush, B: rush }, { seed: 11 });
  assert.deepEqual(g1.vp, g2.vp);
  assert.equal(g1.turns.length, 10, 'five battle rounds, two player turns each');
  const differs = [12, 13, 14, 15].some(seed => { const g = AR.playGame(setup(), { A: rush, B: rush }, { seed }); return g.vp.A !== g1.vp.A || g.vp.B !== g1.vp.B; });
  assert.ok(differs, 'other dice, another game');
  for (const X of ['A', 'B']) {
    assert.ok(g1.prim[X] <= 45 && g1.sec[X] <= 45, 'no more than 45 VP of primary and of secondary');
    assert.equal(g1.vp[X], g1.prim[X] + g1.sec[X] + 10, 'battle ready adds 10');
  }
  assert.equal(g1.first, 'A');
  assert.ok(['A', 'B', null].includes(g1.winner));
});

test('a player who walks onto the objectives beats one who never moves', () => {
  let wins = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const g = AR.playGame(setup(seed), { A: rush, B: idle }, { seed });
    if (g.winner === 'A') wins++;
    assert.ok(g.prim.A >= g.prim.B, `seed ${seed}: ${g.prim.A} - ${g.prim.B}`);
  }
  assert.ok(wins >= 5, `${wins} of 6`);
});

test('a charge: the roll decides, the chargers fight first, what is left fights back', () => {
  // two units 7" apart; A charges every turn. Strong fighters: 6 wounds a fight against 5-wound units
  const A = [{ ...unit('A:1'), x: 22, y: 24 }], Bs = [{ ...unit('B:1'), x: 22, y: 33 }];
  const pair = pairOf(A, Bs, 0, 6);
  const charge = { name: 'charge', plan: (c) => c.mine.map(u => { const t = c.theirs[0]; return t ? { unit: u.key, kind: 'charge', target: t.key, x: t.x, y: t.y - 1.5, dist: 6 } : null; }).filter(Boolean), targets: () => null };
  const g = AR.playGame({ A, B: Bs, pair, objs: OBJS, geo: GEO, first: 'A', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } }, { A: charge, B: idle }, { seed: 4, log: true });
  const t1 = g.turns[0];
  assert.equal(t1.charges.length, 1);
  assert.equal(t1.charges[0].need, 3, 'after its 6" move the gap is under 3": the least a charge needs');
  assert.ok(t1.charges[0].ok);
  assert.equal(t1.fights[0].unit, 'A:1'); assert.ok(t1.fights[0].dead, 'the charger fights first and destroys it');
  assert.equal(t1.fights.length, 1, 'a destroyed unit does not fight back');
  assert.equal(g.units.B, 0); assert.equal(t1.kills.length, 1);
});

test('a fight that was on already (12.04): with no charger the player whose turn it is strikes first; with one, the other player', () => {
  // two units in engagement range, each destroys the other in one go: who strikes first is who is left
  const game = (first) => {
    const A = [{ ...unit('A:1'), x: 22, y: 28 }], Bs = [{ ...unit('B:1'), x: 22, y: 30.6 }];
    return AR.playGame({ A, B: Bs, pair: pairOf(A, Bs, 0, 9), objs: OBJS, geo: GEO, first, mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } }, { A: idle, B: idle }, { seed: 4, log: true, rounds: 1 });
  };
  const a = game('A'), b = game('B');
  assert.equal(a.turns[0].fights[0].unit, 'A:1', 'A\'s turn, nobody charged: A\'s unit is picked first');
  assert.deepEqual([a.units.A, a.units.B], [1, 0]);
  assert.equal(b.turns[0].fights[0].unit, 'B:1');
  assert.deepEqual([b.units.A, b.units.B], [0, 1]);
  // a third unit charges into another fight: the chargers fight first, then the other player picks in the fights that were on
  const A = [{ ...unit('A:1'), x: 10, y: 28 }, { ...unit('A:2'), x: 30, y: 24 }], Bs = [{ ...unit('B:1'), x: 10, y: 30.6 }, { ...unit('B:2', 20), x: 30, y: 33 }];
  const charge = { name: 'charge', plan: (c) => [{ unit: 'A:2', kind: 'charge', target: 'B:2', x: 30, y: 31, dist: 6 }], targets: () => null };
  const g = AR.playGame({ A, B: Bs, pair: pairOf(A, Bs, 0, 9), objs: OBJS, geo: GEO, first: 'A', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } }, { A: charge, B: idle }, { seed: 4, log: true, rounds: 1 });
  const f = g.turns[0].fights.map(x => x.unit);
  assert.ok(g.turns[0].charges[0]?.ok, 'the charge is made');
  assert.equal(f[0], 'A:2', 'the charger first');
  assert.ok(f.indexOf('B:1') >= 0 && !f.includes('A:1'), `then their unit in the old fight strikes before mine there: ${f.join(', ')}`);
});

test('the fights of the player whose turn it is follow the order its policy gives (move.fight.order); without one, the dearest unit first', () => {
  // two fights that are on already; nobody charges, so A picks first
  const A = [{ ...unit('A:1'), x: 10, y: 28, points: 200 }, { ...unit('A:2'), x: 30, y: 28, points: 100 }], Bs = [{ ...unit('B:1'), x: 10, y: 30.6 }, { ...unit('B:2'), x: 30, y: 30.6 }];
  const pol = (order) => ({ name: 'p', plan: () => A.map(u => ({ unit: u.key, kind: 'fight', x: u.x, y: u.y, dist: 0, ...(order ? { fight: { order: order[u.key] } } : {}) })), targets: () => null });
  const play = (order) => AR.playGame({ A: A.map(u => ({ ...u })), B: Bs.map(u => ({ ...u })), pair: pairOf(A, Bs, 0, 9), objs: OBJS, geo: GEO, first: 'A', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } }, { A: pol(order), B: idle }, { seed: 4, log: true, rounds: 1 })
    .turns[0].fights.filter(f => f.side === 'A').map(f => f.unit);
  assert.equal(play(null)[0], 'A:1', 'no order given: the unit worth most points');
  assert.equal(play({ 'A:1': 2, 'A:2': 1 })[0], 'A:2', 'the order of the plan');
  assert.equal(play({ 'A:1': 1, 'A:2': 2 })[0], 'A:1');
});

test('a unit fights the unit its plan sent it at: a charger its charge target, though a dearer unit is in reach too', () => {
  // A:1 charges B:1; B:2, worth four times the points, stands beside it and is in engagement range after the charge too
  const A = [{ ...unit('A:1'), x: 22, y: 24 }], Bs = [{ ...unit('B:1'), x: 22, y: 34 }, { ...unit('B:2', 5, { points: 400 }), x: 29, y: 34 }];
  const pol = (extra) => ({ name: 'p', plan: () => [{ unit: 'A:1', kind: 'charge', target: 'B:1', x: 22, y: 30, dist: 6, ...extra }], targets: () => null });
  const play = (extra) => AR.playGame({ A: A.map(u => ({ ...u })), B: Bs.map(u => ({ ...u })), pair: pairOf(A, Bs, 0, 2), objs: OBJS, geo: GEO, first: 'A', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } },
    { A: pol(extra), B: idle }, { seed: 4, log: true, rounds: 1 }).turns[0];
  const t = play({});
  assert.ok(t.charges[0].ok, 'the charge is made');
  const at = Object.fromEntries([...t.table.A, ...t.table.B].map(u => [u.key, u]));
  const gap = (b) => N.unitGap({ ...A[0], x: at['A:1'].x, y: at['A:1'].y }, { ...Bs.find(u => u.key === b), x: at[b].x, y: at[b].y });
  assert.ok(gap('B:1') <= 2 && gap('B:2') <= 2, `it stands in engagement range of both (${gap('B:1').toFixed(2)}", ${gap('B:2').toFixed(2)}")`);
  assert.equal(t.fights[0].unit, 'A:1');
  assert.equal(t.fights[0].target, 'B:1', 'the unit it charged, not the one worth more points');
  assert.equal(play({ fight: { target: 'B:2' } }).fights[0].target, 'B:2', 'a plan that names the fight is followed');
  // the other player's units are not planned: they strike at what costs their enemy most
  const back = t.fights.filter(f => f.side === 'B').map(f => f.target);
  assert.ok(back.length >= 1 && back.every(k => k === 'A:1'));
});

test('a charge is made from where the policy ends the move: a unit told to stay charges from where it stands', () => {
  const A = [{ ...unit('A:1'), x: 22, y: 20 }], Bs = [{ ...unit('B:1'), x: 22, y: 30 }];
  const gap = N.unitGap(A[0], Bs[0]);
  const from = (mx, my) => ({ name: 'p', plan: () => [{ unit: 'A:1', kind: 'charge', target: 'B:1', x: 22, y: 28, mx, my, dist: 8 }], targets: () => null });
  const play = (pol) => AR.playGame({ A: A.map(u => ({ ...u })), B: Bs.map(u => ({ ...u })), pair: pairOf(A, Bs, 0, 1), objs: OBJS, geo: GEO, first: 'A', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } }, { A: pol, B: idle }, { seed: 9, log: true, rounds: 1 });
  const held = play(from(22, 20)).turns[0], moved = play(from(22, 24)).turns[0];
  assert.equal(held.charges[0].need, Math.ceil(gap - 1e-9), `from where it stands the roll is the whole gap (${gap.toFixed(1)}")`);
  assert.equal(moved.charges[0].need, Math.ceil(gap - 4 - 1e-9), 'after a 4" move it is 4 less');
  assert.ok(Math.abs(held.moves[0].x - 22) < 1e-6 && Math.abs(held.moves[0].y - 20) < 1e-6, 'it has not moved before the roll');
});

test('shooting: a unit that Advanced without ASSAULT weapons does not shoot; one that stood still does', () => {
  const A = [{ ...unit('A:1'), x: 22, y: 20 }, { ...unit('A:2'), x: 30, y: 20 }], Bs = [{ ...unit('B:1'), x: 22, y: 40 }];
  const pair = pairOf(A, Bs, 2, 0);
  const pol = { name: 'p', plan: (c) => [{ unit: 'A:1', kind: 'advance', adv: true, x: 22, y: 21, dist: 1 }], targets: () => null };
  const g = AR.playGame({ A, B: Bs, pair, objs: OBJS, geo: GEO, first: 'A', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } }, { A: pol, B: idle }, { seed: 2, log: true, rounds: 1 });
  const shooters = g.turns[0].shots.map(s => s.unit);
  assert.ok(!shooters.includes('A:1'), 'the unit that Advanced holds its fire');
  assert.ok(shooters.includes('A:2'), 'the unit that stood still shoots');
});

test('the old advice plays a whole game as a policy', () => {
  const g = AR.playGame(setup(5), { A: AR.baselinePolicy, B: rush }, { seed: 5, log: true });
  assert.equal(g.turns.length, 10);
  assert.ok(g.turns.some(t => t.side === 'A' && t.moves.length), 'it moves');
  assert.ok(g.turns.some(t => t.side === 'A' && t.shots.length), 'it shoots');
});

test('core stratagems (strats): 1 CP a Command phase each; Fire Overwatch at the end of my Movement phase, Heroic Intervention on my charger at the end of my Charge phase', () => {
  // A:1 charges B:1; B:2 stands 6" from where the charge ends, unengaged: it intervenes. B:1 shoots well enough to snap-shoot.
  // (A:1 has no guns: nothing of theirs is shot away before the charge)
  const A = [{ ...unit('A:1', 5, { ranges: [] }), x: 22, y: 24 }], Bs = [{ ...unit('B:1', 10), x: 22, y: 33 }, { ...unit('B:2'), x: 36, y: 33 }];
  const pair = pairOf(A, Bs, 4, 2);
  const charge = { name: 'charge', plan: (c) => c.mine.map(u => ({ unit: u.key, kind: 'charge', target: 'B:1', x: 22, y: 31.5, dist: 6 })).filter(m => c.theirs.some(t => t.key === 'B:1')), targets: () => null };
  const play = (strats) => AR.playGame({ A, B: Bs, pair, objs: OBJS, geo: GEO, first: 'A', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } }, { A: charge, B: idle }, { seed: 4, log: true, rounds: 1, strats });
  const g = play(true), t1 = g.turns[0];
  assert.ok(t1.charges[0]?.ok, 'the charge is made');
  // (their 1 CP: a charge of mine is planned and they have one CP only - it is kept for Heroic Intervention)
  assert.ok(!t1.strats.some(x => x.kind === 'overwatch'), 'one CP, a charge coming: no Overwatch');
  const hi = t1.strats.find(x => x.kind === 'heroic');
  assert.ok(hi && hi.side === 'B' && hi.unit === 'B:2' && hi.target === 'A:1', JSON.stringify(t1.strats));
  // (made: it ends its charge beside the charger - which may then lose the models it was beside before it fights)
  if (hi.ok) { const b2 = t1.table.B.find(u => u.key === 'B:2'); assert.ok(b2.x < 36 - 2, `it moved in (${b2.x})`); }
  // (made, and still engaged after my charger fought: it gains Fights First - it fights next, before B:1 fights back)
  const g2 = [1, 2, 3, 5, 6, 7, 8, 9].map(s => AR.playGame({ A, B: Bs, pair, objs: OBJS, geo: GEO, first: 'A', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } }, { A: charge, B: idle }, { seed: s, log: true, rounds: 1 }).turns[0])
    .find(t => t.strats.some(x => x.kind === 'heroic' && x.ok) && t.fights.some(f => f.unit === 'B:2'));
  assert.ok(g2, 'a seed where the intervening unit fights');
  const order = g2.fights.map(f => f.unit);
  assert.ok(order.indexOf('B:2') < (order.includes('B:1') ? order.indexOf('B:1') : 99), JSON.stringify(order));
  // with no stratagems (the arena before): neither
  assert.deepEqual(play(false).turns[0].strats, []);
  // with no charge planned, the CP goes on Overwatch: B:1 snap-shoots A:1 (24", in sight)
  const walk = { name: 'walk', plan: (c) => c.mine.map(u => ({ unit: u.key, kind: 'advance', x: u.x, y: u.y + 2, dist: 2 })), targets: () => null };
  const w = AR.playGame({ A, B: Bs, pair, objs: OBJS, geo: GEO, first: 'A', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } }, { A: walk, B: idle }, { seed: 4, log: true, rounds: 1 });
  const ow = w.turns[0].strats.find(x => x.kind === 'overwatch');
  assert.ok(ow && ow.side === 'B' && ow.target === 'A:1', JSON.stringify(w.turns[0].strats));
});

test('11e charges and fights: roll first then choose the target; overrun fights; consolidation into the unit behind', () => {
  // A:1 and A:2 stand ~4.75" from B:1 and ~6.75" from B:2 (B:2 just beside B:1); each A unit kills a B unit in one fight
  const A = [{ ...unit('A:1', 5, { ranges: [] }), x: 22, y: 27 }, { ...unit('A:2', 5, { ranges: [] }), x: 26, y: 27 }];
  const Bs = [{ ...unit('B:1', 5, { ranges: [] }), x: 22, y: 33 }, { ...unit('B:2', 5, { ranges: [] }), x: 29, y: 35 }];
  const pair = {};
  for (const a of A) { pair[a.key] = {}; for (const b of Bs) pair[a.key][b.key] = cell(0, 7, 5); }
  for (const b of Bs) { pair[b.key] = {}; for (const a of A) pair[b.key][a.key] = cell(0, 1, 5); }
  const at = (who) => ({ name: 'c', plan: (c) => c.round === 1 ? c.mine.map(u => ({ unit: u.key, kind: 'charge', target: who[u.key], x: u.x, y: u.y, dist: 0 })).filter(m => m.target) : [], targets: () => null });
  const game = (pol, seed, o) => AR.playGame({ A, B: Bs, pair, objs: OBJS, geo: GEO, first: 'A', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } }, { A: pol, B: idle }, { seed, log: true, rounds: 1, strats: false, ...o }).turns[0];
  const seeds = Array.from({ length: 30 }, (_, i) => i + 1);
  // (11.04) a roll of 5 or 6 does not reach B:2 (7" needed) but reaches B:1: the charge goes on, into B:1
  const long = at({ 'A:1': 'B:2' });
  const s1 = seeds.find(s => { const c = game(long, s).charges[0]; return c.roll >= 5 && c.roll < 7; });
  assert.ok(s1, 'a seed with a roll of 5-6');
  const t = game(long, s1);
  assert.deepEqual([t.charges[0].ok, t.charges[0].target, t.charges[0].planned], [true, 'B:1', 'B:2']);
  const t0 = game(long, s1, { rollFirst: false });
  assert.equal(t0.charges[0].ok, false, 'declare-first (the arena before): the charge fails');
  // (12.05) both charge B:1: the first kills it, the second - unengaged - overruns into B:2 (within 5") and fights it
  const both = at({ 'A:1': 'B:1', 'A:2': 'B:1' });
  const s2 = seeds.find(s => game(both, s).charges.every(c => c.ok && c.target === 'B:1'));
  assert.ok(s2, 'a seed where both charges are made');
  const t2 = game(both, s2);
  const over = t2.fights.find(f => f.overrun);
  assert.ok(over && over.target === 'B:2' && over.side === 'A', JSON.stringify(t2.fights));
  assert.ok(!game(both, s2, { fight11: false }).fights.some(f => f.overrun), 'no overrun without the 11e fight steps');
  // (12.06) only one gets in and kills B:1: it consolidates into B:2 (within 3"), which then fights it
  const t3 = seeds.map(s => game(both, s)).find(x => x.charges.filter(c => c.ok).length === 1 && x.fights.some(f => f.target === 'B:1' && f.dead));
  assert.ok(t3, 'a seed where one charge is made');
  assert.ok(t3.consolidations.some(c => c.side === 'A' && c.into === 'B:2'), JSON.stringify(t3.consolidations));
  assert.ok(t3.fights.some(f => f.unit === 'B:2'), 'B:2 fights the unit that consolidated into it');
});
