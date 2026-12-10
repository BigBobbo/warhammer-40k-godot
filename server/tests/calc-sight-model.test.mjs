// Combat Calc 1.200.0 — 👁 Sight from one model (sight.modelSees), checked against unitSight.
// Run: node --test server/tests/calc-sight-model.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const S = await import(new URL('../public/calc/sight.mjs', import.meta.url).href);
const B = await import(new URL('../public/calc/board.mjs', import.meta.url).href);

const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const INF32 = B.footprint({ shape: 'round', diameter: 32 });
const unit = (x, y, n = 1) => ({ x, y, keywords: ['INFANTRY'], models: B.formation([{ count: n, fp: INF32 }], { perRow: 5 }) });

test('open ground: one model sees every model of the other unit, all of each', () => {
  const r = S.modelSees(unit(5, 5, 5), 2, [unit(35, 5, 5)], []);
  assert.equal(r.length, 1);
  assert.equal(r[0].length, 5);
  assert.ok(r[0].every(x => x.any && x.full));
});

test('a solid dense wall between them: nothing seen', () => {
  const wall = [{ id: 'w', cls: 'feature', cat: 'dense', poly: rect(19, 0, 21, 20) }];
  const r = S.modelSees(unit(5, 5, 1), 0, [unit(35, 5, 3)], wall);
  assert.ok(r[0].every(x => !x.any));
});

test('on every layout: the models seen by ANY model of a unit are the ones unitSight counts as seen', () => {
  let pairs = 0, seenPairs = 0;
  for (const l of B.LAYOUTS) {
    const groups = S.areaGroups(l.pieces);
    // a grid of spots across the table, each unit tested against the next ones
    const spots = [];
    for (let x = 6; x <= 38; x += 8) for (let y = 6; y <= 54; y += 12) spots.push(unit(x, y, 3));
    for (let a = 0; a < spots.length; a += 3) for (let b = a + 1; b < spots.length; b += 4) {
      const att = spots[a], tgt = spots[b];
      const u = S.unitSight(att, tgt, l.pieces, { groups });
      const per = att.models.map((_, i) => S.modelSees(att, i, [tgt], l.pieces, groups)[0]);
      const seen = tgt.models.filter((_, j) => per.some(r => r[j].any)).length;
      assert.equal(seen, u.targetSeen, `${l.id}: (${att.x},${att.y}) -> (${tgt.x},${tgt.y})`);
      pairs++; if (seen) seenPairs++;
    }
  }
  assert.ok(pairs > 1000 && seenPairs > 100, `${pairs} pairs, ${seenPairs} with something seen`);
});
