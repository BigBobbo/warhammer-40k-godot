// rules/visibility.ts enhancedHasLos tests only the pieces one of the pair's lines can touch
// (losPieceMayBeTouched). That prefilter must never drop a piece the exact kernel
// (segmentTouchesPiecePx: an edge hit of segment_intersects_segment with its 1e-5 slack, or an
// end point is_point_in_polygon) says a line touches. The adversarial case: a line nearly
// collinear with an edge, which segment_intersects_segment reports hit up to an edge length past
// the edge's end, i.e. outside the piece's plain bounding box (the old 2 px box filter missed it).
// The filter's bounds are AI3's (godot2d.ts segmentMissesPolygonPx): a non-near-parallel edge
// hits only within its own length (+ slack) of itself, so a piece whose box grown by 2 * len + 2
// misses the pair's box is dropped unless some edge is near-parallel to the lines (then kept).
// The near-parallel keep is a float-error margin of the proof: a 3M-line fuzz of edges inside
// and around the 1e-5 slack band found no hit further than 0.93 edge lengths + 2 px from its
// edge, so a mutant without it passes these tests; it stays for the proof, not for a known case.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPairContextPx, lineOfSight11ePx, lineSkipsPieceEdgesPx, losShape, samplePointsPx, segmentTouchesPiecePx } from '../src/geometry/los.ts';
import { segmentTruthyHitsPolygonEdgePx } from '../src/geometry/godot2d.ts';
import { checkLineOfSight, createTargetingMemo, enhancedHasLos, losPieceMayBeTouched, prepared } from '../src/rules/visibility.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type V = { x: number; y: number };
const f = Math.fround;

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A board with `n` pieces: axis-aligned and rotated rectangles, some with walls (px, as state terrain). */
function board(rnd: () => number, n: number): Dict {
  const terrain: Dict[] = [];
  for (let k = 0; k < n; k++) {
    const cx = 6 + rnd() * 48;
    const cy = 6 + rnd() * 32;
    const w = 1 + rnd() * 8;
    const h = 0.2 + rnd() * 8;
    const ang = rnd() < 0.5 ? 0 : rnd() * Math.PI;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const pts = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => ({ x: 40 * (cx + (x * c - y * s) / 2), y: 40 * (cy + (x * s + y * c) / 2) }));
    const walls = rnd() < 0.3 ? [{ start: pts[0], end: pts[2], blocks_los: true }] : [];
    // Area ruins (a model standing in one does not block its own lines) and dense features /
    // unclassed pieces (they do: an end point inside one matters).
    const cls = ['area', 'area', 'feature', ''][k % 4];
    terrain.push({ id: `p${k}`, type: cls === 'area' ? 'ruins' : 'container', piece_class: cls, height_category: 'tall', traits: ['dense'], polygon: pts, walls });
  }
  return { meta: { phase: 8, battle_round: 1, active_player: 1 }, board: { terrain_features: terrain }, units: {} };
}

function boxOf(a: V, b: V): [number, number, number, number] {
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
}

