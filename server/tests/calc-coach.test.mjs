// Combat Calc — the coach: what every unit should do this turn, chosen by what it is worth in victory points.
// Run: node --test server/tests/calc-coach.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const C = await import(new URL('../public/calc/coach.mjs', import.meta.url).href);
const AR = await import(new URL('../public/calc/arena.mjs', import.meta.url).href);
const N = await import(new URL('../public/calc/nextturn.mjs', import.meta.url).href);
const B = await import(new URL('../public/calc/board.mjs', import.meta.url).href);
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
const INF = B.footprint({ shape: 'round', diameter: 32 });
const unit = (key, x, y, n = 5, o = {}) => ({ key, name: key, x, y, models: B.formation([{ count: n, fp: INF, oc: 2 }]).map(m => ({ ...m, oc: 2 })), move: 6, ranges: [24], assaultRanges: [], melee: true, oc: 2 * n, points: 100,
  left: n, total: n, wTot: n, ld: 6, keywords: [], ...o });
const hist = (mu) => { const h = Array(Math.round(mu) + 2).fill(0); h[Math.max(0, Math.round(mu) - 1)] += 0.25; h[Math.round(mu)] += 0.5; h[Math.round(mu) + 1] += 0.25; return h; };
const cell = (s, f, W) => ({ shoot: 0, fight: 0, sMu: s, sSd: 0.7, fMu: f, fSd: 0.7, W, sH: hist(s), fH: hist(f) });
/** odds: (attacker, defender) -> [shooting wounds, fighting wounds] (default 1 and 2). */
const pairOf = (A, Bs, odds = () => [1, 2]) => { const t = {}; for (const a of [...A, ...Bs]) { t[a.key] = {}; for (const d of [...A, ...Bs]) if (a.key[0] !== d.key[0]) { const [s, f] = odds(a, d); t[a.key][d.key] = cell(s, f, d.wTot ?? d.total); } } return t; };
const ctx = (A, Bs, o = {}) => ({ me: 'A', mine: A, theirs: Bs, pair: o.pair ?? pairOf(A, Bs), objs: OBJS, geo: GEO, round: 2, hand: [], theirHand: [], mission: 'Unstoppable Force', theirMission: 'Unstoppable Force',
  theirTurnsLeft: 4, theirRound: 2, rounds: 5, ...o });
const of = (plan) => Object.fromEntries(plan.moves.map(m => [m.unit, m]));

test('the primary mission is read from the forecast\'s own rules', () => {
  const h = (nonHome, home) => ({ ids: [], total: nonHome + home, nonHome, home, nml: nonHome, central: 0, exp: 0, oppExp: 0, oppHome: 0, oppTerritory: 0 });
  assert.equal(C.primaryParts('Unstoppable Force', 2, h(2, 1), h(0, 1)).C, 8, '4 VP for each objective outside my deployment zone');
  assert.equal(C.primaryParts('Unstoppable Force', 1, h(2, 1), h(0, 1)).C, 0, 'nothing in the first battle round');
  assert.equal(C.primaryParts('Unstoppable Force', 2, h(1, 1), h(0, 1), { kills: 1, newly: 1 }).EOT, 6, 'a unit destroyed and an objective taken this turn');
  assert.deepEqual(C.primaryParts('No Such Mission', 2, h(2, 1), h(0, 1)), { C: 9, EOT: 0 }, 'a mission it does not know: 4 VP an objective');
});

test('focus fire: a target only several units together can destroy gets them all, the easy kill is not forgotten', () => {
  const part = (mu) => ({ mu, v: 1, p: undefined });
  const hits = [
    { key: 'big', name: 'big', points: 300, wounds: 12, by: [{ key: 'a', part: part(5) }, { key: 'b', part: part(5) }, { key: 'c', part: part(5) }] },
    { key: 'small', name: 'small', points: 60, wounds: 3, by: [{ key: 'd', part: part(4) }, { key: 'a', part: part(4) }] },
  ];
  const plan = C.focusPlan(hits, (t) => t.points);
  const big = plan.find(x => x.key === 'big'), small = plan.find(x => x.key === 'small');
  assert.deepEqual(big.by.map(b => b.key).sort(), ['a', 'b', 'c'], 'all three on the big one');
  assert.ok(big.p > 0.9, `together they destroy it (${big.p})`);
  assert.deepEqual(small.by.map(b => b.key), ['d'], 'the unit that cannot reach the big one takes the small one');
  // adding one attacker at a time for the most gained (nextturn.killPlan) never starts on the big one
  const kp = N.killPlan(hits.map(t => ({ ...t, by: t.by.map(b => ({ ...b, mu: b.part.mu })) })), {}, {});
  assert.ok((kp.find(x => x.key === 'big')?.p ?? 0) < big.p, 'pair by pair it does worse');
});

