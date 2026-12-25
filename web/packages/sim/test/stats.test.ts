import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dist, paired, rate, sideView, summarize } from '../src/stats.ts';
import type { PlayoutResult } from '../src/run.ts';

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

function res(index: number, p: Partial<PlayoutResult>): PlayoutResult {
  return { index, seed: 1000 + index, stop: 'game_end', ended: true, winner: 0, vp: [0, 0], kills: [0, 0], losses: [0, 0], modelsLost: [0, 0], pointsLost: [0, 0], destroyed: [], round: 6, phase: 11, actions: 10, rejected: 0, ...p };
}

test('dist: mean, sample sd, quantiles (type 7), CI of the mean', () => {
  const d = dist([1, 2, 3, 4, 10]);
  assert.equal(d.n, 5);
  close(d.mean, 4);
  close(d.sd, Math.sqrt(50 / 4));
  assert.equal(d.min, 1);
  assert.equal(d.max, 10);
  close(d.p50, 3);
  close(d.p10, 1.4);
  close(d.p90, 7.6);
  close(d.ci95[1] - d.mean, (1.959963984540054 * d.sd) / Math.sqrt(5));
  assert.deepEqual(dist([]).n, 0);
  const one = dist([7]);
  assert.deepEqual([one.mean, one.sd, one.p10, one.p90, one.ci95[0], one.ci95[1]], [7, 0, 7, 7, 7, 7]);
});

test('rate: Wilson interval (known values)', () => {
  const r = rate(8, 10);
  close(r.p, 0.8);
  close(r.ci95[0], 0.4901624, 1e-6);
  close(r.ci95[1], 0.9433178, 1e-6);
  assert.deepEqual(rate(0, 0).ci95, [0, 0]);
  assert.equal(rate(0, 20).ci95[0], 0);
  assert.equal(rate(20, 20).ci95[1], 1);
});

test('summarize: outcome stats use valid stops only; errors are counted and ranked', () => {
  const rs = [
    res(0, { winner: 1, vp: [10, 5], kills: [2, 1], losses: [1, 2] }),
    res(1, { winner: 2, vp: [3, 9] }),
    res(2, { stop: 'horizon', ended: false, winner: 0, vp: [4, 4] }),
    res(3, { stop: 'error', error: 'E: x' }),
    res(4, { stop: 'error', error: 'E: x' }),
    res(5, { stop: 'stuck', error: 'S' }),
  ];
  const s = summarize(rs);
  assert.equal(s.n, 6);
  assert.equal(s.valid, 3);
  assert.deepEqual(s.stops, { game_end: 2, horizon: 1, error: 2, stuck: 1 });
  assert.deepEqual(s.errors, [{ message: 'E: x', count: 2 }, { message: 'S', count: 1 }]);
  assert.deepEqual([s.win.p1.k, s.win.p2.k, s.win.draw.k, s.win.p1.n], [1, 1, 1, 3]);
  close(s.vp[0].mean, 17 / 3);
  close(s.vpDiff.mean, (5 - 6 + 0) / 3);
  close(s.kills[0].mean, 2 / 3);
});

test('sideView mirrors the summary for player 2', () => {
  const s = summarize([res(0, { winner: 2, vp: [1, 6], kills: [0, 2], losses: [2, 0] }), res(1, { winner: 1, vp: [5, 4] })]);
  const v1 = sideView(s, 1);
  const v2 = sideView(s, 2);
  assert.equal(v1.win.k, 1);
  assert.equal(v2.win.k, 1);
  close(v1.vpMargin.mean, -v2.vpMargin.mean);
  assert.equal(v2.vpMargin.min, -v1.vpMargin.max);
  close(v2.vpMargin.p10, -v1.vpMargin.p90);
  assert.equal(v2.vpFor, s.vp[1]);
  assert.equal(v2.kills, s.kills[1]);
});

test('paired: per-seed differences, better/worse/same, invalid pairs skipped, mismatched seed sets refused', () => {
  const base = [res(0, { winner: 2, vp: [2, 5], losses: [2, 0] }), res(1, { winner: 1, vp: [6, 2] }), res(2, { stop: 'error' }), res(3, { winner: 0, vp: [3, 3] })];
  const opt = [res(0, { winner: 1, vp: [7, 5], losses: [1, 0] }), res(1, { winner: 1, vp: [6, 2] }), res(2, { winner: 1 }), res(3, { winner: 2, vp: [1, 3], losses: [3, 0] })];
  const sc = paired(base, opt, 1, 'score');
  assert.equal(sc.n, 3);
  close(sc.diff.mean, (1 + 0 - 0.5) / 3);
  close(sc.better, 1 / 3);
  close(sc.worse, 1 / 3);
  close(sc.same, 1 / 3);
  const lo = paired(base, opt, 1, 'losses');
  close(lo.better, 1 / 3, 1e-12); // seed 0: fewer losses is better
  close(lo.worse, 1 / 3, 1e-12);
  const vm2 = paired(base, opt, 2, 'vpMargin');
  close(vm2.diff.mean, (-5 + 0 + 2) / 3);
  assert.throws(() => paired(base, [{ ...opt[0], seed: 1 }], 1, 'score'), /different seeds/);
});

test('summarize: points lost and per-unit destruction rates (valid play-outs only, ids sorted)', () => {
  const s = summarize([
    res(0, { pointsLost: [100, 0], destroyed: ['B', 'A'] }),
    res(1, { pointsLost: [0, 50], destroyed: ['B'] }),
    res(2, { stop: 'error', destroyed: ['C'] }),
    res(3, {}),
  ]);
  assert.deepEqual(s.unitLoss, { A: 1 / 3, B: 2 / 3 });
  assert.deepEqual(Object.keys(s.unitLoss), ['A', 'B']);
  close(s.pointsLost[0].mean, 100 / 3);
  const v2 = sideView(s, 2);
  assert.equal(v2.pointsLostFor, s.pointsLost[1]);
  assert.equal(v2.pointsLostAgainst, s.pointsLost[0]);
  const pm = paired([res(0, {}), res(1, {})], [res(0, { pointsLost: [0, 120] }), res(1, { pointsLost: [30, 0] })], 1, 'pointsMargin');
  close(pm.diff.mean, (120 - 30) / 2);
  const pl = paired([res(0, {}), res(1, {})], [res(0, { pointsLost: [0, 120] }), res(1, { pointsLost: [30, 0] })], 1, 'pointsLost');
  close(pl.diff.mean, 15);
  close(pl.worse, 0.5); // losing 30 more points is worse
  close(pl.same, 0.5);
  close(paired([res(0, {})], [res(0, { pointsLost: [0, 120] })], 1, 'pointsKilled').diff.mean, 120);
});
