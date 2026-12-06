// Combat Calc — the go turn: two units into one target so the second overruns into the unit behind (12.05), and the
// go-turn check (each unit of theirs that can hit back: killed, tied up, spaced out or eaten).
// Run: node --test server/tests/calc-go.test.mjs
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
const cell = (s, f, W) => ({ shoot: 0, fight: f > W ? 0.9 : 0.05, sMu: s, sSd: 0.7, fMu: f, fSd: 0.7, W, sH: hist(s), fH: hist(f) });
const pairOf = (A, Bs, odds) => { const t = {}; for (const a of [...A, ...Bs]) { t[a.key] = {}; for (const d of [...A, ...Bs]) if (a.key[0] !== d.key[0]) { const [s, f] = odds(a, d); t[a.key][d.key] = cell(s, f, d.wTot ?? d.total); } } return t; };
const ctx = (A, Bs, o = {}) => ({ me: 'A', mine: A, theirs: Bs, objs: OBJS, geo: GEO, round: 2, hand: [], theirHand: [], mission: 'Unstoppable Force', theirMission: 'Unstoppable Force', theirTurnsLeft: 4, theirRound: 2, rounds: 5, ...o });
const of = (plan) => Object.fromEntries(plan.moves.map(m => [m.unit, m]));

// A:1 and A:2 each destroy a unit of theirs in one fight. B:1 is in easy reach (a 4" charge after the move); B:2 stands
// 2" behind it (a 7" charge); B:3, far back, shoots.
const A = [unit('A:1', 19, 24), unit('A:2', 25, 24)];
const Bs = [unit('B:1', 22, 34), unit('B:2', 22, 37.5), unit('B:3', 22, 52, 5, { ranges: [24] })];
const c = ctx(A, Bs, { pair: pairOf(A, Bs, (a) => (a.key[0] === 'A' ? [0, 7] : a.key === 'B:3' ? [2, 0] : [0, 1])) });

test('overrun (12.05): counted, two units go into B:1 - the second overruns into B:2 behind it - instead of a long charge into B:2', () => {
  const off = of(C.coachPlan(c, { overrun: 0 }));
  assert.deepEqual([off['A:1'].target, off['A:2'].target].sort(), ['B:1', 'B:2'], 'not counted: one into each');
  const plan = C.coachPlan(c, { overrun: 1 }), on = of(plan);
  assert.deepEqual([on['A:1'].target, on['A:2'].target], ['B:1', 'B:1'], JSON.stringify(plan.moves.map(m => [m.unit, m.kind, m.target])));
  const ov = plan.go.over.find(x => x.target === 'B:1');
  assert.ok(ov && ov.into === 'B:2' && ov.p > 0.6, JSON.stringify(plan.go.over));
});

test('the go-turn check: each unit of theirs that can hit back, and what the plan does about it', () => {
  const plan = C.coachPlan(c, { overrun: 1 }), go = Object.fromEntries(plan.go.rows.map(r => [r.unit, r.answer]));
  assert.equal(plan.go.charges, 2);
  assert.deepEqual(go, { 'B:1': 'kill', 'B:2': 'kill', 'B:3': 'eat' }, JSON.stringify(plan.go.rows));
  assert.equal(plan.go.eat, 1);
  // (the plan as plain data keeps it - the board panel shows it)
  assert.deepEqual(C.plainPlan(plan).go.rows.map(r => r.answer).sort(), ['eat', 'kill', 'kill']);
  // a unit that stays back, out of everything's reach: nothing in reach before or after - no rows
  const far = C.coachPlan(ctx([unit('A:9', 22, 4)], Bs, { pair: pairOf([unit('A:9', 22, 4)], Bs, () => [0, 1]) }));
  assert.ok(far.go.rows.every(r => r.answer === 'eat' || r.answer === 'space'), JSON.stringify(far.go.rows));
});