test('a plan: one move per unit in the army\'s order; the holder holds, a unit in reach of an empty objective takes it', () => {
  const A = [unit('A:home', 22, 6), unit('A:mid', 22, 22), unit('A:far', 40, 8)], Bs = [unit('B:home', 22, 54), unit('B:mid', 22, 46)];
  // (Determined Acquisition pays for every objective held, the one in my own zone too)
  const plan = C.coachPlan(ctx(A, Bs, { mission: 'Determined Acquisition' }));
  assert.deepEqual(plan.moves.map(m => m.unit), A.map(u => u.key));
  const m = of(plan);
  assert.equal(m['A:home'].kind, 'hold'); assert.equal(m['A:home'].obj, 'hA'); assert.equal(m['A:home'].dist, 0);
  assert.equal(m['A:mid'].kind, 'take'); assert.ok(['c', 'e1'].includes(m['A:mid'].obj), 'an objective outside its zone that it reaches this turn');
  assert.ok(N.objectiveGap({ ...A[1], x: m['A:mid'].x, y: m['A:mid'].y }, OBJS.find(o => o.id === m['A:mid'].obj), []) <= 0, 'the move ends in range of the objective');
  assert.ok(m['A:mid'].dist <= 6 + 1e-6, 'within its Move');
  assert.ok(['advance', 'take'].includes(m['A:far'].kind), `the third unit walks towards an objective (${m['A:far'].kind})`);
  for (const x of plan.moves) { assert.ok(Array.isArray(x.why)); assert.ok(Array.isArray(x.alt)); assert.ok(x.risk >= 0 && x.risk <= 1); }
  assert.ok(plan.value > 0);
});

test('two units that only together destroy a target both charge it; alone neither is sent in', () => {
  // the target: 10 wounds, worth a lot; each of mine removes 6 in a fight; it removes 1 from them
  const T = unit('B:t', 22, 26, 10, { points: 400, ranges: [] });
  const odds = (a, d) => (a.key[0] === 'A' ? [0, 6] : [0, 1]);
  const two = [unit('A:1', 18, 18, 5, { ranges: [], oc: 0 }), unit('A:2', 26, 18, 5, { ranges: [], oc: 0 })];
  const plan = C.coachPlan(ctx(two, [T], { pair: pairOf(two, [T], odds) }));
  const m = of(plan);
  assert.equal(m['A:1'].kind, 'charge'); assert.equal(m['A:2'].kind, 'charge');
  assert.equal(m['A:1'].target, 'B:t'); assert.equal(m['A:2'].target, 'B:t');
  assert.ok(plan.on.get('B:t').pk > 0.5, `together: ${plan.on.get('B:t').pk}`);
  assert.ok(m['A:1'].chargeP > 0.5);
  assert.match(m['A:1'].why.join(' '), /with the 1 other on it/);
});

test('an objective the mission pays nothing for is left when nothing of theirs can reach it', () => {
  // Unstoppable Force pays for the objectives outside my deployment zone only
  const A = [unit('A:home', 22, 6), unit('A:mid', 22, 22)], Bs = [unit('B:home', 22, 54)];
  const m = of(C.coachPlan(ctx(A, Bs, { mission: 'Unstoppable Force' })));
  assert.notEqual(m['A:home'].kind, 'hold', 'the unit at home walks towards one that scores');
  assert.ok(m['A:home'].dist > 0);
});

test('a charge that is lost is not made: the unit it would charge destroys it', () => {
  // mine removes 1 wound of 10; theirs removes all 5 of mine
  const T = unit('B:t', 22, 26, 10, { points: 150, ranges: [] });
  const odds = (a, d) => (a.key[0] === 'A' ? [0, 1] : [0, 9]);
  const A = [unit('A:1', 22, 16, 5, { ranges: [], points: 150 })];
  const m = of(C.coachPlan(ctx(A, [T], { pair: pairOf(A, [T], odds) })));
  assert.notEqual(m['A:1'].kind, 'charge');
});