test('the LoS piece prefilter keeps every piece a line touches (near-collinear lines, random lines)', () => {
  const rnd = lcg(31337);
  let touches = 0;
  let farTouches = 0;
  let oldFilterMisses = 0;
  for (let g = 0; g < 60; g++) {
    const pt = prepared(board(rnd, 6), createTargetingMemo());
    const lines: Array<[V, V]> = [];
    // Near-collinear lines along every edge's line, offset across the line by 0 .. 0.01 px
    // (inside and around the 1e-5 slack band).
    for (const piece of pt.px) {
      const poly = piece.poly;
      for (let e = 0; e < poly.length; e++) {
        const c = poly[e];
        const d = poly[(e + 1) % poly.length];
        const len = Math.hypot(d.x - c.x, d.y - c.y);
        const nx = -(d.y - c.y) / len;
        const ny = (d.x - c.x) / len;
        for (let k = 0; k < 40; k++) {
          // Ends from 6 edge lengths before to 7 after (a near-parallel edge can report a hit far along the line).
          const t0 = -6 + rnd() * 13;
          const t1 = -6 + rnd() * 13;
          const o0 = (rnd() - 0.5) * (rnd() < 0.5 ? 2e-4 : 2e-2);
          const o1 = (rnd() - 0.5) * (rnd() < 0.5 ? 2e-4 : 2e-2);
          lines.push([
            { x: f(c.x + t0 * (d.x - c.x) + o0 * nx), y: f(c.y + t0 * (d.y - c.y) + o0 * ny) },
            { x: f(c.x + t1 * (d.x - c.x) + o1 * nx), y: f(c.y + t1 * (d.y - c.y) + o1 * ny) },
          ]);
        }
      }
    }
    for (let k = 0; k < 400; k++) lines.push([{ x: f(rnd() * 2400), y: f(rnd() * 1760) }, { x: f(rnd() * 2400), y: f(rnd() * 1760) }]);
    for (const [a, b] of lines) {
      const [x0, y0, x1, y1] = boxOf(a, b);
      for (let i = 0; i < pt.px.length; i++) {
        if (!segmentTouchesPiecePx(a, b, pt.px[i])) continue;
        touches++;
        assert.ok(losPieceMayBeTouched(pt, i, [a], [b]), `layout ${g}: line (${a.x}, ${a.y})-(${b.x}, ${b.y}) touches piece ${i} but was filtered out`);
        const bx = pt.boxes[i]!;
        const old = !(bx[0] > x1 + 2 || bx[2] < x0 - 2 || bx[1] > y1 + 2 || bx[3] < y0 - 2);
        if (!old) oldFilterMisses++;
        if (bx[0] > x1 || bx[2] < x0 || bx[1] > y1 || bx[3] < y0) farTouches++;
      }
    }
  }
  assert.ok(touches > 5000, `${touches} touches`);
  // The adversarial lines do reach the case the old plain-box filter got wrong.
  assert.ok(oldFilterMisses > 0, `${oldFilterMisses} touches outside the plain box + 2 px (${farTouches} outside the box)`);
});

test('enhancedHasLos with the prefilter == with every piece (random layouts and models)', () => {
  const rnd = lcg(4242);
  let n = 0;
  let clear = 0;
  for (let g = 0; g < 80; g++) {
    const b = board(rnd, 14);
    const pt = prepared(b, createTargetingMemo());
    // Reference: every piece near (no segment data: no claim, keep).
    const all = { ...pt, segs: pt.segs.map(() => null), discs: null };
    for (let k = 0; k < 25; k++) {
      const m = (id: string): Dict => ({ id, alive: true, base_mm: [25, 32, 40, 60][Math.floor(rnd() * 4)], position: { x: rnd() * 2400, y: rnd() * 1760 }, rotation: rnd() * 6.28 });
      const s = m('s');
      const t = m('t');
      const want = enhancedHasLos(s, t, all);
      assert.equal(enhancedHasLos(s, t, pt), want, `layout ${g} pair ${k}`);
      assert.equal(checkLineOfSight(s, t, b, { memo: createTargetingMemo() }), want);
      n++;
      if (want) clear++;
    }
  }
  assert.ok(clear > n * 0.2 && clear < n * 0.95, `${clear}/${n} clear`);
});

