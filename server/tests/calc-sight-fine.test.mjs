// Combat Calc 1.204.0 — 👁 Sight, finer: 8 sight points round each base, the clear line found, and the shading
// worked out to 1/8" at its edge (sight.visibleCellsFine). Run: node --test server/tests/calc-sight-fine.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const S = await import(new URL('../public/calc/sight.mjs', import.meta.url).href);
const B = await import(new URL('../public/calc/board.mjs', import.meta.url).href);

const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const INF32 = B.footprint({ shape: 'round', diameter: 32 });
const unit = (x, y, n = 1) => ({ x, y, keywords: ['INFANTRY'], models: B.formation([{ count: n, fp: INF32 }], { perRow: 5 }) });

test('sightPoints: 4 points round the base by default (unchanged), more when asked', () => {
  assert.equal(S.sightPoints(10, 10, INF32).length, 5);
  assert.deepEqual(S.sightPoints(10, 10, INF32, 0, 4), S.sightPoints(10, 10, INF32));
  const p8 = S.sightPoints(10, 10, INF32, 0, 8);
  assert.equal(p8.length, 9);
  const r = Math.hypot(p8[1][0] - 10, p8[1][1] - 10);
  assert.ok(r > INF32.r * 0.9 && r < INF32.r, `rim point at ${r}`);
});

test('the fine shading is the same as working out every 1/8" square, at a fraction of the work', () => {
  const l = B.LAYOUTS[3], groups = S.areaGroups(l.pieces), u = unit(22, 30);
  const fine = S.visibleCellsFine(u, l.pieces, { groups });
  const all = S.visibleCells(u, l.pieces, { step: 0.125, groups, rim: 8 });
  assert.equal(fine.step, 0.125);
  assert.equal(fine.cols, all.cols); assert.equal(fine.rows, all.rows);
  let diff = 0;
  for (let k = 0; k < all.cells.length; k++) if (all.cells[k] !== fine.cells[k]) diff++;
  assert.ok(diff / all.cells.length < 0.001, `${diff} of ${all.cells.length} squares differ`);
  assert.ok(fine.evals < all.cells.length / 5, `${fine.evals} worked out`);
});

test('a wall: the edge of its shadow is drawn to 1/8", not to the inch', () => {
  // a model at (10.3, 31.7) behind a dense wall from y 20 to 40 at x 20..21: the shadow edge runs at an angle
  const wall = [{ id: 'w', cls: 'feature', cat: 'dense', poly: rect(20, 20, 21, 40) }];
  const f = S.visibleCellsFine(unit(10.3, 31.7), wall, { levels: 3 });
  // down the column at x = 34.6: seen, hidden, seen - and the hidden run starts and ends at 1/8" steps, not whole inches
  const col = Math.floor(34.6 / f.step), run = [];
  for (let j = 1; j < f.rows; j++) if (f.cells[col * f.rows + j] !== f.cells[col * f.rows + j - 1]) run.push(j * f.step);
  assert.equal(run.length, 2, JSON.stringify(run));
  assert.ok(run.every(y => y % 1 !== 0), `edges at ${run}`);
  assert.ok(run[1] - run[0] > 20, `edges at ${run}`);
});

test('modelSees gives the clear line it found: from the viewer base to the target base, past a corner', () => {
  // the middle of the target is behind the wall's end; its rim is not
  const wall = [{ id: 'w', cls: 'feature', cat: 'dense', poly: rect(19, 0, 21, 30) }];
  const a = unit(10, 29.5), t = unit(30, 29.5);
  const [[s]] = S.modelSees(a, 0, [t], wall, undefined, { rim: 8 });
  assert.ok(s.any, 'some of it is seen past the corner');
  assert.ok(Array.isArray(s.line));
  const [p, q] = s.line;
  assert.ok(Math.hypot(p[0] - 10, p[1] - 29.5) <= INF32.r + 1e-9 && Math.hypot(q[0] - 30, q[1] - 29.5) <= INF32.r + 1e-9);
  assert.ok(!S.segHitsPoly(p, q, wall[0].poly), 'the line given is clear of the wall');
  // in the open, the line is middle to middle
  const [[o]] = S.modelSees(a, 0, [t], [], undefined, { rim: 8 });
  assert.deepEqual(o.line, [[10, 29.5], [30, 29.5]]);
});