test('a favourable charge is made rather than standing still', () => {
  const T = unit('B:t', 22, 26, 5, { points: 150, ranges: [] });
  const odds = (a, d) => (a.key[0] === 'A' ? [0, 6] : [0, 1]);
  const A = [unit('A:1', 22, 16, 5, { ranges: [], points: 150, oc: 0 })];
  const m = of(C.coachPlan(ctx(A, [T], { pair: pairOf(A, [T], odds) })));
  assert.equal(m['A:1'].kind, 'charge'); assert.equal(m['A:1'].target, 'B:t');
  assert.ok(m['A:1'].mx != null, 'the move part of the charge is given');
});

test('in the last turn of the battle nothing of theirs comes after: the objective is taken whatever stands near it', () => {
  const A = [unit('A:1', 22, 22, 5, { points: 200 })], Bs = [unit('B:1', 30, 36, 10, { points: 200 })];
  const odds = (a, d) => (a.key[0] === 'B' ? [6, 9] : [0, 0]);
  const last = of(C.coachPlan(ctx(A, Bs, { pair: pairOf(A, Bs, odds), round: 5, theirTurnsLeft: 0, theirRound: 5 })));
  assert.equal(last['A:1'].kind, 'take'); assert.equal(last['A:1'].obj, 'c'); assert.equal(last['A:1'].risk, 0);
});

test('targets: a unit locked in combat with mine is not shot at (04.02), unless it is a MONSTER or VEHICLE', () => {
  const locked = unit('B:l', 22, 20, 5, { points: 300 }), open = unit('B:o', 30, 30, 5, { points: 50 });
  const A = [unit('A:f', 22, 17.4, 5), unit('A:s', 22, 8, 5)];
  assert.ok(N.engagedWith(locked, [A[0]]).length, 'the first of mine is in engagement range of it');
  const frozen = A.map(u => ({ ...u, move: 0, moveLeft: 0, noCharge: true }));
  const t1 = C.coachTargets(ctx(frozen, [locked, open]));
  assert.equal(t1.targets.get('A:s'), 'B:o', 'the shooter takes the unit that is not in combat');
  const t2 = C.coachTargets(ctx(frozen, [{ ...locked, keywords: ['VEHICLE'] }, open]));
  assert.equal(t2.targets.get('A:s'), 'B:l', 'a vehicle in combat can be shot (at -1 to hit)');
});

test('the coach plays whole games in the arena, and beats a player who never moves and one who only walks', () => {
  const table = { geo: GEO, objs: OBJS };
  const make = () => ({ A: [unit('A:1', 0, 0), unit('A:2', 0, 0), unit('A:3', 0, 0), unit('A:4', 0, 0, 10, { points: 200 })], B: [unit('B:1', 0, 0), unit('B:2', 0, 0), unit('B:3', 0, 0), unit('B:4', 0, 0, 10, { points: 200 })] });
  const idle = { name: 'idle', plan: () => [], targets: () => null };
  const coach = C.coachPolicy();
  let wins = 0, margin = 0;
  for (let seed = 1; seed <= 4; seed++) {
    const a = make(), rnd = mulberry32(seed);
    const st = { A: AR.autoDeploy(a.A, 'A', table, rnd), B: AR.autoDeploy(a.B, 'B', table, rnd), pair: pairOf(a.A, a.B, () => [1, 3]), objs: OBJS, geo: GEO, first: seed % 2 ? 'A' : 'B', mission: { A: 'Unstoppable Force', B: 'Unstoppable Force' } };
    const g = AR.playGame(st, { A: coach, B: idle }, { seed });
    if (g.winner === 'A') wins++;
    const g2 = AR.playGame(st, { A: coach, B: AR.baselinePolicy }, { seed });
    margin += g2.vp.A - g2.vp.B;
  }
  assert.equal(wins, 4, 'against a player who never moves');
  assert.ok(margin > 0, `against the old advice with the same army: ${margin} VP over 4 games`);
});
