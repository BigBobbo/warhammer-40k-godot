// Combat Calc — staging points: units that wait this turn where they charge next turn, out of reach of the enemy's
// own charges, so that several charge the same target together (the coach's "next turn" term, nextturn.stageSpots).
// Run: node --test server/tests/calc-stage.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const C = await import(new URL('../public/calc/coach.mjs', import.meta.url).href);
const N = await import(new URL('../public/calc/nextturn.mjs', import.meta.url).href);
const B = await import(new URL('../public/calc/board.mjs', import.meta.url).href);

const dep = B.DEPLOYMENTS.hammer_anvil;
const OBJS = [{ id: 'hA', cls: 'home', side: 'A', label: 'A home', x: 22, y: 6, host: [] }, { id: 'hB', cls: 'home', side: 'B', label: 'B home', x: 22, y: 54, host: [] }];
const GEO = { zones: { A: dep.zones.find(z => z.player === 1).poly, B: dep.zones.find(z => z.player === 2).poly }, territories: { A: dep.territories.find(t => t.player === 1).poly, B: dep.territories.find(t => t.player === 2).poly }, pieces: [], objectives: OBJS };
const INF = B.footprint({ shape: 'round', diameter: 32 });
const unit = (key, x, y, n = 5, o = {}) => ({ key, name: key, x, y, models: B.formation([{ count: n, fp: INF, oc: 2 }]).map(m => ({ ...m, oc: 2 })), move: 6, ranges: [], assaultRanges: [], melee: true, oc: 2 * n, points: 100,
  left: n, total: n, wTot: n, ld: 6, keywords: [], ...o });
const hist = (mu) => { const h = Array(Math.round(mu) + 2).fill(0); h[Math.max(0, Math.round(mu) - 1)] += 0.25; h[Math.round(mu)] += 0.5; h[Math.round(mu) + 1] += 0.25; return h; };
const cell = (s, f, W) => ({ shoot: 0, fight: 0, sMu: s, sSd: 0.7, fMu: f, fSd: 0.7, W, sH: hist(s), fH: hist(f) });
const pairOf = (A, Bs, odds) => { const t = {}; for (const a of [...A, ...Bs]) { t[a.key] = {}; for (const d of [...A, ...Bs]) if (a.key[0] !== d.key[0]) { const [s, f] = odds(a, d); t[a.key][d.key] = cell(s, f, d.wTot ?? d.total); } } return t; };
const ctx = (A, Bs, o = {}) => ({ me: 'A', mine: A, theirs: Bs, objs: OBJS, geo: GEO, round: 2, hand: [], theirHand: [], mission: 'Unstoppable Force', theirMission: 'Unstoppable Force', theirTurnsLeft: 4, theirRound: 2, rounds: 5, ...o });
const of = (plan) => Object.fromEntries(plan.moves.map(m => [m.unit, m]));
const odds = (a) => (a.key[0] === 'A' ? [0, 6] : [0, 3]);
// (staging is off by default - COACH.alpha 0 - until the arena shows it wins: switched on here)
const ON = { alpha: 0.6, groupStart: 1 };

test('stageSpots: a fast unit against a slow one waits in its own charge reach for next turn, and finds a place just out of theirs', () => {
  const me = unit('A:fast', 22, 18, 5, { move: 10 }), foe = unit('B:slow', 22, 44, 5, { move: 5 });
  const pair = pairOf([me], [foe], () => [0, 2]);
  assert.ok(N.unitGap(me, foe) > 10 + 12, 'no charge this turn');
  const spots = N.stageSpots(me, [foe], pair, []);
  assert.ok(spots.length >= 1 && spots.every(s => s.t === 'B:slow'));
  for (const s of spots) {
    const at = { ...me, x: s.x, y: s.y }, gap = N.unitGap(at, foe);
    assert.ok(s.dist <= 10 + 1e-9, 'within its Move');
    assert.ok(gap > 2, 'not within engagement range');
    // next turn: its Move, then 2D6 for what is left (11.04)
    const need = Math.max(3, Math.ceil(gap - 10 - 1e-9)), p2 = [0, 0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1].slice(need).reduce((a, b) => a + b, 0) / 36;
    assert.ok(Math.abs(s.p - p2) < 1e-9 && s.p >= 0.3, `${s.p} vs ${p2}`);
  }
  const best = spots[0], safe = spots.find(s => s.safe);
  assert.ok(best.p >= 0.8, `best place: the charge next turn is likely (${best.p})`);
  assert.ok(safe, 'a place out of their reach is offered too');
  assert.ok(safe.tied <= 0.1 && safe.p >= 0.5, `out of their reach (${safe.tied}) and still in its own (${safe.p})`);
  assert.ok(safe.dist < 10 - 0.5, `short of a full move (${safe.dist})`);
  // a unit with no melee, or no one in reach, has no staging point
  assert.deepEqual(N.stageSpots({ ...me, melee: false }, [foe], pair, []), []);
  assert.deepEqual(N.stageSpots({ ...me, y: 2 }, [foe], pair, [], { move: 0 }), []);
});

