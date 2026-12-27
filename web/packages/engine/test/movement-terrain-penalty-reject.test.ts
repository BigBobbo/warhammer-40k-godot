// geometry/terrain.ts movementTerrainPenalty, no-log path (perf, AI3 2026-12-26): the crossing test is skipped
// only when segmentMissesPolygonPx proves no edge can report a hit. Checked against the full (logged) walk,
// which runs every piece's inside / crossing tests, over random segments and segments near-parallel to /
// grazing the edges (SIM's review: a near-parallel float32 hit can land far from the edge).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { movementTerrainPenalty } from '../src/geometry/terrain.ts';
import type { TerrainPiece } from '../src/geometry/terrain.ts';

type P = { x: number; y: number };
const poly = (id: string, pts: P[], traits: string[]): TerrainPiece => ({ id, type: 'ruins', polygon: pts, walls: [], traits } as unknown as TerrainPiece);
const rot = (cx: number, cy: number, w: number, h: number, a: number): P[] =>
  [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([x, y]) => ({ x: cx + x * Math.cos(a) - y * Math.sin(a), y: cy + x * Math.sin(a) + y * Math.cos(a) }));
// inches (the penalty's units): axis-aligned, rotated and thin pieces, all difficult ground
const FEATURES: TerrainPiece[] = [
  poly('a', [{ x: 10, y: 10 }, { x: 16, y: 10 }, { x: 16, y: 14 }, { x: 10, y: 14 }], ['difficult_ground']),
  poly('b', rot(30, 20, 8, 3, 0.37), ['difficult_ground']),
  poly('c', rot(20, 40, 12, 0.5, -1.1), ['difficult_ground']),
  poly('d', [{ x: 35, y: 45 }, { x: 41, y: 47 }, { x: 38, y: 52 }], ['difficult_ground']),
  poly('e', rot(8, 50, 5, 5, 0.0001), ['difficult_ground', 'obscuring']),
];

test('movementTerrainPenalty: the no-log path (segmentMissesPolygonPx reject) = the full walk', () => {
  let seed = 987654321;
  const rnd = (): number => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const kw = ['INFANTRY'];
  const log = (): void => {};
  let paid = 0;
  let n = 0;
  const check = (from: P, to: P): void => {
    const want = movementTerrainPenalty(from, to, false, kw, FEATURES, log);
    assert.equal(movementTerrainPenalty(from, to, false, kw, FEATURES), want, JSON.stringify({ from, to }));
    if (want > 0) paid++;
    n++;
  };
  for (let i = 0; i < 20000; i++) check({ x: rnd() * 44, y: rnd() * 60 }, { x: rnd() * 44, y: rnd() * 60 });
  // near-parallel to, and grazing, every edge: start near the edge's line (inside, on, or just outside it),
  // run along it at tiny angles, with lengths up to well past the piece
  for (const f of FEATURES) {
    const pts = f.polygon as P[];
    for (let e = 0; e < pts.length; e++) {
      const q = pts[e];
      const r = pts[(e + 1) % pts.length];
      const len = Math.hypot(r.x - q.x, r.y - q.y);
      const ux = (r.x - q.x) / len, uy = (r.y - q.y) / len;
      for (let k = 0; k < 400; k++) {
        const along = (rnd() * 3 - 1) * len;
        const off = (rnd() - 0.5) * (k % 4 === 0 ? 1e-4 : k % 4 === 1 ? 1e-2 : k % 4 === 2 ? 0.2 : 2);
        const from = { x: q.x + ux * along - uy * off, y: q.y + uy * along + ux * off };
        const ang = (rnd() - 0.5) * (k % 3 === 0 ? 1e-6 : k % 3 === 1 ? 1e-3 : 0.05);
        const d = (rnd() < 0.5 ? -1 : 1) * (0.2 + rnd() * 3) * len;
        const c = Math.cos(ang), s = Math.sin(ang);
        check(from, { x: from.x + (ux * c - uy * s) * d, y: from.y + (uy * c + ux * s) * d });
      }
    }
  }
  assert.ok(paid > 1000 && paid < n - 1000, `a mix of paying and free paths (${paid} of ${n})`);
});
