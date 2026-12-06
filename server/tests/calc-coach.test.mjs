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
  assert.match(m['A:1'].why.join(' '), /with the 1 other unit of yours on it/);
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

test('the plan follows the turn: a unit that has moved stays; after the Movement phase nothing moves; ticked steps are left out', () => {
  const A = [unit('A:home', 22, 6), unit('A:mid', 22, 22), unit('A:far', 40, 8)], Bs = [unit('B:home', 22, 54), unit('B:mid', 22, 46)];
  const base = ctx(A, Bs, { mission: 'Determined Acquisition' });
  const full = of(C.coachPlan(base));
  assert.equal(full['A:mid'].kind, 'take'); assert.equal(full['A:mid'].fixed, false);
  // A:mid has moved 3" already: it stays where it is, the others are planned as before
  const moved = of(C.coachPlan({ ...base, done: { moved: { 'A:mid': 3 } } }));
  assert.equal(moved['A:mid'].dist, 0, 'no second move');
  assert.equal(moved['A:mid'].fixed, true);
  assert.ok(['stay', 'hold', 'charge'].includes(moved['A:mid'].kind), moved['A:mid'].kind);
  assert.equal(moved['A:far'].fixed, false);
  // the Shooting phase: nothing moves any more, shooting is still planned
  const shoot = C.coachPlan({ ...base, phase: 'shooting' });
  for (const m of shoot.moves) { assert.equal(m.fixed, true); assert.ok(m.kind === 'charge' || m.dist === 0, `${m.unit} ${m.kind} ${m.dist}`); }
  // two units in range: both shoot; one ticked as having shot is left out, and in the Charge phase nobody shoots
  const A2 = [unit('A:a', 22, 26), unit('A:b', 16, 26)], B2 = [unit('B:t', 22, 44, 5, { points: 200 })];
  const c2 = ctx(A2, B2, { phase: 'shooting' });
  const p0 = of(C.coachPlan(c2));
  assert.equal(p0['A:a'].shoot, 'B:t'); assert.equal(p0['A:b'].shoot, 'B:t');
  const p1 = of(C.coachPlan({ ...c2, done: { shot: { 'A:a': 1 } } }));
  assert.equal(p1['A:a'].shoot, null, 'it has shot'); assert.equal(p1['A:b'].shoot, 'B:t');
  for (const m of C.coachPlan({ ...c2, phase: 'charge' }).moves) assert.equal(m.shoot, null, 'the shooting is over');
  // a unit that went further than its Move made an Advance: it does not charge, and without ASSAULT weapons it does not shoot
  // (as in "a favourable charge is made": no OC, so no objective pulls at it; its target shoots nothing)
  const A3 = [unit('A:big', 22, 20, 5, { points: 150, oc: 0 })], B3 = [unit('B:x', 22, 26, 5, { points: 150, ranges: [] })];
  const odds = (a) => (a.key[0] === 'A' ? [1, 6] : [0, 1]);
  const c3 = ctx(A3, B3, { pair: pairOf(A3, B3, odds) });
  assert.equal(of(C.coachPlan(c3))['A:big'].kind, 'charge', 'it charges when it can');
  const adv = of(C.coachPlan({ ...c3, done: { moved: { 'A:big': 9 } } }))['A:big'];
  assert.notEqual(adv.kind, 'charge', 'no charge after an Advance (10.05)'); assert.equal(adv.shoot, null, 'no ASSAULT weapon: no shooting either');
  const moved6 = of(C.coachPlan({ ...c3, done: { moved: { 'A:big': 5 } } }))['A:big'];
  assert.equal(moved6.kind, 'charge', 'after a normal move it still charges'); assert.ok(moved6.need >= 3 && moved6.need <= 12, `the 2D6 it needs (${moved6.need})`);
  assert.ok((moved6.moveDist ?? 0) < 0.05, 'the move is made: only the charge is left');
  assert.equal(moved6.shoot, 'B:x', 'and it shoots its target on the way in');
  // the Fight phase: the charge is made (the unit stands in engagement range): only the fight is left; ticked, nothing
  const inFight = [{ ...A3[0], x: 22, y: 23.6 }];
  const f0 = of(C.coachPlan({ ...ctx(inFight, B3, { pair: pairOf(inFight, B3, odds) }), phase: 'fight', done: { charged: { 'A:big': 1 } } }))['A:big'];
  assert.equal(f0.kind, 'fight'); assert.equal(f0.fight.target, 'B:x'); assert.ok(f0.fight.frac > 0.9, `it removes the wounds of what it fights (${f0.fight.frac})`);
  const f1 = of(C.coachPlan({ ...ctx(inFight, B3, { pair: pairOf(inFight, B3, odds) }), phase: 'fight', done: { fought: { 'A:big': 1 } } }))['A:big'];
  assert.equal(f1.fight, null, 'it has fought');
});

test('the plan says what it leaves on the table: who holds what and how surely, what it scores, their best reply', () => {
  const A = [unit('A:home', 22, 6), unit('A:mid', 22, 24), unit('A:far', 40, 8)], Bs = [unit('B:home', 22, 54), unit('B:mid', 22, 44)];
  const plan = C.coachPlan(ctx(A, Bs, { mission: 'Determined Acquisition' }));
  assert.deepEqual(plan.objectives.map(o => o.id), OBJS.map(o => o.id));
  const centre = plan.objectives.find(o => o.id === 'c'), home = plan.objectives.find(o => o.id === 'hA'), theirs = plan.objectives.find(o => o.id === 'hB');
  assert.equal(home.owner, 'me'); assert.equal(home.was, 'me'); assert.ok(home.keep > 0.9, 'nothing of theirs gets to my home');
  assert.equal(theirs.owner, 'them'); assert.equal(theirs.keep, 0);
  assert.equal(centre.owner, 'me', 'the unit beside the centre takes it'); assert.equal(centre.was, null);
  assert.ok(centre.keep < home.keep, `a unit of theirs can come: it is less sure (${centre.keep})`); assert.ok(centre.bringAll >= 10 && centre.movers.some(m => m.key === 'B:mid'), JSON.stringify(centre));
  assert.ok(plan.score.now >= 2, `an objective taken this turn pays at once (${plan.score.now})`);
  assert.ok(plan.score.next > 0 && plan.score.deny >= 0);
  for (const t of plan.threats) { assert.ok(t.loss >= 0 && t.loss <= 1 && t.p >= 0 && t.p <= 1); assert.ok(t.by.length && t.by.every(b => b.key[0] === 'B')); assert.ok(A.some(u => u.key === t.unit)); }
  // as plain data (it crosses a worker): no Map left, and it survives JSON
  const plain = C.plainPlan(plan), round = JSON.parse(JSON.stringify(plain));
  assert.deepEqual(round.moves, JSON.parse(JSON.stringify(plan.moves)));
  assert.equal(typeof round.targets, 'object'); assert.equal(typeof round.on, 'object'); assert.equal(round.ctx, undefined);
  assert.deepEqual(Object.keys(round.targets).sort(), [...plan.targets.keys()].sort());
});

test('an objective left open that they can walk onto costs what it would pay them', () => {
  // my unit stands on the objective on my side; theirs is a move away from it. Leaving it lets them take it (and score
  // it): with that counted the plan is worth less than with it left out, and it is never worth more
  const A = [unit('A:keep', 8, 22)], Bs = [unit('B:near', 8, 31)];
  const c = ctx(A, Bs, { pair: pairOf(A, Bs, () => [0, 0]) });
  const K1 = C.coachContext(c), K0 = C.coachContext(c, { expose: 0 });
  const open = { hA: null, c: null, e1: null, e2: null, hB: 'B' }, keep = {};
  assert.ok(K1.stateValue(open, keep) < K0.stateValue(open, keep) - 1, `an open objective in their reach is counted (${K1.stateValue(open, keep)} v ${K0.stateValue(open, keep)})`);
  // one they cannot reach in their turn costs nothing
  const far = ctx(A, [unit('B:far', 30, 56)], { pair: pairOf(A, [unit('B:far', 30, 56)], () => [0, 0]) });
  const F1 = C.coachContext(far), F0 = C.coachContext(far, { expose: 0 });
  const mineOnly = { hA: null, c: null, e1: null, e2: null, hB: 'B' };
  assert.ok(Math.abs(F1.stateValue({ ...mineOnly, e2: 'B' }, keep) - F0.stateValue({ ...mineOnly, e2: 'B' }, keep)) < 1e-9 || F1.stateValue(mineOnly, keep) <= F0.stateValue(mineOnly, keep));
  // their reserves count: a unit of theirs that is not on the table can arrive on an objective I leave
  const withRes = C.coachContext({ ...far, reserves: { theirs: [{ key: 'B:drop', name: 'drop', oc: 5, ranges: [], melee: true, deepStrike: true, base: 0.63, points: 100, keywords: [], left: 5, total: 5 }] } });
  assert.ok(withRes.danger.some(d => d.movers.some(m => m.key === 'B:drop' && m.via === 'reserves')), 'the unit in reserves is among those that can come');
});

