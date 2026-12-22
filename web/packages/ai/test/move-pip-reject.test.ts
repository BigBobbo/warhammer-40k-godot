// move/compute.ts pipMayHit: the speed-only reject in front of Geometry2D.is_point_in_polygon
// (engine geometry/godot2d.ts isPointInPolygonPx) in pathBlockedByTerrain. It may only answer
// "cannot hit" where Godot's test is false. Fuzzed here over random convex / concave / thin /
// rotated polygons and points far, near, on vertices, on edges and on the lines through edges
// (Godot's ray-cast slack cases), plus the points where the reject actually fires.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isPointInPolygonPx } from '@w40k/engine/geometry';
import { f, vec, type V } from '@w40k/engine/compat';
import { pipMayHitForTest } from '../src/move/compute.ts';

let seed = 12345;
const rnd = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const pt = (x: number, y: number): V => vec(f(x), f(y));

function polygon(kind: number): V[] {
  const cx = 200 + rnd() * 1400;
  const cy = 200 + rnd() * 2000;
  switch (kind % 4) {
    case 0: { // axis-aligned rectangle (terrain footprints)
      const w = 20 + rnd() * 400;
      const h = 20 + rnd() * 400;
      return [pt(cx, cy), pt(cx + w, cy), pt(cx + w, cy + h), pt(cx, cy + h)];
    }
    case 1: { // rotated rectangle
      const w = 20 + rnd() * 300;
      const h = 5 + rnd() * 300;
      const a = rnd() * Math.PI;
      const c = Math.cos(a);
      const s = Math.sin(a);
      return [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => pt(cx + x * c - y * s, cy + x * s + y * c));
    }
    case 2: { // star (concave)
      const n = 5 + Math.floor(rnd() * 6);
      const out: V[] = [];
      for (let i = 0; i < 2 * n; i++) {
        const r = (i % 2 === 0 ? 150 : 50) * (0.5 + rnd());
        const a = (Math.PI * i) / n;
        out.push(pt(cx + r * Math.cos(a), cy + r * Math.sin(a)));
      }
      return out;
    }
    default: { // L shape, integer coordinates
      const w = Math.round(40 + rnd() * 300);
      const h = Math.round(40 + rnd() * 300);
      const x = Math.round(cx);
      const y = Math.round(cy);
      return [pt(x, y), pt(x + w, y), pt(x + w, y + h / 2), pt(x + w / 2, y + h / 2), pt(x + w / 2, y + h), pt(x, y + h)];
    }
  }
}

function probes(poly: V[]): V[] {
  const out: V[] = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const w = maxX - minX;
  const h = maxY - minY;
  for (let i = 0; i < 60; i++) out.push(pt(minX - 2 * w + rnd() * 5 * w, minY - 2 * h + rnd() * 5 * h)); // around
  for (let i = 0; i < 20; i++) out.push(pt(rnd() * 1760, rnd() * 2400)); // anywhere on the board
  const further = { x: maxX + w * 1.221313, y: maxY + h * 1.512312 };
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    out.push(a);
    for (const t of [-3, -1, -0.5, 0.25, 0.5, 0.999, 1.5, 2, 4]) out.push(pt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)); // on the edge's line
    // on the line through a vertex and `further` (rays grazing a vertex), both sides
    for (const t of [-2, -1, -0.3, 0.3, 1.2, 3]) out.push(pt(a.x + (a.x - further.x) * t, a.y + (a.y - further.y) * t));
  }
  return out;
}

test('pipMayHit never rejects a point Geometry2D.is_point_in_polygon calls inside', () => {
  let checked = 0;
  let rejected = 0;
  let inside = 0;
  for (let k = 0; k < 400; k++) {
    const poly = polygon(k);
    for (const p of probes(poly)) {
      const pip = isPointInPolygonPx(p, poly);
      const may = pipMayHitForTest(p, poly);
      checked++;
      if (pip) inside++;
      if (!may) rejected++;
      assert.ok(may || !pip, `rejected an inside point ${p.x},${p.y} for ${JSON.stringify(poly)}`);
    }
  }
  assert.ok(inside > 1000, `inside ${inside}`);
  assert.ok(rejected > checked / 4, `the reject fires (${rejected}/${checked})`);
});

test('pipMayHit makes no claim for non-finite or far coordinates', () => {
  const poly = [pt(100, 100), pt(200, 100), pt(200, 200), pt(100, 200)];
  assert.equal(pipMayHitForTest(vec(NaN, 0), poly), true);
  assert.equal(pipMayHitForTest(vec(Infinity, 0), poly), true);
  assert.equal(pipMayHitForTest(vec(2e5, 0), poly), true);
});