test('the prefilter keeps a far piece an end point tests inside (is_point_in_polygon: a ray through a vertex counts twice)', () => {
  let farInside = 0;
  for (let g = 0; g < 120; g++) {
    const w = 40 + (g % 7) * 37;
    const h = 40 + (g % 5) * 53;
    const x0 = 400 + (g % 11) * 13;
    const y0 = 300 + (g % 13) * 17;
    const poly = g % 2 === 0
      ? [{ x: x0, y: y0 }, { x: x0 + w, y: y0 }, { x: x0 + w, y: y0 + h }, { x: x0, y: y0 + h }]
      : [{ x: x0, y: y0 + h / 2 }, { x: x0 + w / 2, y: y0 }, { x: x0 + w, y: y0 + h / 2 }, { x: x0 + w / 2, y: y0 + h }];
    const pt = prepared({ board: { terrain_features: [{ id: 'p', type: 'ruins', piece_class: 'area', polygon: poly, walls: [] }] } }, createTargetingMemo());
    // Geometry2D.is_point_in_polygon's far point (float32): bbox max + (max - min) * (1.221313, 1.512312).
    const pb = pt.px[0].poly;
    const fx = Math.max(...pb.map((v) => v.x)), fy = Math.max(...pb.map((v) => v.y));
    const ox = Math.min(...pb.map((v) => v.x)), oy = Math.min(...pb.map((v) => v.y));
    const r = { qx: f(fx + f(f(fx - ox) * f(1.221313))), qy: f(fy + f(f(fy - oy) * f(1.512312))) };
    const bx = pt.boxes[0]!;
    for (const vtx of pt.px[0].poly) {
      for (const k of [1, 2, 3, 7]) {
        // A point on the ray through a vertex, outside the polygon's box grown by its extent: a line
        // from it to a point 3 px away touches the piece exactly when that end point tests inside.
        const a = { x: f(vtx.x + k * (vtx.x - r.qx)), y: f(vtx.y + k * (vtx.y - r.qy)) };
        const b = { x: f(a.x - 3), y: a.y };
        const gw = bx[2] - bx[0] + 2;
        const gh = bx[3] - bx[1] + 2;
        if (!(bx[0] - gw > Math.max(a.x, b.x) || bx[2] + gw < Math.min(a.x, b.x) || bx[1] - gh > a.y || bx[3] + gh < a.y)) continue;
        const touch = segmentTouchesPiecePx(a, b, pt.px[0]);
        if (touch) farInside++;
        if (touch) assert.ok(losPieceMayBeTouched(pt, 0, [a], [b]), `piece ${g}: end point (${a.x}, ${a.y}) tests inside but the piece was filtered out`);
      }
    }
  }
  assert.ok(farInside > 20, `${farInside} far end points test inside`);
});

/**
 * Just outside the middle of a random piece edge (6 px out): a model whose centre is outside the
 * piece but whose base, and so some sample points, are inside it. For a dense feature that is the
 * case where an end point's point-in-piece answer decides a line (the centre-in rule excludes it otherwise).
 */
function pieceSpot(pt: ReturnType<typeof prepared>, rnd: () => number): V {
  const poly = pt.px[Math.floor(rnd() * pt.px.length)].poly;
  const e = Math.floor(rnd() * poly.length);
  const a = poly[e];
  const b = poly[(e + 1) % poly.length];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  let nx = (b.y - a.y) / len;
  let ny = -(b.x - a.x) / len;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  // Outward: away from the polygon's vertex average.
  const ox = poly.reduce((acc, v) => acc + v.x, 0) / poly.length;
  const oy = poly.reduce((acc, v) => acc + v.y, 0) / poly.length;
  if ((mx - ox) * nx + (my - oy) * ny < 0) { nx = -nx; ny = -ny; }
  return { x: f(mx + 6 * nx), y: f(my + 6 * ny) };
}

/** EnhancedLineOfSight.check_enhanced_visibility's has_los from the full kernels: centre line, then every sample pair, every piece. */
function referenceHasLos(s: Dict, t: Dict, pt: ReturnType<typeof prepared>): boolean {
  const sPos = { x: f(s.position.x), y: f(s.position.y) };
  const tPos = { x: f(t.position.x), y: f(t.position.y) };
  const sg = { ...s, position: { x: sPos.x / 40, y: sPos.y / 40 } };
  const tg = { ...t, position: { x: tPos.x / 40, y: tPos.y / 40 } };
  const sp = samplePointsPx(losShape(sg as never), sPos, s.rotation ?? 0, losShape(tg as never), tPos, t.rotation ?? 0);
  const ctx = buildPairContextPx(sg as never, tg as never, pt.px, pt.groupMap);
  if (lineOfSight11ePx(sPos, tPos, pt.px, ctx).hasLos) return true;
  for (const a of sp.shooter) for (const b of sp.target) if (lineOfSight11ePx(a, b, pt.px, ctx).hasLos) return true;
  return false;
}