// the plan's own moves made on the table: units at the plan's places, counted as moved
const applied = (c, plan) => {
  const len = (m) => (m.kind === 'charge' ? (m.moveDist ?? 0) : m.dist ?? 0), by = of(plan);
  const moved = { ...(c.done?.moved ?? {}) };
  const mine = c.mine.map(u => { const m = by[u.key]; if (m.fixed || !(len(m) > 0.05)) return u; moved[u.key] = len(m); return { ...u, x: m.mx ?? m.x, y: m.my ?? m.y }; });
  return { ...c, mine, done: { ...(c.done ?? {}), moved } };
};

test('a plan made is a plan kept: once its moves are on the table, planning again moves nothing else', () => {
  // round 1, nothing of theirs near: one unit holds home, three walk out towards the same objectives
  const mk = () => [unit('A:h', 22, 5), unit('A:1', 17, 9), unit('A:2', 27, 9), unit('A:3', 22, 11), unit('A:4', 12, 8)];
  const Bs = [unit('B:1', 22, 53), unit('B:2', 30, 52)];
  for (const round of [1, 2]) {
    const c = ctx(mk(), Bs, { round, theirRound: round, theirTurnsLeft: 6 - round });
    const p1 = C.coachPlan(c), c2 = applied(c, p1), p2 = C.coachPlan(c2), was = of(p1);
    assert.ok(p1.moves.some(m => m.dist > 0.05), `round ${round}: the plan moves something`);
    for (const m of p2.moves) {
      const before = was[m.unit];
      if (before.dist > 0.05) assert.ok(m.fixed && m.dist === 0, `${m.unit} has made its move`);
      else assert.ok(!(m.dist > 0.05), `round ${round}: ${m.unit} was to stay (${before.kind}) and is now sent ${m.dist.toFixed(1)}" (${m.kind} ${m.label})`);
    }
    // ... and the table the plan promised is the table it now sees
    for (const o of p1.objectives) assert.equal(p2.objectives.find(x => x.id === o.id).owner, o.owner, `round ${round}: ${o.label} is whose the plan said`);
  }
});

test('an Advance onto an objective ends on it: the way round a wall is counted, not the gap through it', () => {
  // bikes (they go round dense terrain) 8" short of the centre in a straight line, a long wall in between
  const wall = { id: 'w', cls: 'ruin', cat: 'dense', h: 5, poly: [[10, 22], [34, 22], [34, 24], [10, 24]] };
  const geo = { ...GEO, pieces: [wall] };
  const bike = (key, x, y) => unit(key, x, y, 3, { keywords: ['MOUNTED'], move: 12, oc: 6 });
  const Bs = [unit('B:1', 22, 55)];
  const c = { ...ctx([bike('A:b', 22, 14)], Bs, { round: 2 }), geo };
  const gap = N.objectiveGap(c.mine[0], OBJS[1], geo.pieces);
  assert.ok(gap < 12.5 && gap > 8, `in a straight line the centre is within a move and an Advance (${gap.toFixed(1)}")`);
  const plan = C.coachPlan(c, { trace: 'A:b' });
  const onto = plan.trace.filter(t => /^(adv|obj):c$/.test(t.id));
  for (const t of onto) assert.ok(N.objectiveGap({ ...c.mine[0], x: t.x, y: t.y }, OBJS[1], geo.pieces) <= 1e-6, `${t.id} ends in range of the centre (ends at ${t.x.toFixed(1)}, ${t.y.toFixed(1)}, ${t.dist.toFixed(1)}" on)`);
  for (const t of onto) assert.ok(t.dist > gap + 3, `${t.id}: ${t.dist.toFixed(1)}" round the wall, not the ${gap.toFixed(1)}" through it`);
  // the same unit with no wall: a normal move takes it
  const open = C.coachPlan({ ...c, geo: GEO }, { trace: 'A:b' });
  assert.ok(open.trace.some(t => t.id === 'obj:c' && Math.abs(t.dist - (gap + 0.75)) < 0.6), 'with no wall it is the gap');
  // and every move of a plan that says it takes an objective ends on it
  const m = of(plan)['A:b'];
  for (const id of m.holds) assert.ok(N.objectiveGap({ ...c.mine[0], x: m.x, y: m.y }, OBJS.find(o => o.id === id), geo.pieces) <= 1e-6, `holds ${id}`);
});

test('an Advance onto an objective says the roll it needs and that roll\'s chance: "on a 3+", and "on any roll" when a 1 is enough', () => {
  // one unit (Move 6) set further and further short of the centre, their unit far off
  const seen = new Map();
  for (let d = 8; d <= 17; d += 0.25) {
    const t = C.coachPlan(ctx([unit('A:1', 22, 30 - d, 3)], [unit('B:1', 22, 57)]), { trace: 'A:1' }).trace.find(x => x.id === 'adv:c');
    if (!t) continue;
    assert.ok(t.adv && t.roll >= 1 && t.roll <= 6 && Math.abs(t.p - (7 - t.roll) / 6) < 1e-9, `${d}": a ${t.roll}+ is ${(7 - t.roll)} in 6 (${t.p})`);
    assert.ok(t.dist > 6 && t.dist <= 6 + t.roll + 1e-6 && t.dist > 6 + t.roll - 1 - 1e-6, `${d}": ${t.dist.toFixed(2)}" on needs a ${t.roll}`);
    assert.equal(t.why[0], t.roll === 1 ? 'an Advance gets there on any roll' : `an Advance gets there on a ${t.roll}+`);
    seen.set(t.roll, d);
  }
  assert.deepEqual([...seen.keys()].sort(), [1, 2, 3, 4, 5, 6], 'every roll from 1 to 6 met');
});

test('a charge is weighed from where the move ends: round a wall the roll is longer than through it', () => {
  // bikes (they go round dense terrain) and a unit of theirs 13" on, a long wall in between
  const wall = { id: 'w', cls: 'ruin', cat: 'dense', h: 5, poly: [[6, 22], [38, 22], [38, 24], [6, 24]] };
  const bike = unit('A:b', 22, 14, 3, { keywords: ['MOUNTED'], move: 12 });
  const Bs = [unit('B:1', 22, 30)];
  const p2 = (need) => { let n = 0; for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) if (a + b >= need) n++; return n / 36; };
  const open = C.coachPlan(ctx([bike], Bs), { trace: 'A:b' }).trace.find(t => t.id === 'chg:B:1');
  assert.ok(open && open.need === 3 && open.p > 0.95, `with no wall: a 12" move, then a charge on a 3+ (${open?.need}+, ${open?.p})`);
  const round = C.coachPlan({ ...ctx([bike], Bs), geo: { ...GEO, pieces: [wall] } }, { trace: 'A:b' }).trace.find(t => t.id === 'chg:B:1');
  // (it may be no option at all: the way round is too long for the roll to be worth weighing)
  if (round) {
    const gap = N.unitGap({ ...bike, x: round.mx, y: round.my }, Bs[0]);
    assert.equal(round.need, Math.max(3, Math.ceil(gap - 1e-9)), `the roll is the gap from where the move ends (${gap.toFixed(1)}")`);
    assert.ok(Math.abs(round.p - p2(round.need)) < 1e-9, 'and its chance is that roll\'s');
    assert.ok(round.need > open.need + 2, `round the wall the charge is longer: ${round.need}+ against ${open.need}+`);
  }
});

