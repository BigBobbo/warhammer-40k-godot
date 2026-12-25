// Board parity #11 (row 51): the Infiltrators exclusion line (infiltrator-line.ts, Godot InfiltratorExclusionVisual).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { infiltratorExclusion, infiltratorLineSvg, infiltratorsDistanceInches, offsetPolygonSquare } from '../src/infiltrator-line.ts';

const r = (p: { x: number; y: number }[]) => p.map((q) => [Math.round(q.x * 100) / 100, Math.round(q.y * 100) / 100]);

test('offset_polygon JOIN_SQUARE: convex corners squared off at the distance along the bisector', () => {
  const sq = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  const out = offsetPolygonSquare(sq, 10);
  assert.equal(out.length, 8, 'two points per corner');
  // the corner (100, 0): Q = (100 + 7.07, -7.07); the square edge meets the offset edges 4.14 px past the corner
  const t = 10 * Math.tan(Math.PI / 8);
  assert.deepEqual(r(out.slice(2, 4)), r([{ x: 100 + t, y: -10 }, { x: 110, y: -t }]));
  // orientation-independent
  assert.deepEqual(r(offsetPolygonSquare([...sq].reverse(), 10)).sort(), r(out).sort());
});

test('concave corners mitre; the 11e distance is 8" (9" before)', () => {
  const l = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 200 }, { x: 0, y: 200 }];
  const out = offsetPolygonSquare(l, 10);
  assert.ok(out.some((p) => Math.abs(p.x - 110) < 1e-9 && Math.abs(p.y - 110) < 1e-9), 'the inner corner (100,100) -> (110,110)');
  assert.equal(infiltratorsDistanceInches(11), 8);
  assert.equal(infiltratorsDistanceInches(10), 9);
});

test('the enemy zone grown, clipped to the board; table-edge sides not drawn; the 9" label (GODOT DEFECT Z3-5)', () => {
  const state = { board: { deployment_zones: [{ player: 1, poly: [{ x: 0, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 12 }, { x: 0, y: 12 }] }] } };
  const poly = infiltratorExclusion(state, 2, 11);
  assert.deepEqual(r(poly).sort(), [[0, 0], [1760, 0], [1760, 800], [0, 800]].sort(), 'the top zone grown 8" down, the sides and top clipped away');
  const svg = infiltratorLineSvg(poly);
  assert.match(svg, /data-edges="1"/, 'only the side facing the board is drawn');
  assert.match(svg, />9&quot; exclusion</);
  assert.match(svg, /stroke="rgb\(230,51,51\)" stroke-opacity="0.8" stroke-width="2.5" stroke-dasharray="12 8"/);
  assert.deepEqual(infiltratorExclusion({ board: {} }, 2), []);
  assert.equal(infiltratorLineSvg([]), '');
});