test('enhancedHasLos (per-model point-in-piece tables kept across pairs) == the full kernels on every piece, models reused', () => {
  const rnd = lcg(9090);
  let n = 0;
  let clear = 0;
  for (let g = 0; g < 30; g++) {
    const b = board(rnd, 14);
    const pt = prepared(b, createTargetingMemo());
    // Clustered (pairs from 1" to ~25": sample densities 8 / 6 / 4) with round, oval and
    // rectangular bases (rotation moves their samples).
    const cx = 500 + rnd() * 1400;
    const cy = 400 + rnd() * 900;
    const models: Dict[] = Array.from({ length: 8 }, (_, i) => ({
      id: `m${i}`, alive: true, base_mm: [25, 32, 40, 60][i % 4],
      ...(i % 3 === 1 ? { base_type: 'oval', base_dimensions: { length: 90, width: 52 } } : i % 3 === 2 ? { base_type: 'rectangular', base_dimensions: { length: 100, width: 60 } } : {}),
      position: i % 2 === 0 ? pieceSpot(pt, rnd) : { x: f(cx + (rnd() - 0.5) * 900), y: f(cy + (rnd() - 0.5) * 700) }, rotation: rnd() * 6.28,
    }));
    // Second pass: some models turn in place (same position, new rotation: a new key).
    const turned = models.map((m, i) => (i % 2 === 0 ? { ...m, rotation: m.rotation + 1.1 } : m));
    for (let pass = 0; pass < 3; pass++) {
      const ms = pass === 1 ? turned : models;
      for (const s of ms) {
        for (const t of ms) {
          if (s === t) continue;
          const want = referenceHasLos(s, t, pt);
          assert.equal(enhancedHasLos(s, t, pt), want, `layout ${g} pass ${pass} ${s.id} -> ${t.id}`);
          n++;
          if (want) clear++;
        }
      }
    }
  }
  assert.ok(clear > n * 0.2 && clear < n * 0.95, `${clear}/${n} clear`);
});