test('a unit on an objective can charge from where it stands: the roll that fails leaves it there', () => {
  // mine on the centre, theirs 8" away: moving up first makes the charge sure but leaves the centre
  const mine = unit('A:h', 22, 30, 5, { points: 100 });
  const Bs = [unit('B:1', 22, 39.1, 5, { points: 150 })];
  const gap = N.unitGap(mine, Bs[0]);
  assert.ok(gap > 6.5 && gap <= 9, `the gap is a long charge (${gap.toFixed(1)}")`);
  // in a fight mine destroys theirs; theirs does little
  const pair = pairOf([mine], Bs, (a) => (a.key === 'A:h' ? [0, 9] : [1, 1]));
  const plan = C.coachPlan(ctx([mine], Bs, { pair }), { trace: 'A:h' });
  const tr = Object.fromEntries(plan.trace.map(t => [t.id, t]));
  const hc = tr['hc:B:1'], chg = tr['chg:B:1'], stay = tr.stay;
  assert.ok(hc && chg && stay, `the options: ${plan.trace.map(t => t.id).join(', ')}`);
  assert.ok(hc.moveDist === 0 && hc.mx === mine.x && hc.my === mine.y, 'it does not move before the charge');
  assert.equal(hc.need, Math.ceil(gap - 1e-9));
  assert.ok(hc.p < chg.p && chg.need === 3, `the roll from the objective is longer (${hc.need}+ against ${chg.need}+)`);
  assert.ok(Math.abs(hc.objP.c - (1 - hc.p)) < 1e-9, 'its OC counts on the centre when the roll fails');
  assert.ok(!(chg.objP?.c > 0.05), 'the unit that moved up first is off the centre either way');
  assert.ok(hc.total > stay.total, `a charge that costs nothing when it fails beats standing still (${hc.total.toFixed(2)} v ${stay.total.toFixed(2)})`);
  // the plan gives it out as a charge with no move, and says which objective it stays on
  const m = of(plan)['A:h'];
  if (m.kind === 'charge' && m.held) { assert.equal(m.held, 'c'); assert.equal(m.moveDist, 0); assert.ok(m.why.some(w => /still holds/.test(w))); }
  // with the option switched off there is only the charge that moves up
  assert.ok(!C.coachPlan(ctx([mine], Bs, { pair }), { trace: 'A:h', holdCharge: 0 }).trace.some(t => t.id === 'hc:B:1'));
});

test('their stratagems against the plan, by the CP they have: Overwatch where a move ends, Heroic Intervention on a charger, Counteroffensive in the fights', () => {
  const A = [unit('A:1', 12, 16, 5, { ranges: [], points: 150 }), unit('A:2', 32, 16, 5, { ranges: [], points: 150 })];
  const Bs = [unit('B:t1', 12, 26, 5, { ranges: [], points: 150 }), unit('B:t2', 32, 26, 5, { ranges: [], points: 150 }), unit('B:gun', 22, 40, 5, { melee: false }), unit('B:hi', 12, 35, 5, { ranges: [] })];
  const pair = pairOf(A, Bs, (a) => (a.key[0] === 'A' ? [0, 6] : a.key === 'B:gun' ? [4, 0] : [0, 1]));
  const plan = C.coachPlan(ctx(A, Bs, { pair }));
  assert.deepEqual(plan.moves.map(m => m.kind), ['charge', 'charge']);
  assert.deepEqual(plan.answers.map(a => [a.kind, a.when, a.cp]), [['overwatch', 'movement', 1], ['heroic', 'charge', 1], ['counteroffensive', 'fight', 2]]);
  const by = Object.fromEntries(plan.answers.map(a => [a.kind, a]));
  // (15.09) snap shooting hits on 6s only: a quarter of the 4 wounds its shooting does
  assert.equal(by.overwatch.by, 'B:gun'); assert.ok(Math.abs(by.overwatch.mu - 4 * N.SNAP_SHARE) < 1e-9, String(by.overwatch.mu));
  assert.match(by.overwatch.text, /^Fire Overwatch \(1 CP\): B:gun snap-shoots A:\d where its move ends \(hits on 6s only: about 1\.0 of its 5 wounds\)$/);
  // (15.11) the unit of theirs that is charged itself is in combat by then: only the free one within 12" can come
  assert.equal(by.heroic.unit, 'A:1'); assert.equal(by.heroic.by, 'B:hi'); assert.ok(!/B:t2/.test(by.heroic.text), by.heroic.text);
  // by their CP: with 1 no Counteroffensive (2 CP), with none nothing; not known = any
  assert.deepEqual(C.coachPlan(ctx(A, Bs, { pair, cp: { them: 1 } })).answers.map(a => a.kind), ['overwatch', 'heroic']);
  assert.deepEqual(C.coachPlan(ctx(A, Bs, { pair, cp: { them: 0 } })).answers, []);
  // once my moves are made there is no Overwatch to come
  assert.deepEqual(C.coachPlan(ctx(A, Bs, { pair, phase: 'charge' })).answers.map(a => a.kind), ['heroic', 'counteroffensive']);
  // a gun more than 24" from where every move ends cannot snap-shoot; a unit more than 12" from the charger cannot intervene
  const gunFar = C.coachPlan(ctx(A, Bs.map(b => (b.key === 'B:gun' ? { ...b, y: 58 } : b)), { pair }));
  assert.ok(!gunFar.answers.some(a => a.kind === 'overwatch'), JSON.stringify(gunFar.answers.map(a => a.text)));
  const hiFar = C.coachPlan(ctx(A, Bs.map(b => (b.key === 'B:hi' ? { ...b, y: 44 } : b)), { pair }));
  assert.deepEqual(hiFar.moves.map(m => m.target), ['B:t1', 'B:t2']);
  assert.deepEqual(hiFar.answers.map(a => a.kind), ['overwatch', 'counteroffensive'], JSON.stringify(hiFar.answers.map(a => a.text)));
});