test('the coach: two units that only together hurt a target badly both wait in reach of it - out of its charge - and charge it next turn', () => {
  const T = unit('B:t', 22, 44, 10, { points: 400, move: 4 });
  const A = [unit('A:1', 16, 22, 5, { oc: 0, move: 8 }), unit('A:2', 28, 22, 5, { oc: 0, move: 8 })];
  const c = ctx(A, [T], { pair: pairOf(A, [T], odds) });
  // without the next turn counted, waiting is worth nothing: they stay
  const off = C.coachPlan(c, { alpha: 0 });
  assert.ok(off.moves.every(m => m.kind === 'stay' && !m.wait && !m.ready), JSON.stringify(off.moves.map(m => [m.kind, m.label])));
  assert.deepEqual(off.next, []);
  const on = C.coachPlan(c, ON), m = of(on);
  for (const k of ['A:1', 'A:2']) {
    assert.equal(m[k].wait, 'B:t', `${k} waits for the target`);
    assert.equal(m[k].ready?.target, 'B:t');
    assert.ok(m[k].ready.with.length === 1, 'with the other unit');
    assert.ok(m[k].dist <= 8 + 1e-6 && m[k].dist > 0.5);
    const gap = N.unitGap({ ...A.find(u => u.key === k), x: m[k].x, y: m[k].y }, T);
    assert.ok(gap > 4 + 9, `out of its likely charge (move 4 + a 9: ${gap})`);
    assert.ok(gap <= 8 + 7, `in its own charge next turn (move 8 + a 7: ${gap})`);
    assert.match(m[k].why[0], /waits here to charge B:t next turn: \d+% it gets in/);
  }
  assert.equal(on.next.length, 1);
  assert.deepEqual(on.next[0].by.sort(), ['A:1', 'A:2']);
  assert.ok(on.value > off.value);
  // next turn, from where they wait: both charge it
  const there = A.map(u => ({ ...u, x: m[u.key].x, y: m[u.key].y }));
  const go = of(C.coachPlan(ctx(there, [T], { pair: pairOf(there, [T], odds), round: 3, theirRound: 3, theirTurnsLeft: 3 }), ON));
  assert.equal(go['A:1'].kind, 'charge'); assert.equal(go['A:2'].kind, 'charge');
  assert.equal(go['A:1'].target, 'B:t'); assert.equal(go['A:2'].target, 'B:t');
});

test('the coach: a unit of theirs my plan charges this turn does not count as charging my waiting unit first (11.02)', () => {
  const T = unit('B:t', 22, 40, 10, { points: 400, move: 6 });
  const A = [unit('A:near', 22, 29, 5, { oc: 0 }), unit('A:far', 10, 18, 5, { oc: 0, move: 8 })];
  const m = of(C.coachPlan(ctx(A, [T], { pair: pairOf(A, [T], odds) }), ON));
  assert.equal(m['A:near'].kind, 'charge');
  assert.equal(m['A:far'].ready?.target, 'B:t');
  assert.match(m['A:far'].why.join(' '), /out of reach of their charges/);
});

test('the coach: no staging in the last battle round (there is no next turn of mine)', () => {
  const T = unit('B:t', 22, 44, 10, { points: 400, move: 4 });
  const A = [unit('A:1', 16, 22, 5, { oc: 0, move: 8 }), unit('A:2', 28, 22, 5, { oc: 0, move: 8 })];
  const plan = C.coachPlan(ctx(A, [T], { pair: pairOf(A, [T], odds), round: 5, theirRound: 5, theirTurnsLeft: 0 }), ON);
  assert.ok(plan.moves.every(m => !m.wait && !m.ready));
  assert.deepEqual(plan.next, []);
});

test('staging is off by default: the coach plans as before (no waiting, no next-turn charges)', () => {
  const T = unit('B:t', 22, 44, 10, { points: 400, move: 4 });
  const A = [unit('A:1', 16, 22, 5, { oc: 0, move: 8 }), unit('A:2', 28, 22, 5, { oc: 0, move: 8 })];
  const plan = C.coachPlan(ctx(A, [T], { pair: pairOf(A, [T], odds) }));
  assert.equal(C.COACH.alpha, 0);
  assert.ok(plan.moves.every(m => !m.wait && !m.ready));
  assert.deepEqual(plan.next, []);
});

test('the coach (nextCost): waiting for a target counts what it strikes back - a target that would wipe the chargers is not waited for', () => {
  const T = unit('B:t', 22, 44, 10, { points: 400, move: 4 });
  const A = [unit('A:1', 16, 22, 5, { oc: 0, move: 8 }), unit('A:2', 28, 22, 5, { oc: 0, move: 8 })];
  // mine: 3 wounds each in a fight (no kill together); theirs: 5 back - a whole unit of mine
  const brutal = (a) => (a.key[0] === 'A' ? [0, 3] : [0, 5]);
  const c = ctx(A, [T], { pair: pairOf(A, [T], brutal) });
  const naive = C.coachPlan(c, ON), honest = C.coachPlan(c, { ...ON, nextCost: 1 });
  assert.ok(naive.moves.some(m => m.ready), 'counted by the wounds alone, it is worth waiting for');
  assert.ok(honest.moves.every(m => !m.ready), JSON.stringify(honest.moves.map(m => [m.kind, m.label])));
  // a target that does not strike back is still waited for
  const meek = (a) => (a.key[0] === 'A' ? [0, 6] : [0, 0.2]);
  const p = C.coachPlan(ctx(A, [T], { pair: pairOf(A, [T], meek) }), { ...ON, nextCost: 1 });
  assert.equal(p.next[0]?.by.length, 2);
});