// geometry/los.ts lineClear11ePxShared skips a piece's edge walk when the LINE passes farther than
// r + pad from a disc holding the polygon's vertices (PreparedTerrain.discs): every vertex is then
// past the 1e-5 slack band on one side, so no edge can report a segment_intersects_segment hit.
// Adversarial lines: tangent to the disc (just outside r + pad and just inside), near-collinear with
// an edge, long and short; for each skipped (line, piece) the full walk must report no hit.
test('the per-line disc reject skips only edge walks that report no hit (tangent, near-collinear, random lines)', () => {
  const rnd = lcg(777);
  let skipped = 0;
  let walked = 0;
  let tight = 0;
  for (let g = 0; g < 60; g++) {
    const pt = prepared(board(rnd, 8), createTargetingMemo());
    const discs = pt.discs!;
    const lines: Array<[V, V]> = [];
    for (let i = 0; i < pt.px.length; i++) {
      const cx = discs[3 * i], cy = discs[3 * i + 1], r = discs[3 * i + 2];
      // Tangent-ish lines: offset from the centre by r + delta, delta from -2 to +4 px, any direction, any length.
      for (let k = 0; k < 60; k++) {
        const ang = rnd() * Math.PI * 2;
        const nx = Math.cos(ang), ny = Math.sin(ang);
        const off = r + (rnd() * 6 - 2);
        const t0 = (rnd() - 0.5) * 2400, t1 = (rnd() - 0.5) * 2400;
        const px0 = cx + off * nx, py0 = cy + off * ny;
        lines.push([{ x: f(px0 - ny * t0), y: f(py0 + nx * t0) }, { x: f(px0 - ny * t1), y: f(py0 + nx * t1) }]);
      }
      // Tangent to the disc at each vertex, at r_v + delta with delta from 0 to 0.1 px (r_v: the vertex's
      // distance from the centre; a rectangle's corners are all at r): a vertex inside the slack
      // band of a long line reports a hit near it, so a reject without the pad would be caught here.
      const poly = pt.px[i].poly;
      for (const v of poly) {
        const rv = Math.hypot(v.x - cx, v.y - cy);
        const nx = (v.x - cx) / rv, ny = (v.y - cy) / rv;
        for (let k = 0; k < 15; k++) {
          const off = rv + rnd() * (k < 10 ? 0.1 : 3);
          const t0 = -rnd() * 2000, t1 = rnd() * 2000;
          const px0 = cx + off * nx, py0 = cy + off * ny;
          lines.push([{ x: f(px0 - ny * t0), y: f(py0 + nx * t0) }, { x: f(px0 - ny * t1), y: f(py0 + nx * t1) }]);
        }
      }
      // Near-collinear with each edge (inside and around the 1e-5 slack band), ends far along the line.
      for (let e = 0; e < poly.length; e++) {
        const c = poly[e];
        const d = poly[(e + 1) % poly.length];
        const len = Math.hypot(d.x - c.x, d.y - c.y);
        const nx = -(d.y - c.y) / len, ny = (d.x - c.x) / len;
        for (let k = 0; k < 20; k++) {
          const t0 = -30 + rnd() * 61, t1 = -30 + rnd() * 61;
          const o0 = (rnd() - 0.5) * (rnd() < 0.5 ? 2e-4 : 2e-2), o1 = (rnd() - 0.5) * (rnd() < 0.5 ? 2e-4 : 2e-2);
          lines.push([
            { x: f(c.x + t0 * (d.x - c.x) + o0 * nx), y: f(c.y + t0 * (d.y - c.y) + o0 * ny) },
            { x: f(c.x + t1 * (d.x - c.x) + o1 * nx), y: f(c.y + t1 * (d.y - c.y) + o1 * ny) },
          ]);
        }
      }
    }
    for (let k = 0; k < 400; k++) lines.push([{ x: f(rnd() * 2400), y: f(rnd() * 1760) }, { x: f(rnd() * 2400), y: f(rnd() * 1760) }]);
    for (const [a, b] of lines) {
      for (let i = 0; i < pt.px.length; i++) {
        if (!lineSkipsPieceEdgesPx(a, b, discs, i)) {
          walked++;
          continue;
        }
        skipped++;
        assert.equal(segmentTruthyHitsPolygonEdgePx(a, b, pt.px[i].poly), false, `layout ${g}: line (${a.x}, ${a.y})-(${b.x}, ${b.y}) skipped piece ${i} but an edge reports a hit`);
        // How close the skips come: the line within r + 5 px of the centre.
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const dist = Math.abs((discs[3 * i] - a.x) * (b.y - a.y) - (discs[3 * i + 1] - a.y) * (b.x - a.x)) / len;
        if (dist < discs[3 * i + 2] + 5) tight++;
      }
    }
  }
  assert.ok(skipped > 100000 && walked > 10000, `${skipped} skipped, ${walked} walked`);
  assert.ok(tight > 1000, `${tight} skips within 5 px of the disc`);
});

test('PreparedTerrain.discs hold every polygon vertex; no claim for an empty polygon or one beyond +-1e5 px', () => {
  const rnd = lcg(55);
  for (let g = 0; g < 20; g++) {
    const pt = prepared(board(rnd, 10), createTargetingMemo());
    pt.px.forEach((p, i) => {
      for (const v of p.poly) assert.ok(Math.hypot(v.x - pt.discs![3 * i], v.y - pt.discs![3 * i + 1]) <= pt.discs![3 * i + 2]);
    });
  }
  const far = prepared({ board: { terrain_features: [{ id: 'p', type: 'ruins', piece_class: 'area', polygon: [{ x: 0, y: 0 }, { x: 3e5, y: 0 }, { x: 3e5, y: 40 }], walls: [] }] } }, createTargetingMemo());
  assert.ok(Number.isNaN(far.discs![2]));
  assert.equal(lineSkipsPieceEdgesPx({ x: 0, y: 5000 }, { x: 10, y: 5000 }, far.discs!, 0), false);
});
