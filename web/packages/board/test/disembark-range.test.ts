// Board parity #11 (row 65): DisembarkController's set-up range outline (disembark-range.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { disembarkRangePoints, disembarkRangeSvg } from '../src/disembark-range.ts';
import { baseView } from '../src/view.ts';

const st = (base: object, rotation = 0) => ({ units: { T: { models: [{ position: { x: 1000, y: 1000 }, rotation, ...base }] }, U: { embarked_in: 'T', models: [{}] } } });
const dists = (p: { x: number; y: number }[]) => p.map((q) => Math.hypot(q.x - 1000, q.y - 1000));

test('round base: a circle of base radius + range (_draw_circular_range_with_radius)', () => {
  const p = disembarkRangePoints(st({ base_type: 'circular', base_mm: 50.8 }), 'U', 3);
  assert.equal(p.length, 65);
  const r = (baseView({ base_type: 'circular', base_mm: 50.8 }) as { r: number }).r; // the engine's makeShape radius
  for (const d of dists(p)) assert.ok(Math.abs(d - (r + 120)) < 1e-6);
});

test('oval: offset along the normals (_draw_oval_offset_range); rectangle: rounded corners (_draw_rounded_rect_range)', () => {
  const o = dists(disembarkRangePoints(st({ base_type: 'oval', base_dimensions: { length: 109, width: 170 } }), 'U', 3));
  assert.ok(Math.abs(Math.min(...o) - (85.83 + 120)) < 0.1 && Math.abs(Math.max(...o) - (133.86 + 120)) < 0.1);
  const r = disembarkRangePoints(st({ base_type: 'rectangular', base_dimensions: { length: 100, width: 50 } }), 'U', 3);
  assert.equal(r.length, 4 * 13 + 1, 'four 12-segment arcs, closed');
  assert.deepEqual(r[0], r[r.length - 1]);
  // the first arc starts straight above the top-right corner, range out
  assert.ok(Math.abs(r[0]!.x - (1000 + (100 * 40) / 25.4 / 2)) < 1e-6 && Math.abs(r[0]!.y - (1000 - (50 * 40) / 25.4 / 2 - 120)) < 1e-6);
});

test('not embarked: nothing; the svg is RANGE_COLOR at 0.3, 2 px', () => {
  assert.deepEqual(disembarkRangePoints({ units: { U: { models: [] } } }, 'U'), []);
  assert.equal(disembarkRangeSvg([]), '');
  assert.match(disembarkRangeSvg(disembarkRangePoints(st({ base_mm: 32 }), 'U'), 'T'), /data-transport="T"[^>]*><polyline points="[^"]+" fill="none" stroke="rgb\(77,153,255\)" stroke-opacity="0.3" stroke-width="2"\/>/);
});