test('their reply goes for what holds an objective, and a unit that will not survive there does not keep it', () => {
  // two of mine on the centre: a big unit they can destroy and a small one they cannot reach as well
  const big = unit('A:big', 22, 28, 10, { points: 200 }), small = unit('A:small', 22, 31.5, 2, { points: 40, oc: 4 });
  const far = unit('A:far', 6, 6, 5, { points: 200, oc: 0 });
  const Bs = [unit('B:1', 22, 44, 5, { points: 150 }), unit('B:2', 26, 44, 5, { points: 150 }), unit('B:3', 18, 44, 5, { points: 150 })];
  // each of theirs removes 4 wounds of a unit of mine by shooting; mine do next to nothing
  const pair = pairOf([big, small, far], Bs, (a, d) => (a.key[0] === 'B' ? [4, 0] : [0.2, 0.2]));
  const c = ctx([big, small, far], Bs, { pair, round: 2, phase: 'fight', done: { fought: {} } });
  const withHold = C.coachPlan(c), noHold = C.coachPlan(c, { holdW: 0 });
  const centre = (p) => p.objectives.find(o => o.id === 'c');
  assert.equal(centre(withHold).owner, 'me');
  const lossOf = (p, k) => p.threats.find(t => t.unit === k)?.loss ?? 0;
  assert.ok(lossOf(withHold, 'A:big') + lossOf(withHold, 'A:small') >= lossOf(noHold, 'A:big') + lossOf(noHold, 'A:small') - 1e-9, 'the units on the objective draw no less of their fire when holding counts');
  // the OC still alive after their turn keeps the objective: the big unit alone is destroyed and the objective goes
  // with it; with the small unit they do not get to, it is kept
  assert.ok(lossOf(C.coachPlan(c, { hedge: 0 }), 'A:big') > 0.8, `by their best reply alone the big unit is destroyed (${lossOf(C.coachPlan(c, { hedge: 0 }), 'A:big').toFixed(2)})`);
  assert.ok(lossOf(withHold, 'A:big') > 0.6 && lossOf(withHold, 'A:big') < lossOf(C.coachPlan(c, { hedge: 0 }), 'A:big'), `with their attacks spread mixed in, most of it is lost (${lossOf(withHold, 'A:big').toFixed(2)})`);
  const alone = C.coachPlan(ctx([big, far], Bs, { pair, round: 2, phase: 'fight', done: { fought: {} } }));
  assert.ok(centre(alone).keep < 0.3, `held by a unit that does not survive: ${centre(alone).keep.toFixed(2)}`);
  assert.ok(centre(withHold).keep > centre(alone).keep + 0.2, `a second unit they do not get to keeps it: ${centre(withHold).keep.toFixed(2)}`);
  // (counted by all the OC there and the biggest unit's risk alone, the second unit made no difference)
  const old = C.coachPlan(c, { keepAlive: 0 });
  assert.ok(centre(old).keep < centre(withHold).keep, `by all OC and the biggest unit's risk: ${centre(old).keep.toFixed(2)}`);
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

test('the order of my fights (12.04): units that charged first, then the fight where striking first saves most', () => {
  // gain = the share of its target it removes x the share of it the target would remove x (what it is worth + what the target is worth)
  const rows = [
    { key: 'slow', target: 't1', first: false, frac: 1, back: 0.9, loss: 6, worth: 4 },     // 9: both hit hard
    { key: 'safe', target: 't2', first: false, frac: 1, back: 0, loss: 6, worth: 9 },       // 0: nothing strikes back at it
    { key: 'weak', target: 't3', first: false, frac: 0.1, back: 0.9, loss: 6, worth: 4 },   // 0.9: it takes little off what strikes back
    { key: 'charger', target: 't4', first: true, frac: 0.2, back: 0.1, loss: 2, worth: 2 }, // 0.08, but it charged
  ];
  const out = C.fightOrder(rows);
  assert.deepEqual(out.map(r => r.key), ['charger', 'slow', 'weak', 'safe']);
  assert.deepEqual(out.map(r => r.order), [1, 2, 3, 4]);
  assert.ok(Math.abs(out[1].gain - 9) < 1e-9 && out[3].gain === 0);
  // equal gains keep the order they came in
  assert.deepEqual(C.fightOrder([{ key: 'a', frac: 0.5, back: 0.5, loss: 1, worth: 1 }, { key: 'b', frac: 0.5, back: 0.5, loss: 1, worth: 1 }]).map(r => r.key), ['a', 'b']);
  assert.deepEqual(C.fightOrder([]), []);
});

test('a plan with two fights on the table says which to fight first, and the Counteroffensive line names that unit', () => {
  // two fights that are on already: A:1 against a unit that hits back hard, A:2 against one that does not
  const A = [unit('A:1', 12, 20, 5, { ranges: [], points: 150 }), unit('A:2', 32, 20, 5, { ranges: [], points: 150 })];
  const Bs = [unit('B:1', 12, 23.2, 5, { ranges: [], points: 150 }), unit('B:2', 32, 23.2, 5, { ranges: [], points: 150 })];
  const odds = (a, d) => (a.key[0] === 'A' ? [0, 4] : a.key === 'B:1' ? [0, 4] : [0, 0.5]);
  const plan = C.coachPlan(ctx(A, Bs, { pair: pairOf(A, Bs, odds), phase: 'fight' }));
  const m = of(plan);
  assert.equal(m['A:1'].kind, 'fight'); assert.equal(m['A:2'].kind, 'fight');
  assert.equal(m['A:1'].fight.order, 1, 'the fight where the other side hits back hardest is fought first');
  assert.equal(m['A:2'].fight.order, 2);
  assert.ok(m['A:1'].fight.gain > m['A:2'].fight.gain);
  assert.equal(plan.fightFirst, 'A:1');
  assert.match(plan.answers.find(a => a.kind === 'counteroffensive').text, /Fight first with A:1$/);
  // a unit that has fought is out of the order
  const after = C.coachPlan(ctx(A, Bs, { pair: pairOf(A, Bs, odds), phase: 'fight', done: { fought: { 'A:1': true } } }));
  assert.equal(of(after)['A:1'].fight, null); assert.equal(of(after)['A:2'].fight.order, 1); assert.equal(after.fightFirst, null);
  // no order is given when the parameter is off
  assert.equal(of(C.coachPlan(ctx(A, Bs, { pair: pairOf(A, Bs, odds), phase: 'fight' }), { fightOrder: 0 }))['A:1'].fight.order, undefined);
});

test('the order to shoot a target in: the unit with nothing else in its sights first', () => {
  // T1 takes both units to destroy; A:far reaches only T1, A:near could also shoot T2
  const T1 = unit('B:t1', 22, 30, 10, { points: 300, ranges: [] }), T2 = unit('B:t2', 22, 50, 5, { points: 60, ranges: [] });
  const A = [unit('A:near', 30, 36, 5, { ranges: [24] }), unit('A:far', 22, 9, 5, { ranges: [24] })];
  const pair = pairOf(A, [T1, T2], (a) => (a.key[0] === 'A' ? [5, 1] : [0, 1]));
  const { kills, targets } = C.coachTargets(ctx(A.map(u => ({ ...u, moveLeft: 0, noCharge: true })), [T1, T2], { pair }));
  assert.equal(targets.get('A:near'), 'B:t1'); assert.equal(targets.get('A:far'), 'B:t1');
  const by = Object.fromEntries(kills.find(k => k.key === 'B:t1').by.map(b => [b.key, b]));
  assert.equal(by['A:far'].alt, 0, 'only T1 is in its range'); assert.equal(by['A:far'].altKey, null);
  assert.equal(by['A:near'].altKey, 'B:t2'); assert.ok(by['A:near'].alt > 0);
  assert.deepEqual([by['A:far'].order, by['A:near'].order], [1, 2], 'the unit that could shoot something else shoots last');
});

test('my own stratagem worth a command point: Explosives on an unengaged unit within 8" of a GRENADES unit that has not Advanced', () => {
  // six D6, a mortal wound on each 4+: at least k of them
  assert.deepEqual([0, 1, 2, 3, 6, 7].map(k => N.explosivesAtLeast(k)), [1, 63 / 64, 57 / 64, 42 / 64, 1 / 64, 0]);
  const g = unit('A:g', 22, 21, 5, { keywords: ['Infantry', 'Grenades'] }), t = unit('B:t', 22, 30, 2, { ranges: [], points: 120 });
  const pair = pairOf([g], [t], (a) => (a.key[0] === 'A' ? [1, 1] : [0, 1]));
  const plan = C.coachPlan(ctx([g], [t], { pair }));
  assert.ok(!plan.moves[0].adv, plan.moves[0].kind);
  assert.deepEqual(plan.tricks.map(x => [x.kind, x.when, x.cp, x.unit, x.on]), [['explosives', 'shooting', 1, 'A:g', 'B:t']]);
  // two wounds left: destroyed when two of the six dice come up 4+ (57 in 64)
  assert.ok(Math.abs(plan.tricks[0].p - 57 / 64) < 1e-9); assert.equal(plan.tricks[0].wounds, 2);
  assert.equal(plan.tricks[0].text, 'Explosives (1 CP): A:g on B:t, within 8" - six dice, a mortal wound on each 4+ (it has 2 wounds left: destroyed 89% of the time)');
  // a big unit: three mortal wounds on average, and how often that is all of it only when it can be
  const big = unit('B:t', 22, 30, 10, { ranges: [], points: 120 });
  assert.match(C.coachPlan(ctx([g], [big], { pair: pairOf([g], [big], (a) => (a.key[0] === 'A' ? [1, 1] : [0, 1])) })).tricks[0].text, /\(3 of its 10 wounds on average\)$/);
  const six = unit('B:t', 22, 30, 6, { ranges: [], points: 120 });
  assert.match(C.coachPlan(ctx([g], [six], { pair: pairOf([g], [six], (a) => (a.key[0] === 'A' ? [1, 1] : [0, 1])) })).tricks[0].text, /\(3 of its 6 wounds on average\)$/, '1 in 64: not worth a line');
  const four = unit('B:t', 22, 30, 4, { ranges: [], points: 120 });
  assert.match(C.coachPlan(ctx([g], [four], { pair: pairOf([g], [four], (a) => (a.key[0] === 'A' ? [1, 1] : [0, 1])) })).tricks[0].text, /\(3 of its 4 wounds on average, destroys it 34% of the time\)$/);
  assert.deepEqual(C.plainPlan(plan).tricks.map(x => x.kind), ['explosives'], 'the plan that crosses to the page carries it');
  // by my CP (not known = any); without the keyword; with the target more than 8" from where the move ends
  assert.deepEqual(C.coachPlan(ctx([g], [t], { pair, cp: { me: 0 } })).tricks, []);
  assert.deepEqual(C.coachPlan(ctx([g], [t], { pair, cp: { me: 1 } })).tricks.map(x => x.kind), ['explosives']);
  assert.deepEqual(C.coachPlan(ctx([{ ...g, keywords: ['Infantry'] }], [t], { pair })).tricks, []);
  const far = C.coachPlan(ctx([{ ...g, moveLeft: 0, y: 12 }], [t], { pair, phase: 'shooting' }));
  assert.deepEqual(far.tricks, [], JSON.stringify(far.moves.map(m => [m.kind, m.x, m.y])));
  // an enemy unit that is engaged cannot be picked; a unit that has shot or Advanced cannot throw; after the Shooting phase it is gone
  const m = unit('A:m', 22, 32.4, 5, { ranges: [] }), pair2 = pairOf([g, m], [t], (a) => (a.key[0] === 'A' ? [1, 1] : [0, 1]));
  assert.ok(N.engagedWith(t, [m]).length, 'A:m stands in engagement range of B:t');
  assert.deepEqual(C.coachPlan(ctx([g, m], [t], { pair: pair2 })).tricks, []);
  assert.deepEqual(C.coachPlan(ctx([g], [t], { pair, phase: 'shooting', done: { moved: { 'A:g': 0 }, shot: { 'A:g': 1 } } })).tricks, []);
  assert.deepEqual(C.coachPlan(ctx([g], [t], { pair, phase: 'shooting', done: { moved: { 'A:g': 9 } } })).tricks, [], 'it went 9" with Move 6: an Advance');
  assert.deepEqual(C.coachPlan(ctx([g], [t], { pair, phase: 'shooting', done: { moved: { 'A:g': 3 } } })).tricks.map(x => x.kind), ['explosives']);
  assert.deepEqual(C.coachPlan(ctx([g], [t], { pair, phase: 'charge' })).tricks, []);
});

test('Smokescreen (1 CP) is named when I mean to shoot a SMOKE unit of theirs, by their CP and only up to my Shooting phase', () => {
  const A = [unit('A:gun', 22, 14, 5, { melee: false, moveLeft: 0 })], tank = unit('B:tank', 22, 30, 1, { ranges: [], keywords: ['Vehicle', 'Smoke'], points: 150 });
  const pair = pairOf(A, [tank], (a) => (a.key[0] === 'A' ? [1, 0] : [0, 1]));
  const plan = C.coachPlan(ctx(A, [tank], { pair, phase: 'shooting', done: { moved: { 'A:gun': 0 } } }));
  assert.equal(plan.targets.get('A:gun'), 'B:tank');
  const sm = plan.answers.find(a => a.kind === 'smokescreen');
  assert.ok(sm, JSON.stringify(plan.answers.map(a => a.kind)));
  assert.deepEqual([sm.when, sm.cp, sm.by], ['shooting', 1, 'B:tank']);
  assert.equal(sm.text, 'Smokescreen (1 CP): B:tank gets the benefit of cover this phase: your shots at it hit one worse');
  assert.ok(!C.coachPlan(ctx(A, [tank], { pair, phase: 'shooting', cp: { them: 0 } })).answers.some(a => a.kind === 'smokescreen'));
  assert.ok(!C.coachPlan(ctx(A, [{ ...tank, keywords: ['Vehicle'] }], { pair, phase: 'shooting' })).answers.some(a => a.kind === 'smokescreen'));
  assert.ok(!C.coachPlan(ctx(A, [tank], { pair, phase: 'charge' })).answers.some(a => a.kind === 'smokescreen'));
});

test('no move ends within engagement range of their models (09.05, 09.06): beside them on an objective, short of them on the way, and the move before a charge stops clear of a unit in the way', () => {
  const weak = (a) => (a.key[0] === 'A' ? [0, 0.2] : [0, 3]), strong = (a) => (a.key[0] === 'A' ? [0, 6] : [0, 1]);
  const centre = OBJS.find(o => o.id === 'c');
  const run = (A, Bs, odds, legal) => {
    const c = ctx(A, Bs, { pair: pairOf(A, Bs, odds) }), plan = C.coachPlan(c, { legal, trace: A[0].key });
    const end = (q) => ({ ...A[0], x: q.mx ?? q.x, y: q.my ?? q.y }), gap = (q) => Math.min(...Bs.map(t => N.unitGap(end(q), t)));
    return { plan, opt: Object.fromEntries(plan.trace.map(q => [q.id, { ...q, gap: gap(q), far: q.moveDist ?? q.dist, onC: N.objectiveGap(end(q), centre, []) <= 0 }])), gaps: plan.trace.filter(q => (q.moveDist ?? q.dist) > 0.05).map(gap),
      moved: plan.moves.filter(m => (m.moveDist ?? m.dist) > 0.05).map(m => Math.min(...Bs.map(t => N.unitGap({ ...A[0], x: m.mx ?? m.x, y: m.my ?? m.y }, t)))) };
  };
  // 1 · their unit stands on the centre, mine comes straight at it: the place in range of the marker is 1.9" from them
  const a1 = [unit('A:1', 22, 22, 5, { ranges: [] })], b1 = [unit('B:t', 22, 29.5, 5, { ranges: [], melee: false })];
  const was = run(a1, b1, weak, 0), now = run(a1, b1, weak, 1);
  assert.ok(was.opt['obj:c'].gap < N.ENGAGEMENT && was.opt['obj:c'].onC, `before: ${was.opt['obj:c'].gap}`);
  assert.ok(now.opt['obj:c'].gap > N.ENGAGEMENT && now.opt['obj:c'].onC && now.opt['obj:c'].far <= 6 + 1e-6, JSON.stringify([now.opt['obj:c'].gap, now.opt['obj:c'].far]));
  assert.match(now.opt['obj:c'].why.join(), /beside their models on it/);
  assert.ok(was.gaps.some(g => g <= N.ENGAGEMENT) && now.gaps.every(g => g > N.ENGAGEMENT), JSON.stringify(now.gaps.map(g => +g.toFixed(2))));
  assert.ok(now.moved.every(g => g > N.ENGAGEMENT));
  // 2 · their unit beside the centre, in the way of a slanting approach: no place in range of the marker is clear of it
  //     within a normal move, so the objective is walked towards (short of them), not onto
  const a2 = [unit('A:1', 27.5, 22.5, 5, { ranges: [] })], b2 = [unit('B:t', 25, 28.6, 5, { ranges: [], melee: false })];
  const was2 = run(a2, b2, weak, 0), now2 = run(a2, b2, weak, 1);
  assert.ok(was2.opt['obj:c'] && was2.opt['obj:c'].gap < N.ENGAGEMENT);
  assert.equal(now2.opt['obj:c'], undefined); assert.ok(now2.opt['go:c'] && now2.opt['go:c'].gap > N.ENGAGEMENT && !now2.opt['go:c'].onC);
  assert.ok(now2.gaps.every(g => g > N.ENGAGEMENT), JSON.stringify(now2.gaps.map(g => +g.toFixed(2))));
  // 3 · a charge past another unit of theirs: the move stops clear of that one too, and the roll is the longer for it;
  //     an Advance that would end on their models is not offered
  const a3 = [unit('A:1', 22, 14, 5, { ranges: [], points: 150 })], b3 = [unit('B:t', 22, 26.5, 5, { ranges: [], points: 150 }), unit('B:mid', 25.2, 21.6, 5, { ranges: [], melee: false, points: 40 })];
  const was3 = run(a3, b3, strong, 0), now3 = run(a3, b3, strong, 1);
  assert.ok(was3.opt['chg:B:t'].gap < N.ENGAGEMENT && was3.opt['chg:B:t'].need === 6);
  assert.ok(now3.opt['chg:B:t'].gap > N.ENGAGEMENT && now3.opt['chg:B:t'].need === 8 && now3.opt['chg:B:t'].p < was3.opt['chg:B:t'].p, JSON.stringify([now3.opt['chg:B:t'].gap, now3.opt['chg:B:t'].need]));
  assert.ok(was3.opt['adv:c'] && now3.opt['adv:c'] === undefined);
  assert.ok(now3.gaps.every(g => g > N.ENGAGEMENT), JSON.stringify(now3.gaps.map(g => +g.toFixed(2))));
  // (an Advance that their models stop no further on than a normal move is not offered as one)
  assert.ok(Object.values(now3.opt).every(q => !q.adv || q.far > 6 || q.roll != null), JSON.stringify(Object.values(now3.opt).filter(q => q.adv).map(q => [q.id, q.far])));
});

test('their turn is theirs to play: part of a unit\'s risk is their attacks spread over what they reach, not only their best reply (hedge)', () => {
  // two of theirs in range of two of mine, each takes 3 of 5 wounds off what it shoots; mine cannot hurt them, the Movement phase is over
  const A = [unit('A:1', 12, 24, 5, { points: 300 }), unit('A:2', 32, 24, 5, { points: 60 })];
  const Bs = [unit('B:1', 16, 44), unit('B:2', 28, 44)];
  const pair = pairOf(A, Bs, (a) => (a.key[0] === 'B' ? [3, 2] : [0.2, 0.2]));
  const at = (hedge) => { const plan = C.coachPlan(ctx(A, Bs, { pair, phase: 'shooting' }), { hedge }); return { m: of(plan), th: Object.fromEntries(plan.threats.map(t => [t.unit, t])) }; };
  const focus = at(0), mix = at(0.5), spread = at(1);
  // their best reply alone: both on the unit worth more, the other is called safe
  assert.ok(focus.m['A:1'].risk > 0.9 && focus.m['A:2'].risk === 0, `${focus.m['A:1'].risk} / ${focus.m['A:2'].risk}`);
  assert.deepEqual(Object.keys(focus.th), ['A:1']);
  // with the spread reply mixed in the cheap unit is at some risk, the dear one a little less, and the rows say who
  assert.ok(mix.m['A:2'].risk > 0.04 && mix.m['A:2'].risk < 0.2, `the cheap unit: ${mix.m['A:2'].risk.toFixed(3)}`);
  assert.ok(mix.m['A:1'].risk < focus.m['A:1'].risk - 0.04 && mix.m['A:1'].risk > 0.7, `the dear unit: ${mix.m['A:1'].risk.toFixed(3)}`);
  assert.deepEqual(mix.th['A:2'].by.map(b => b.key).sort(), ['B:1', 'B:2']);
  assert.ok(Math.abs(mix.th['A:2'].loss - mix.m['A:2'].risk) < 1e-9 && mix.th['A:2'].p < mix.th['A:2'].loss, 'the row carries the same figure; destroyed outright is less likely than hurt');
  // the mix is half way between the two
  assert.ok(Math.abs(mix.m['A:1'].risk - (focus.m['A:1'].risk + spread.m['A:1'].risk) / 2) < 1e-6 && Math.abs(mix.m['A:2'].risk - spread.m['A:2'].risk / 2) < 1e-6);
  // spread, a unit of theirs is likelier on the unit worth more to it: five times the points, five times the attention
  assert.ok(spread.m['A:1'].risk > 3 * spread.m['A:2'].risk);
});

test('every model ends its move on the table: a long unit sent round a ruin onto an objective by the edge is set down where all of it fits', () => {
  // (a position from a played-out game: a column of four bikes, an objective on an area of terrain 7" from the table edge,
  // the way to it round the corner of a ruin - the route's end put the last bike 2" over the edge)
  const bike = { shape: 'oval', rx: 1.7716535433070866, ry: 1.0236220472440944 };
  const u = { ...unit('A:1', 30.2, 52.12, 4, { move: 14, oc: 8, keywords: ['MOUNTED'], points: 175, wTot: 17, total: 4, left: 4 }), models: [-6.06, -2.02, 2.02, 6.06].map(dy => ({ dx: 0, dy, fp: bike, oc: 2 })) };
  const obj = { id: 'e', cls: 'exp', side: 'A', label: 'By the edge', x: 18.75, y: 49.5, host: ['area'] };
  const pieces = [
    { id: 'area', cls: 'area', cat: 'dense', parent: null, link: null, h: 5, height: 'tall', traits: ['obscuring', 'difficult_ground'], poly: [[13, 46], [24.5, 46], [24.5, 53], [13, 53]] },
    { id: 'gen', cls: 'feature', cat: 'dense', parent: null, link: null, h: 3, height: 'medium', traits: ['obscuring'], poly: [[27.34, 40.6], [28.72, 43.27], [25.16, 45.1], [23.79, 42.43]] },
    { id: 'ruin', cls: 'feature', cat: 'dense', parent: 'area', link: null, h: 5, height: 'tall', traits: ['obscuring'], poly: [[23.87, 52.43], [18.87, 52.43], [18.87, 51.93], [23.37, 51.93], [23.37, 47.93], [23.87, 47.93]] },
  ];
  const c = ctx([u], [], { objs: [obj], geo: { ...GEO, pieces, objectives: [obj] }, pair: {} });
  const m = C.coachPlan(c).moves[0];
  assert.equal(m.kind, 'take'); assert.equal(m.obj, 'e');
  const edge = Math.max(...u.models.map(q => m.y + q.dy + bike.rx));
  assert.ok(edge <= 60 + 1e-6, `the last bike is on the table (its far edge at ${edge.toFixed(2)}" of 60")`);
  assert.ok(u.models.every(q => m.x + q.dx - bike.rx >= -1e-6 && m.x + q.dx + bike.rx <= 44 + 1e-6 && m.y + q.dy - bike.rx >= -1e-6));
  assert.ok(N.objectiveGap({ ...u, x: m.x, y: m.y }, obj, pieces) <= 1e-6, 'and the unit is in range of the objective there');
  assert.ok(m.dist <= 14 + 1e-6 && Math.hypot(m.x - u.x, m.y - u.y) <= m.dist + 1e-6, `within its move (${m.dist.toFixed(1)}")`);
  assert.deepEqual(m.holds, ['e']);
});

test('units of mine do not end their moves on each other: the later one ends beside the earlier, still on the objective and within its move', () => {
  const one = [OBJS.find(o => o.id === 'c')];
  const A = [unit('A:1', 22, 23.5, 5, { ranges: [], move: 8 }), unit('A:2', 22, 21.6, 5, { ranges: [], move: 8 }), unit('A:3', 22, 10, 5, { ranges: [], move: 6 })];
  const Bs = [unit('B:t', 22, 41, 10, { ranges: [], oc: 20 })];
  const c = { ...ctx(A, Bs, { pair: pairOf(A, Bs, () => [0, 1]) }), objs: one, geo: { ...GEO, objectives: one } };
  const ends = (plan) => plan.moves.map(m => ({ ...A.find(u => u.key === m.unit), x: m.mx ?? m.x, y: m.my ?? m.y }));
  // (bases overlap when two models are nearer than their radii together)
  const overlap = (a, b) => a.models.some(p => b.models.some(q => Math.hypot(a.x + p.dx - b.x - q.dx, a.y + p.dy - b.y - q.dy) < p.fp.r + q.fp.r - 1e-6));
  // (no staging here: the rule under test is where the second unit is set down)
  const was = C.coachPlan(c, { apart: 0, alpha: 0 }), now = C.coachPlan(c, { alpha: 0 });
  assert.deepEqual(was.moves.slice(0, 2).map(m => [m.kind, m.label]), [['take', 'Centre'], ['take', 'Centre']]);
  assert.ok(overlap(ends(was)[0], ends(was)[1]), 'without the rule both are sent to the same place');
  const e = ends(now);
  assert.deepEqual(now.moves.slice(0, 2).map(m => [m.kind, m.label, !!m.apart]), [['take', 'Centre', false], ['take', 'Centre', true]]);
  assert.ok(!overlap(e[0], e[1]) && !overlap(e[0], e[2]) && !overlap(e[1], e[2]));
  assert.ok(N.objectiveGap(e[1], one[0], []) <= 0, 'still in range of the objective');
  assert.ok(now.moves[1].dist <= 8 + 1e-6 && Math.abs(now.moves[1].dist - Math.hypot(e[1].x - 22, e[1].y - 21.6)) < 1e-6, String(now.moves[1].dist));
  assert.ok(Math.hypot(e[1].x - ends(was)[1].x, e[1].y - ends(was)[1].y) <= 4 + 1e-6, 'no more than 4" from where it was sent');
  // a unit that does not move is stood beside too: the first unit already on the place the second is sent to
  const A2 = [unit('A:1', 22, 26.33, 5, { ranges: [], move: 8 }), unit('A:2', 22, 21.6, 5, { ranges: [], move: 8 })];
  const c2 = { ...ctx(A2, Bs, { pair: pairOf(A2, Bs, () => [0, 1]) }), objs: one, geo: { ...GEO, objectives: one } };
  const p2 = C.coachPlan(c2, { alpha: 0 }), e2 = p2.moves.map(m => ({ ...A2.find(u => u.key === m.unit), x: m.mx ?? m.x, y: m.my ?? m.y }));
  assert.equal(p2.moves[0].kind, 'hold'); assert.equal(p2.moves[1].kind, 'take');
  assert.ok(!overlap(e2[0], e2[1]) && N.objectiveGap(e2[1], one[0], []) <= 0 && p2.moves[1].apart === true, JSON.stringify(p2.moves.map(m => [m.kind, m.x, m.y, m.apart])));
});

test('a unit sent through a block of my own units with no room beside them: it stops short on its line when that keeps most of its move, else its row says to fit the models in', () => {
  const far = [{ id: 'c', cls: 'central', side: null, label: 'Centre', x: 22, y: 50, host: [] }];
  // a block of mine that has already moved, 12" deep and wide, across the way to the objective (and not on it)
  const wallAt = (y) => { const w = { ...unit('A:w', 22, y, 1, { ranges: [], move: 6 }), models: [] }; for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) w.models.push({ dx: i * 1.5, dy: j * 1.5, fp: INF, oc: 2 }); return w; };
  const Bs = [unit('B:t', 22, 58, 10, { ranges: [], oc: 0 })];
  const overlap = (a, b) => a.models.some(p => b.models.some(q => Math.hypot(a.x + p.dx - b.x - q.dx, a.y + p.dy - b.y - q.dy) < p.fp.r + q.fp.r - 1e-6));
  const table = (A) => ({ ...ctx(A, Bs, { pair: pairOf(A, Bs, () => [0, 0]), done: { moved: { 'A:w': 6 } } }), objs: far, geo: { ...GEO, objectives: far } });
  // a fast unit: its move of 16" ends deep in the block; 8 1/2" of it are free - 53% of the move
  {
    const wall = wallAt(24), A = [unit('A:1', 22, 8, 5, { ranges: [], move: 16 }), wall], c = table(A), at = (m) => ({ ...A[0], x: m.x, y: m.y });
    const was = of(C.coachPlan(c, { apart: 0 }))['A:1'];
    assert.ok(!was.adv && Math.abs(was.dist - 16) < 1e-6 && overlap(at(was), wall), 'without the rule: a move into the block ' + JSON.stringify([was.kind, was.adv, was.dist, was.x, was.y]));
    // (stopping short counts from half the move here)
    const now = of(C.coachPlan(c, { shortMin: 0.5 }))['A:1'];
    assert.ok(now.apart && now.short && !now.crowd && !overlap(at(now), wall), JSON.stringify([now.kind, now.x, now.y, now.dist, now.apart, now.short, now.crowd]));
    assert.ok(Math.abs(now.dist - 8.5) < 1e-6 && Math.abs(now.x - 22) < 1e-6 && Math.abs(now.y - 16.5) < 1e-6, 'on its own line, the last half inch step that stands clear ' + JSON.stringify([now.dist, now.x, now.y]));
    assert.equal(now.note, 'stops short: your other units are in the way further on');
    assert.ok(now.why.includes(now.note));
    // as shipped (most of the move, 60%): 53% is not enough - the move stays, and the row says to fit the models in
    const kept = of(C.coachPlan(c))['A:1'];
    assert.ok(kept.crowd && !kept.short && !kept.apart && kept.x === was.x && kept.y === was.y && Math.abs(kept.dist - was.dist) < 1e-9, JSON.stringify([kept.x, kept.y, kept.dist, kept.crowd, kept.short]));
  }
  // a slow unit right behind the block: stopping short would leave it where it is, so it keeps its move and says so
  {
    const wall = wallAt(34), A = [unit('A:1', 22, 26, 5, { ranges: [], move: 6 }), wall], c = table(A), at = (m) => ({ ...A[0], x: m.x, y: m.y });
    const was = of(C.coachPlan(c, { apart: 0 }))['A:1'], now = of(C.coachPlan(c))['A:1'];
    assert.ok(was.adv && was.dist > 9 && overlap(at(was), wall), JSON.stringify([was.kind, was.adv, was.dist, was.x, was.y]));
    assert.ok(now.crowd && !now.apart && !now.short && now.adv && Math.abs(now.dist - was.dist) < 1e-9 && now.x === was.x && now.y === was.y, JSON.stringify([now.kind, now.x, now.y, now.dist, now.crowd]));
    assert.equal(now.note, 'tight there: fit its models in around your others');
    // (with no least share of the move, it stops short there too: half an inch, a normal move)
    const cut = of(C.coachPlan(c, { shortMin: 0 }))['A:1'];
    assert.ok(cut.short && !cut.crowd && !cut.adv && cut.dist > 0.05 && cut.dist <= 6 + 1e-6 && !overlap(at(cut), wall), JSON.stringify([cut.dist, cut.adv, cut.short]));
  }
});

test('a charge that kills nothing is made for what it stops: their shooters in combat do not shoot my other unit, and the row says so first', () => {
  // theirs shoots A:2 off the table (5 of its 5 wounds) and does little to A:1; A:1 removes 1 of their 10 wounds in a fight
  const T = unit('B:t', 22, 26, 10, { points: 150, ranges: [24] });
  const A = [unit('A:1', 22, 16, 10, { ranges: [], points: 100, oc: 0 }), unit('A:2', 30, 12, 5, { ranges: [], points: 200, oc: 0, melee: false })];
  const odds = (a, d) => (a.key === 'A:1' ? [0, 1] : a.key === 'A:2' ? [0, 0] : d.key === 'A:2' ? [5, 0] : [0.5, 0.3]);
  const c = ctx(A, [T], { pair: pairOf(A, [T], odds) });
  const m = of(C.coachPlan(c));
  assert.equal(m['A:1'].kind, 'charge', JSON.stringify([m['A:1'].kind, m['A:1'].label, m['A:1'].why]));
  assert.ok(m['A:1'].fight.kill < 0.05, 'the charge itself destroys nothing');
  const t = m['A:1'].tie;
  assert.ok(Array.isArray(t) && t.length === 1 && t[0].unit === 'A:2' && t[0].was - t[0].now >= 0.08, JSON.stringify(t));
  assert.match(m['A:1'].why[0], /^it ties B:t up \(in combat it does not shoot or charge your others, 09\.07\): about \d+% of A:2 lost in their turn, not \d+%( \(the charge roll counted\))?$/);
  // the roll that fails ties nothing up: that share of the risk stays
  const pc = m['A:1'].chargeP;
  assert.ok(pc > 0.3 && pc <= 1 && t[0].now >= (1 - pc) * t[0].was - 1e-9 && t[0].now < t[0].was, JSON.stringify([pc, t[0]]));
  assert.ok(Math.abs(t[0].now - Math.max(m['A:2'].risk, (1 - pc) * t[0].was)) < 1e-9, 'the plan\'s own figure for that unit, never under the share the failed roll leaves');
  assert.equal(/the charge roll counted/.test(m['A:1'].why[0]), pc < 0.995);
  // the same table with units in combat counted as free to shoot: nothing is tied up, and the charge is worth next to nothing
  const m0 = of(C.coachPlan(c, { lock: 0 }));
  assert.ok(m0['A:1'].tie == null, JSON.stringify([m0['A:1'].kind, m0['A:1'].tie]));
  const gain = (prm) => { const tr = C.coachPlan(c, { ...prm, trace: 'A:1' }).trace, tot = (id) => tr.find(x => x.id === id).total; return tot('chg:B:t') - tot('stay'); };
  assert.ok(gain({}) > 3 && gain({ lock: 0 }) < 0.5, `the charge is made for the tie: worth ${gain({}).toFixed(2)} VP with it, ${gain({ lock: 0 }).toFixed(2)} without`);
  assert.ok(of(C.coachPlan(c, { lock: 0, hedge: 0 }))['A:1'].kind !== 'charge', 'and by their best reply alone it is not made at all');
});

test('a charge that ties up a MONSTER / VEHICLE takes its charge away, not its guns: engaged, it still shoots my others at -1 to hit (10.06)', () => {
  // their unit shoots A:2 from 48" (4 of its 5 wounds); A:1 can charge it and does next to nothing in the fight
  const run = (kw) => {
    const a1 = unit('A:1', 22, 20, 5, { ranges: [], points: 100 }), a2 = unit('A:2', 10, 12, 5, { ranges: [], melee: false, points: 300 });
    const big = unit('B:big', 22, 27, 1, { ranges: [48], keywords: kw, points: 200, wTot: 12 });
    const pr = pairOf([a1, a2], [big], (x, y) => (x.key === 'B:big' && y.key === 'A:2' ? [4, 0] : x.key === 'A:1' ? [0, 2] : [0, 0.5]));
    pr['B:big']['A:2'].shoot = 0.35;
    const plan = C.coachPlan({ ...ctx([a1, a2], [big], { pair: pr }), objs: [], geo: { ...GEO, objectives: [] } });
    return { m: of(plan)['A:1'], loss: plan.threats.find(t => t.unit === 'A:2')?.loss ?? 0 };
  };
  const inf = run(['INFANTRY']), veh = run(['VEHICLE']), mon = run(['Monster']);
  assert.equal(inf.m.kind, 'charge'); assert.equal(veh.m.kind, 'charge');
  // INFANTRY in combat does not shoot my other unit (10.06: only [CLOSE-QUARTERS] weapons, at what it is engaged with)
  assert.ok(inf.m.tie?.[0]?.unit === 'A:2' && inf.m.tie[0].now < 0.15 && inf.m.tie[0].was > 0.4, JSON.stringify(inf.m.tie));
  assert.match(inf.m.why[0], /^it ties B:big up \(in combat it does not shoot or charge your others, 09\.07\)/);
  // a VEHICLE or a MONSTER keeps shooting it: most of the loss stays (the charge roll, and -1 to hit: N.CLOSE_QUARTERS_SHARE)
  for (const r of [veh, mon]) {
    assert.ok(r.loss > 3 * inf.loss && r.loss > 0.3, `A:2 loses ${r.loss.toFixed(3)} to an engaged MONSTER / VEHICLE, ${inf.loss.toFixed(3)} to engaged INFANTRY`);
    const was = r.m.tie?.[0]?.was ?? 0.5;
    assert.ok(r.loss < was && r.loss > 0.7 * was, 'a little less than untied: -1 to hit');
    assert.ok(!r.m.why.some(w => /does not shoot/.test(w)), JSON.stringify(r.m.why));
    if (r.m.tie) assert.match(r.m.why.find(w => /^it ties/.test(w)), /^it ties B:big up \(in combat it does not charge your others, 11\.02; a MONSTER \/ VEHICLE still shoots them, at -1 to hit: 10\.06\): about \d+% of A:2 lost in their turn, not \d+%/);
  }
  assert.ok(veh.m.tie, 'the tie is still said: the -1 to hit saves a little');
});

test('a unit that Fell Back this turn neither shoots nor charges when the turn is planned again (09.07)', () => {
  // A:1 begins the turn engaged with B:2 and Falls Back onto the Centre objective; planned again from there
  const O1 = [{ id: 'c', cls: 'central', side: null, label: 'Centre', x: 22, y: 30, host: [] }];
  const a = unit('A:1', 22, 22, 5, { ranges: [24] });
  const b2 = unit('B:2', 22 - 4.5, 22 - 2.5, 1, { ranges: [], oc: 0, wTot: 1 }), b1 = unit('B:1', 22, 40, 5, { ranges: [], oc: 0 });
  const pr = pairOf([a], [b1, b2], (x, y) => (x.key === 'A:1' ? (y.key === 'B:1' ? [3, 3] : [0, 0.2]) : [0, 0.2]));
  const base = { ...ctx([a], [b1, b2], { pair: pr }), objs: O1, geo: { ...GEO, objectives: O1 } };
  assert.deepEqual(N.engagedWith(a, [b1, b2]).map(u => u.key), ['B:2']);
  const m0 = of(C.coachPlan(base))['A:1'];
  assert.ok(m0.fallback && m0.shoot == null, JSON.stringify([m0.kind, m0.fallback, m0.shoot]));
  const moved = { ...a, x: m0.x, y: m0.y };
  assert.deepEqual(N.engagedWith(moved, [b1, b2]), []);
  const again = (phase, fellBack) => of(C.coachPlan({ ...base, mine: [moved], phase, done: { moved: { 'A:1': m0.dist }, shot: {}, charged: {}, fought: {}, ...(fellBack ? { fellBack: { 'A:1': true } } : {}) } }))['A:1'];
  // (told only that it moved, the coach takes it for a normal move: this is what done.fellBack is for)
  assert.ok(again('shooting', false).shoot === 'B:1' || again('shooting', false).kind === 'charge');
  for (const phase of ['movement', 'shooting', 'charge']) {
    const m = again(phase, true);
    assert.notEqual(m.kind, 'charge', `${phase}: no charge after a Fall Back`);
    assert.equal(m.shoot, null, `${phase}: no shooting after a Fall Back`);
    assert.equal(m.chargeP, undefined);
    assert.ok(m.why.includes('Fell Back this turn: no shooting or charge (09.07)'), JSON.stringify(m.why));
  }
  // nor Explosives (15.05: "eligible to shoot")
  const g = unit('A:g', 22, 21, 5, { keywords: ['Infantry', 'Grenades'] }), t = unit('B:t', 22, 30, 2, { ranges: [], points: 120 });
  const pg = pairOf([g], [t], (x) => (x.key[0] === 'A' ? [1, 1] : [0, 1]));
  assert.deepEqual(C.coachPlan(ctx([g], [t], { pair: pg, phase: 'shooting', done: { moved: { 'A:g': 3 } } })).tricks.map(x => x.kind), ['explosives']);
  assert.deepEqual(C.coachPlan(ctx([g], [t], { pair: pg, phase: 'shooting', done: { moved: { 'A:g': 3 }, fellBack: { 'A:g': true } } })).tricks, []);
});

test('their stratagems are only named for units that can be their target: not battle-shocked (01.07), not TITANIC for Overwatch (15.08), not AIRCRAFT for Rapid Ingress (15.07)', () => {
  const A = [unit('A:1', 12, 16, 5, { ranges: [], points: 150 }), unit('A:2', 32, 16, 5, { ranges: [], points: 150 })];
  const Bs = [unit('B:t1', 12, 26, 5, { ranges: [], points: 150 }), unit('B:t2', 32, 26, 5, { ranges: [], points: 150 }), unit('B:gun', 22, 40, 5, { melee: false }), unit('B:hi', 12, 35, 5, { ranges: [] })];
  const pair = pairOf(A, Bs, (a) => (a.key[0] === 'A' ? [0, 6] : a.key === 'B:gun' ? [4, 0] : [0, 1]));
  const mod = (key, o) => Bs.map(b => (b.key === key ? { ...b, ...o } : b));
  const kinds = (theirs, o = {}) => C.coachPlan(ctx(A, theirs, { pair, ...o })).answers.map(a => a.kind);
  assert.deepEqual(kinds(Bs), ['overwatch', 'heroic', 'counteroffensive']);
  // 15.08 "TARGET: One friendly unengaged unit (excluding TITANIC units)"
  assert.deepEqual(kinds(mod('B:gun', { keywords: ['Vehicle', 'Titanic'] })), ['heroic', 'counteroffensive']);
  // 01.07 "Its controlling player cannot target that unit with stratagems"
  assert.deepEqual(kinds(mod('B:gun', { shocked: true })), ['heroic', 'counteroffensive']);
  assert.deepEqual(kinds(mod('B:hi', { shocked: true })), ['overwatch', 'counteroffensive']);
  // Counteroffensive (15.12) needs a unit of theirs in those fights that is not battle-shocked
  assert.deepEqual(kinds(Bs.map(b => (/^B:t/.test(b.key) ? { ...b, shocked: true } : b))), ['overwatch', 'heroic']);
  assert.ok(kinds(mod('B:t1', { shocked: true })).includes('counteroffensive'), 'the other one can still be picked');
  // 15.07 "TARGET: One friendly unit that is in strategic reserves (excluding AIRCRAFT)"
  const res = { key: 'B:r', name: 'B:res', oc: 2, ranges: [24], melee: true }, flyer = { key: 'B:f', name: 'B:flyer', oc: 0, ranges: [24], melee: false, keywords: ['Aircraft'] };
  assert.ok(kinds(Bs, { reserves: { theirs: [res] } }).includes('rapid-ingress'));
  assert.ok(!kinds(Bs, { reserves: { theirs: [flyer] } }).includes('rapid-ingress'), 'only an AIRCRAFT in reserves: no line');
  const ri = C.coachPlan(ctx(A, Bs, { pair, reserves: { theirs: [flyer, res] } })).answers.find(a => a.kind === 'rapid-ingress');
  assert.equal(ri.text, 'Rapid Ingress (1 CP): B:res can arrive from reserves, more than 8" from your units');
  // Smokescreen (15.10) for a battle-shocked SMOKE unit, Explosives (15.05) by a battle-shocked unit of mine: not named
  const G = [unit('A:gun', 22, 14, 5, { melee: false, moveLeft: 0 })], tank = unit('B:tank', 22, 30, 1, { ranges: [], keywords: ['Vehicle', 'Smoke'], points: 150 });
  const ps = pairOf(G, [tank], (a) => (a.key[0] === 'A' ? [1, 0] : [0, 1]));
  const smoke = (t) => C.coachPlan(ctx(G, [t], { pair: ps, phase: 'shooting', done: { moved: { 'A:gun': 0 } } })).answers.some(a => a.kind === 'smokescreen');
  assert.equal(smoke(tank), true); assert.equal(smoke({ ...tank, shocked: true }), false);
  const g = unit('A:g', 22, 21, 5, { keywords: ['Infantry', 'Grenades'] }), t = unit('B:t', 22, 30, 2, { ranges: [], points: 120 });
  const pg = pairOf([g], [t], (a) => (a.key[0] === 'A' ? [1, 1] : [0, 1]));
  assert.deepEqual(C.coachPlan(ctx([g], [t], { pair: pg })).tricks.map(x => x.kind), ['explosives']);
  assert.deepEqual(C.coachPlan(ctx([{ ...g, shocked: true }], [t], { pair: pg })).tricks, []);
});

test('Fire Overwatch is counted by the pair table\'s snap-shooting run where it has one (15.09), else as a quarter of the unit\'s shooting', () => {
  const A = [unit('A:1', 12, 16, 5, { ranges: [], points: 150 }), unit('A:2', 32, 16, 5, { ranges: [], points: 150 })];
  const Bs = [unit('B:t1', 12, 26, 5, { ranges: [], points: 150 }), unit('B:t2', 32, 26, 5, { ranges: [], points: 150 }), unit('B:gun', 22, 40, 5, { melee: false }), unit('B:hi', 12, 35, 5, { ranges: [] })];
  const ow = (sMuO) => {
    const pair = pairOf(A, Bs, (a) => (a.key[0] === 'A' ? [0, 6] : a.key === 'B:gun' ? [4, 0] : [0, 1]));
    if (sMuO != null) for (const k of ['A:1', 'A:2']) pair['B:gun'][k].sMuO = sMuO;
    return C.coachPlan(ctx(A, Bs, { pair })).answers.find(a => a.kind === 'overwatch');
  };
  assert.ok(Math.abs(ow(null).mu - 4 * N.SNAP_SHARE) < 1e-9);
  // [TORRENT] hits automatically in Overwatch too (24.37): all 4 wounds; a BS 5+ unit keeps half of its hits
  assert.ok(Math.abs(ow(4).mu - 4) < 1e-9); assert.match(ow(4).text, /\(hits on 6s only: about 4\.0 of its 5 wounds\)$/);
  assert.ok(Math.abs(ow(2).mu - 2) < 1e-9); assert.match(ow(2).text, /about 2\.0 of its 5 wounds/);
  assert.equal(ow(0.2), undefined, 'a crit-reliant unit that does next to nothing on 6s: no line');
});
