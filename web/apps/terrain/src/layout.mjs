// Terrain Setup (/terrain/): one official 11e terrain layout as the Warhammer Event Companion draws it, and the tape
// measurements that put every piece of it on a real table. Pure module (no DOM), unit-tested in
// tests/terrain-layout.test.mjs.
//
// CARD COORDINATES. Everything returned here is in the frame of the official layout page (Warhammer Event Companion
// v1.2, pages 9-53; v1.3 changed no layout): PORTRAIT, inches, origin at the board's top-left corner, X to the right
// along the 44" (short) edge, Y downwards along the 60" (long) edge. Every layout page draws its board as a 340 x 462
// pt rectangle: 44" wide, 60" tall. The bundled data (@w40k/data/terrain-11e, the game's board: 44" across, 60"
// down) is in exactly that frame, so toCard() is the identity: nothing is turned or mirrored. For example
// area-large-14 of take_and_hold_mirror_1 is x 14..21, y 6..17.5 in the data, and its outline on page 9 measures
// x 13.97..21.02, y 5.88..17.52. The map a person sees is therefore the same way up as the page in their hand:
// Hammer and Anvil's zones sit on the top / bottom short (44") edges, Dawn of War's on the left / right long (60")
// edges. (GW's 40kdc dataset draws its boards landscape, 60" x 44"; this module uses only the shapes of its piece
// templates, SHAPES below, never its frame.)
//
// FOOTPRINTS are what a person puts down first: every terrain AREA (cls 'area') plus any feature that stands on no
// area (none since the 2026-12-05 rebuild from the Event Companion's cards, which added the short line areas under
// the two catwalks of disruption_vs_reconnaissance_1 that stood free in GW's dataset). Each layout has 16. The other
// features (ruin walls, generators, gantries, barricades, pipes, catwalks) are listed under the footprint they STAND
// ON — decided by geometry (the footprint covering most of the feature), not by the data's parent link. (The rebuild,
// server/tools/data/terrain-11e-pdf-layouts.json, also sets the parent link to that footprint.) In GW's dataset
// 26 features are linked to an area they do not touch at all (mostly the area's 180° twin, up to 41"
// away; e.g. the short ruin corners of take_and_hold_mirror_1), 16 tiny ruin corners to the central trapezoid they
// barely touch (under a tenth of the wall) instead of the one they stand on, 8 central ruin walls straddling the two
// central trapezoids to the half holding less of them, and six top-level walls have no link at all although they
// stand on a large area or a trapezoid. A footprint's category and height are worked out from the features found on
// it, with the generator's rule (the densest feature, the tallest feature; 'exposed' and 0" when it has none): in
// take_and_hold_vs_reconnaissance_1 that makes the two large areas that carry ruin walls 'dense' 5" (the data says
// exposed) and the two medium areas with a generator 'dense' 3" (the data says 5").
//
// NUMBERING, in reading order so a person can follow it down the map: rows top to bottom, each numbered left to right
// (by centroid X, then Y). A row is a run of footprints whose centroids, taken down the map, are each within ROW_GAP
// (1") in Y of the one before; a wider gap starts the next row. (A row measured from its FIRST piece instead cuts
// between pieces 0.01" apart wherever a row is staggered.) The rule reads the same from the other end, so with the
// 180° symmetry (below) piece k's twin is always piece 17 - k: 1 and 16, 2 and 15, ... (tested on all 45 layouts).
//
// THE MEASUREMENT MODEL ("how far from the edges", to check every piece with a tape measure). An ANCHOR is a point of
// a footprint with its perpendicular distances to the NEAREST long edge (left X = 0 or right X = 44) and to the
// NEAREST short edge (top Y = 0 or bottom Y = 60): { pt: [X, Y], x: { edge: 'left'|'right', d }, y: { edge:
// 'top'|'bottom', d } } (d in inches, to 0.01"; a point exactly on a centre line, as near both edges, is measured from
// the edge on the top-left / bottom-right diagonal side: X = 22 from the left in the top half, from the right below).
//  - A rectangle square to the table (axisAligned): ONE anchor, the corner nearest a table corner (the smallest
//    x.d + y.d). That corner, the piece's size and which way its long side runs fix it: the piece always extends
//    from that corner AWAY from the two edges it is measured from (proved in the tests).
//  - Every other footprint (turned, or not a rectangle: the trapezoids): TWO anchors, both ends of one long edge
//    (an outside edge at least 3/4 as long as its longest), the one whose midpoint is nearest a table edge (short
//    tapes, and a long baseline for the angle); next, the shorter total of tapes. The anchors are ORDERED so the
//    piece lies on the RIGHT-hand side of the line from anchors[0] to anchors[1] as seen on the map (clockwise),
//    which is "which way it lies".
//  - Ties (within 0.02": the data is rounded to 0.01", and pieces centred on a centre line tie exactly) go to the
//    point on the top-left / bottom-right diagonal side of the table centre, a rule the 180° turn maps onto itself:
//    a piece and its twin are always measured the same, from opposite edges.
//  - An objective: one anchor at the centre of the marker.
// footprint.place says exactly how the piece sits on its anchors, as the catalogue shape (exact dimensions) in the
// anchors' own frame, so the UI can draw a "how to place it" key and the tests can re-place every footprint of all
// 45 layouts from the anchors alone: every vertex lands within 0.05" of the data. (Every axis-aligned rectangle in
// the data is square to the table to 0.001°; the next nearest, at 0.57° and 1.0°, gets two anchors as the 0.5°
// rule says, so the one-anchor rule never has to absorb a tilt.)
//
// ZONE COLOURS. The Event Companion tints one deployment zone red and the other blue, and its red zone is always the one
// toward the top-left of the page: the top one (Hammer and Anvil, Tipping Point, Crucible of Battle, Search and
// Destroy) or the left one (Dawn of War, Sweeping Engagement), whichever player's it is (the data's player 1 is on the
// right in those two). A zone's `tint` follows that (1: the Companion's red, the smaller centroid X + Y; 2: its blue),
// so the map's two zone colours fall the same way round as the page's on every layout.
//
// SYMMETRY. Every layout is the same turned 180° about the table centre (checked with whole polygons: footprints,
// features and objectives map onto pieces of their own kind within 0.05"; the two deployment zones swap). Each
// footprint's `twin` is the number of the footprint it lands on. The AR guide relies on this (see armap.mjs).
//
// SANITY CHECKS (cardLayout().warnings, plain English; the tests run them on all 45 layouts): footprints on the table;
// each feature at least half on its footprint and no corner more than FEATURE_OVERHANG off every footprint (by
// design the 7" catwalks overhang their 6" short-line footprint by 0.5" at each end, a tiny ruin corner overhangs a
// trapezoid's narrow corner by up to 0.4", and the central ruin walls straddle the two central trapezoids); no two
// footprints overlapping deeper than OVERLAP_DEPTH (how far one would have to slide to clear the other; touching
// pieces read up to 0.02" from the rounding); every footprint the shape its kind says. Today two layouts report
// overlaps that are in GW's data: disruption_vs_disruption_1, whose central trapezoids overlap 0.19" along their
// slanted sides, and take_and_hold_vs_reconnaissance_2, where two turned short lines meet two medium areas corner to
// corner 0.26" deep. The guide still draws the data; the warning tells people to place those pieces edge to edge.

import { BOARD, LAYOUTS, DEPLOYMENTS, DISPOSITIONS } from '@w40k/data/terrain-11e';
import { layoutsFor, missionsFor, layoutLetter, dispositionName, inPoly } from '@w40k/geometry/board';

export { DISPOSITIONS, dispositionName, layoutLetter };

/** The card: the Event Companion's layout page, portrait, inches (X along the 44" edge, Y along the 60" edge, origin
 *  top-left): the game's board frame. */
export const CARD = { w: BOARD.w, h: BOARD.h };
/** Radius of an objective marker (40 mm), inches. */
export const MARKER_R = 20 / 25.4;
/** How far a feature may stand off every footprint (inches) before it is reported (see the header). */
export const FEATURE_OVERHANG = 0.75;
/** Footprints overlapping deeper than this (inches; overlapDepth) are reported: touching ones read up to 0.02". */
export const OVERLAP_DEPTH = 0.1;
/** Length units for fmtLen(): one decimal inch, the nearest eighth of an inch, centimetres. */
export const UNITS = [
  { id: 'in', label: 'Inches (0.1")' },
  { id: 'in8', label: 'Inches (⅛")' },
  { id: 'cm', label: 'Centimetres' },
];

/** Game point -> card point: the identity (the game's board is the Event Companion page frame, see the header). A new
 *  array, exact (not rounded). */
export const toCard = ([x, y]) => [x, y];

// ---------------------------------------------------------------------------------------------------------------
// The catalogue: the official 11e piece templates (GW's 40kdc dataset), inches. Only their shapes matter: fitShape()
// finds the rigid motion that lays a template on a piece (and says when it is the mirror image), whatever the frame the
// template is drawn in. `axis`: the template edge [from, to] whose direction is the piece's angle (the long side; for
// the trapezoid its 11.5" straight side).
const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
export const SHAPES = {
  // footprints (terrain areas)
  large: { label: 'Large area', size: '11.5" × 7"', poly: rect(11.5, 7), axis: [0, 1] },
  trapezoid: { label: 'Trapezoid area', size: '11.5" × 8", 2" end', poly: [[0, 0], [8, 0], [2, 11.5], [0, 11.5]], axis: [3, 0] },
  medium: { label: 'Medium area', size: '6" × 4"', poly: rect(6, 4), axis: [0, 1] },
  'long-line': { label: 'Long line area', size: '10" × 2.5"', poly: rect(10, 2.5), axis: [0, 1] },
  'short-line': { label: 'Short line area', size: '6" × 2"', poly: rect(6, 2), axis: [0, 1] },
  // features (stand on a footprint; a catwalk can also stand on its own)
  catwalk: { label: 'Catwalk', size: '7" × 2"', poly: rect(7, 2), axis: [0, 1] },
  'corner-ruin-left': { label: 'Ruin corner (left)', size: '3" × 6.5"', poly: [[3, 0], [0, 0], [0, 6.5], [0.5, 6.5], [0.5, 0.5], [3, 0.5]], axis: [1, 2] },
  'corner-ruin-right': { label: 'Ruin corner (right)', size: '3" × 6.5"', poly: [[0, 0], [3, 0], [3, 6.5], [2.5, 6.5], [2.5, 0.5], [0, 0.5]], axis: [1, 2] },
  'corner-ruin-balanced-left': { label: 'Ruin corner (balanced, left)', size: '5" × 4.5"', poly: [[0, 0], [5, 0], [5, 0.5], [0.5, 0.5], [0.5, 4.5], [0, 4.5]], axis: [0, 1] },
  'corner-ruin-balanced-right': { label: 'Ruin corner (balanced, right)', size: '5" × 4.5"', poly: [[5, 0], [0, 0], [0, 0.5], [4.5, 0.5], [4.5, 4.5], [5, 4.5]], axis: [1, 0] },
  'corner-short': { label: 'Ruin corner (short)', size: '3" × 2"', poly: [[0, 0], [2, 0], [2, 0.5], [0.5, 0.5], [0.5, 3], [0, 3]], axis: [5, 0] },
  'corner-tiny': { label: 'Ruin corner (tiny)', size: '2" × 2"', poly: [[0, 0], [2, 0], [2, 0.5], [0.5, 0.5], [0.5, 2], [0, 2]], axis: [0, 1] },
  generator: { label: 'Generator', size: '4" × 3"', poly: rect(4, 3), axis: [0, 1] },
  gantry: { label: 'Gantry', size: '2" × 2"', poly: rect(2, 2), axis: [0, 1] },
  pipe: { label: 'Pipe', size: '5.5" × 1"', poly: rect(5.5, 1), axis: [0, 1] },
  barricade: { label: 'Barricade', size: '3.5" × 1"', poly: [[0, 0], [3.5, 0], [3.5, 1], [3, 1], [3, 0.5], [0.5, 0.5], [0.5, 1], [0, 1]], axis: [0, 1] },
};
// The handed pairs: a piece and its mirror image. The dataset's piece ids do not always say the hand that is drawn (70 of
// its 92 'corner-ruin-balanced-left' pieces are the right-hand outline, 8 of 86 '-right' ones the left), so a feature
// is named by its drawn outline (handedKind): the same shape is then given the same name on every layout, and the name
// matches the outline its card shows. The hand follows these template outlines, which every 'corner-ruin-left' /
// '-right' piece already matches.
const MIRROR = {
  'corner-ruin-left': 'corner-ruin-right', 'corner-ruin-right': 'corner-ruin-left',
  'corner-ruin-balanced-left': 'corner-ruin-balanced-right', 'corner-ruin-balanced-right': 'corner-ruin-balanced-left',
};
/** A piece id ('area-large-12', 'corner-ruin-left-5') -> its kind ('large', 'corner-ruin-left'). */
export const kindOf = (id) => String(id).replace(/-\d+$/, '').replace(/^area-/, '');
const shapeOf = (kind) => SHAPES[kind] ?? { label: kind.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase()), size: '', poly: null, axis: null };

// ---------------------------------------------------------------------------------------------------------------
// Small geometry (card inches; y down, so a positive signed area is clockwise on screen)
const r2 = (v) => Math.round(v * 100) / 100 + 0; // (+ 0 turns -0 into 0)
const r4 = (v) => Math.round(v * 1e4) / 1e4 + 0;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const rot180 = ([X, Y]) => [CARD.w - X, CARD.h - Y];

function signedArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) a += cross(poly[i], poly[(i + 1) % poly.length]);
  return a / 2;
}
function centroid(poly) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], f = cross(p, q);
    a += f; cx += (p[0] + q[0]) * f; cy += (p[1] + q[1]) * f;
  }
  return a ? [cx / (3 * a), cy / (3 * a)] : poly[0];
}
/** A row's centroids are each within this (inches, in Y) of the one before (NUMBERING, in the header). */
export const ROW_GAP = 1;
/**
 * Items in reading order (NUMBERING, in the header): rows top to bottom, a new row where the next centroid down is
 * more than ROW_GAP below the one before; each row left to right (by X, then Y). at(item) -> [X, Y].
 */
export function readingOrder(items, at) {
  const byY = [...items].sort((a, b) => at(a)[1] - at(b)[1] || at(a)[0] - at(b)[0]);
  const rows = [];
  for (const t of byY) {
    const row = rows[rows.length - 1];
    if (row && at(t)[1] - at(row[row.length - 1])[1] <= ROW_GAP + 1e-9) row.push(t); else rows.push([t]);
  }
  return rows.flatMap(row => row.sort((a, b) => at(a)[0] - at(b)[0] || at(a)[1] - at(b)[1]));
}
const segDist = (p, a, b) => {
  const ab = sub(b, a), l2 = dot(ab, ab), t = l2 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * ab[0], p[1] - a[1] - t * ab[1]);
};
/** How far a point is outside a polygon (0 when inside). */
const outside = (p, poly) => (inPoly(p[0], p[1], poly) ? 0 : Math.min(...poly.map((a, i) => segDist(p, a, poly[(i + 1) % poly.length]))));
/** Worst vertex distance between two polygons as point sets (Infinity when the vertex counts differ). */
function polyGap(A, B) {
  if (A.length !== B.length) return Infinity;
  const one = (P, Q) => Math.max(...P.map(p => Math.min(...Q.map(q => dist(p, q)))));
  return Math.max(one(A, B), one(B, A));
}
// Overlap of two simple polygons: ear-clip both into triangles, clip each pair (both convex), add up.
function triangles(poly) {
  let pts = poly.map(p => [p[0], p[1]]);
  if (signedArea(pts) < 0) pts = pts.reverse();
  const idx = pts.map((_, i) => i), out = [];
  const turn = (o, a, b) => cross(sub(a, o), sub(b, o));
  const inTri = (p, a, b, c) => turn(a, b, p) >= -1e-12 && turn(b, c, p) >= -1e-12 && turn(c, a, p) >= -1e-12;
  for (let guard = 0; idx.length > 3 && guard < 1000; guard++) {
    let cut = false;
    for (let i = 0; i < idx.length && !cut; i++) {
      const ia = idx[(i + idx.length - 1) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length];
      const [a, b, c] = [pts[ia], pts[ib], pts[ic]];
      if (turn(a, b, c) <= 1e-12 || idx.some(j => j !== ia && j !== ib && j !== ic && inTri(pts[j], a, b, c))) continue;
      out.push([a, b, c]);
      idx.splice(i, 1);
      cut = true;
    }
    if (!cut) break;
  }
  if (idx.length === 3) out.push(idx.map(i => pts[i]));
  return out;
}
function clipConvex(subject, clip) {
  let out = subject;
  for (let i = 0; i < clip.length && out.length; i++) {
    const a = clip[i], e = sub(clip[(i + 1) % clip.length], a), inp = out;
    out = [];
    for (let j = 0; j < inp.length; j++) {
      const p = inp[j], q = inp[(j + 1) % inp.length], cp = cross(e, sub(p, a)), cq = cross(e, sub(q, a));
      if (cp >= 0) out.push(p);
      if ((cp >= 0) !== (cq >= 0)) { const t = cp / (cp - cq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    }
  }
  return out;
}
/** The area two polygons share (sq in). */
function overlapArea(A, B) {
  let area = 0;
  for (const ta of triangles(A)) for (const tb of triangles(B)) {
    const c = clipConvex(ta, tb);
    if (c.length >= 3) area += Math.abs(signedArea(c));
  }
  return area;
}
/** Convex hull (monotone chain), clockwise on screen. */
function hull(poly) {
  const pts = [...poly].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list) => {
    const h = [];
    for (const p of list) {
      while (h.length >= 2 && cross(sub(h[h.length - 1], h[h.length - 2]), sub(p, h[h.length - 2])) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...half(pts), ...half([...pts].reverse())];
}
/**
 * How far one piece would have to slide to clear the other (inches; 0 when apart): the separating-axis depth of
 * their convex hulls (every footprint is convex). Touching pieces read up to 0.02" in the data (rounding).
 */
export function overlapDepth(A, B) {
  const a = hull(A), b = hull(B);
  let depth = Infinity;
  for (const P of [a, b]) for (let i = 0; i < P.length; i++) {
    const e = sub(P[(i + 1) % P.length], P[i]), l = Math.hypot(e[0], e[1]) || 1, n = [-e[1] / l, e[0] / l];
    const span = (Q) => { const v = Q.map(p => dot(p, n)); return [Math.min(...v), Math.max(...v)]; };
    const [a0, a1] = span(a), [b0, b1] = span(b);
    const o = Math.min(a1, b1) - Math.max(a0, b0);
    if (o <= 0) return 0;
    depth = Math.min(depth, o);
  }
  return depth;
}

/**
 * The catalogue shape `tpl` placed onto `poly` (same number of vertices) by the best rigid motion, the shape mirrored
 * when that fits better (ties keep it unmirrored). -> { mirrored, rot (radians), map (poly vertex j <-> template
 * vertex map[j]), T (the template, mirrored when mirrored), err (worst vertex distance, inches) } | null
 */
function fitShape(poly, tpl) {
  const n = poly.length;
  if (!tpl || tpl.length !== n) return null;
  let best = null;
  for (const mirrored of [false, true]) {
    const T = mirrored ? tpl.map(([x, y]) => [x, -y]) : tpl;
    for (const dir of [1, -1]) for (let s = 0; s < n; s++) {
      const map = poly.map((_, j) => (((dir * (j - s)) % n) + n) % n);
      const cT = [0, 0], cP = [0, 0];
      for (let j = 0; j < n; j++) { cT[0] += T[map[j]][0] / n; cT[1] += T[map[j]][1] / n; cP[0] += poly[j][0] / n; cP[1] += poly[j][1] / n; }
      let C = 0, S = 0;
      for (let j = 0; j < n; j++) { const a = sub(T[map[j]], cT), b = sub(poly[j], cP); C += dot(a, b); S += cross(a, b); }
      const rot = Math.atan2(S, C), c = Math.cos(rot), si = Math.sin(rot);
      let err = 0;
      for (let j = 0; j < n; j++) {
        const a = sub(T[map[j]], cT);
        err = Math.max(err, dist([cP[0] + a[0] * c - a[1] * si, cP[1] + a[0] * si + a[1] * c], poly[j]));
      }
      if (!best || err < best.err - 1e-6) best = { mirrored, rot, map, T, err };
    }
  }
  return best;
}

/** The kind a handed feature is drawn as (see MIRROR): its own when its outline fits its template unmirrored (or it
 *  has no mirror kind, or the mirror's template fits no better), else its mirror kind. */
export function handedKind(kind, poly) {
  const other = MIRROR[kind];
  if (!other) return kind;
  const own = fitShape(poly, SHAPES[kind].poly);
  if (!own || !own.mirrored) return kind;
  const alt = fitShape(poly, SHAPES[other].poly);
  return alt && !alt.mirrored && alt.err <= own.err + 1e-6 ? other : kind;
}

// ---------------------------------------------------------------------------------------------------------------
// Measurements

// The nearest long edge (x: left or right) and short edge (y: top or bottom) of a point. On a centre line both edges
// are as near: the point is then measured from the edge on the top-left / bottom-right diagonal side (X = 22: from the
// left in the top half, from the right in the bottom half; Y = 30: from the top in the left half, from the bottom in
// the right half), so a point and its 180° twin are measured the same way from opposite edges.
const onLine = (v, mid) => Math.abs(v - mid) < 1e-9;
const xEdge = (X, Y) => (X < CARD.w / 2 || (onLine(X, CARD.w / 2) && Y <= CARD.h / 2) ? { edge: 'left', d: X } : { edge: 'right', d: CARD.w - X });
const yEdge = (X, Y) => (Y < CARD.h / 2 || (onLine(Y, CARD.h / 2) && X <= CARD.w / 2) ? { edge: 'top', d: Y } : { edge: 'bottom', d: CARD.h - Y });

/** A point with its distances to the nearest long edge (x: left / right) and the nearest short edge (y: top /
 *  bottom), to 0.01". */
export function anchorAt([X, Y]) {
  const x = xEdge(X, Y), y = yEdge(X, Y);
  return { pt: [X, Y], x: { edge: x.edge, d: r2(x.d) }, y: { edge: y.edge, d: r2(y.d) } };
}
/**
 * Where a card point is, for the AR readout: its distances to the nearest long edge (x: left / right) and the nearest
 * short edge (y: top / bottom), unrounded; d is negative beyond that edge. -> { x: { edge, d }, y: { edge, d }, inside }
 */
export function whereOnTable([X, Y]) {
  return { x: xEdge(X, Y), y: yEdge(X, Y), inside: X >= 0 && X <= CARD.w && Y >= 0 && Y <= CARD.h };
}
/** The point an anchor's two distances describe (what a person finds with a tape measure). */
export const anchorPoint = (a) => [a.x.edge === 'left' ? a.x.d : CARD.w - a.x.d, a.y.edge === 'top' ? a.y.d : CARD.h - a.y.d];

const FRACS = ['', '⅛', '¼', '⅜', '½', '⅝', '¾', '⅞'];
/**
 * A length for people: 'in' one decimal ('7.5"', '12.0"'), 'in8' the nearest eighth ('7⅜"', '12"', '½"'), 'cm'
 * one decimal ('19.1 cm'). Halves round up.
 */
export function fmtLen(inches, units = 'in') {
  if (!Number.isFinite(inches)) return '–';
  const a = Math.abs(inches);
  if (units === 'in8') {
    const e = Math.round(a * 8 + 1e-9), whole = Math.floor(e / 8), frac = e % 8;
    if (!e) return '0"';
    return `${inches < 0 ? '-' : ''}${whole || !frac ? whole : ''}${FRACS[frac]}"`;
  }
  if (units === 'cm') {
    const v = Math.round(a * 25.4 + 1e-9) / 10;
    return `${inches < 0 && v ? '-' : ''}${v.toFixed(1)} cm`;
  }
  const v = Math.round(a * 10 + 1e-9) / 10;
  return `${inches < 0 && v ? '-' : ''}${v.toFixed(1)}"`;
}
/** 'left' -> 'left edge' (also 'right', 'top', 'bottom'). */
export const edgeName = (edge) => (['left', 'right', 'top', 'bottom'].includes(edge) ? `${edge} edge` : String(edge));
/** '8.0" from left · 6.5" from top' */
export const describeAnchor = (a, units = 'in') => `${fmtLen(a.x.d, units)} from ${a.x.edge} · ${fmtLen(a.y.d, units)} from ${a.y.edge}`;

// Ties between candidate anchors (within TIE inches: the data is rounded to 0.01") go to the point on the top-left /
// bottom-right diagonal side of the table centre (the larger (X - 22)(Y - 30)), a rule the 180° turn maps onto
// itself, so a piece and its twin are measured the same way from opposite edges; then the smaller X, then Y.
const TIE = 0.02;
const diagonal = ([X, Y]) => (X - CARD.w / 2) * (Y - CARD.h / 2);

/**
 * The anchors of a footprint polygon (card inches) and how the piece sits on them (see the header).
 * fit: fitShape() of its catalogue shape (null for an unknown kind). rectSquare: a rectangle square to the table.
 * -> { anchors, place: { frame: 'corner'|'edge', local: [[u, v], ...], mirrored, err } }
 */
function measure(poly, fit, rectSquare) {
  const n = poly.length;
  if (rectSquare) {
    // the corner nearest a table corner; u runs away from its x edge along X, v away from its y edge along Y
    const ranked = poly.map((p, j) => { const a = anchorAt(p); return { j, tapes: a.x.d + a.y.d, diag: diagonal(p), p }; });
    ranked.sort((p, q) => (Math.abs(p.tapes - q.tapes) > TIE ? p.tapes - q.tapes : q.diag - p.diag || p.p[0] - q.p[0] || p.p[1] - q.p[1]));
    const best = ranked[0].j;
    const anchor = anchorAt(poly[best]);
    const su = anchor.x.edge === 'left' ? 1 : -1, sv = anchor.y.edge === 'top' ? 1 : -1;
    let local;
    if (fit) {
      // the catalogue rectangle turned by the fitted angle snapped to a quarter turn: exact sizes
      const q = Math.round(fit.rot / (Math.PI / 2)), c = Math.round(Math.cos(q * Math.PI / 2)), s = Math.round(Math.sin(q * Math.PI / 2));
      const o = fit.T[fit.map[best]];
      local = poly.map((_, j) => { const d = sub(fit.T[fit.map[j]], o); return [r4(su * (d[0] * c - d[1] * s)), r4(sv * (d[0] * s + d[1] * c))]; });
    } else local = poly.map(p => [r4(su * (p[0] - poly[best][0])), r4(sv * (p[1] - poly[best][1]))]);
    return { anchors: [anchor], place: { frame: 'corner', local, mirrored: false, err: fit ? r4(fit.err) : null } };
  }
  // two anchors: both ends of an outside ("hull") edge at least 3/4 as long as the longest, the one whose midpoint is
  // nearest a table edge
  const cw = signedArea(poly) > 0; // clockwise on screen: the inside is on the right of each edge
  const edges = poly.map((a, j) => {
    const b = poly[(j + 1) % n], len = dist(a, b);
    const hull = poly.every(p => { const s = cross(sub(b, a), sub(p, a)) / (len || 1); return cw ? s >= -0.01 : s <= 0.01; });
    return { j, k: (j + 1) % n, len, hull };
  }).filter(e => e.hull);
  const longest = Math.max(...edges.map(e => e.len));
  const scored = edges.filter(e => e.len >= 0.75 * longest - 1e-9).map(e => {
    const a = poly[e.j], b = poly[e.k], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const near = Math.min(m[0], CARD.w - m[0], m[1], CARD.h - m[1]);
    const ta = anchorAt(a), tb = anchorAt(b);
    return { ...e, m, near, tapes: ta.x.d + ta.y.d + tb.x.d + tb.y.d, diag: diagonal(m) };
  });
  scored.sort((p, q) => (Math.abs(p.near - q.near) > TIE ? p.near - q.near : Math.abs(p.tapes - q.tapes) > TIE ? p.tapes - q.tapes : q.diag - p.diag || p.m[0] - q.m[0] || p.m[1] - q.m[1]));
  const e = scored[0];
  const [ja, jb] = cw ? [e.j, e.k] : [e.k, e.j]; // the piece on the right of anchors[0] -> anchors[1]
  let local;
  if (fit) {
    // the catalogue shape in the frame of its anchored edge (exact sizes): u along it, v to its right
    const A = fit.T[fit.map[ja]], B = fit.T[fit.map[jb]], L = dist(A, B), u = [(B[0] - A[0]) / L, (B[1] - A[1]) / L], v = [-u[1], u[0]];
    local = poly.map((_, j) => { const d = sub(fit.T[fit.map[j]], A); return [r4(dot(d, u)), r4(dot(d, v))]; });
  } else {
    const A = poly[ja], B = poly[jb], L = dist(A, B), u = [(B[0] - A[0]) / L, (B[1] - A[1]) / L], v = [-u[1], u[0]];
    local = poly.map(p => { const d = sub(p, A); return [r4(dot(d, u)), r4(dot(d, v))]; });
  }
  return { anchors: [anchorAt(poly[ja]), anchorAt(poly[jb])], place: { frame: 'edge', local, mirrored: !!fit?.mirrored, err: fit ? r4(fit.err) : null } };
}

// ---------------------------------------------------------------------------------------------------------------
// Choosing a layout

/**
 * The three layouts (A, B, C) for two Force Dispositions, in either order.
 * -> [{ letter, variant, id, deployment: { id, name }, missions: { A, B } }] (A: dispA's primary mission)
 */
export function layoutOptions(dispA, dispB) {
  const missions = missionsFor(dispA, dispB);
  return layoutsFor(dispA, dispB).map(l => ({
    letter: layoutLetter(l.variant),
    variant: l.variant,
    id: l.id,
    deployment: { id: l.deployment, name: DEPLOYMENTS[l.deployment]?.name ?? l.deployment },
    missions: { ...missions },
  }));
}

const RANK = { exposed: 0, light: 1, dense: 2 };

const BUILT = new Map();
/**
 * Everything the guide draws for one layout, in card inches (see the header). null for an unknown id. Worked out once
 * per layout (a few ms) and handed out as a new copy on every call, so callers may change what they get.
 * -> { id, letter, matchup, dispositions: [a, b], deployment: { id, name }, zones: [{ player, tint, poly }],
 *      objectives: [{ id, role, player, x, y, hostNos, anchor }], footprints: [footprint] (by number),
 *      symmetric180, warnings: [string] }
 * footprint: { no, id, cls, kind, label, size, poly, centroid, angleDeg, axisAligned, rect, category, heightIn,
 *      traits, objective, twin, features: [{ id, kind, drawn, label, size, poly, heightIn, category }], anchors: [anchor],
 *      place: { frame, local, mirrored, err } }
 */
export function cardLayout(layoutId) {
  if (!BUILT.has(layoutId)) BUILT.set(layoutId, buildLayout(layoutId));
  const c = BUILT.get(layoutId);
  return c && JSON.parse(JSON.stringify(c));
}

function buildLayout(layoutId) {
  const L = LAYOUTS.find(l => l.id === layoutId);
  if (!L) return null;
  const pieces = L.pieces.map(p => ({ ...p, card: p.poly.map(v => toCard(v).map(r2)), kind: kindOf(p.id) }));
  pieces.forEach(p => { p.areaSq = Math.abs(signedArea(p.card)); });
  const areas = pieces.filter(p => p.cls === 'area');
  // a feature on no area is a footprint of its own; the rest stand on the footprint covering most of them
  const feats = pieces.filter(p => p.cls !== 'area');
  const own = feats.filter(f => !f.parent && Math.max(0, ...areas.map(a => overlapArea(f.card, a.card))) < 0.5 * f.areaSq);
  const tops = [...areas, ...own];
  const host = new Map();
  for (const f of feats) {
    if (own.includes(f)) continue;
    let best = null;
    for (const t of tops) { const o = overlapArea(f.card, t.card); if (!best || o > best.o + 1e-9) best = { t, o }; }
    host.set(f, best && best.o > 1e-6 ? best.t : tops.find(t => t.id === f.parent) ?? best?.t ?? null);
  }
  const warnings = [];

  // numbering in reading order (see the header): rows top to bottom, each left to right (the centroids as returned)
  for (const t of tops) t.cen = centroid(t.card).map(r2);
  const order = readingOrder(tops, t => t.cen);
  order.forEach((t, i) => { t.no = i + 1; });

  const objectives = L.objectives.map(o => {
    const [x, y] = toCard([o.x, o.y]).map(r2);
    const hostNos = o.host.map(id => tops.find(t => t.id === id)?.no).filter(Boolean).sort((a, b) => a - b);
    return { id: o.id, role: o.role, player: o.zone === 'player1' ? 1 : o.zone === 'player2' ? 2 : null, x, y, hostNos, anchor: anchorAt([x, y]) };
  });

  const footprints = order.map(t => {
    const shape = shapeOf(t.kind);
    const mine = feats.filter(f => host.get(f) === t);
    let category = t.cat, heightIn = t.h, traits = [...t.traits];
    if (t.cls === 'area') {
      // the generator's rule, on the features found standing on it
      category = 'exposed'; heightIn = 0;
      for (const f of mine) { if (RANK[f.cat] > RANK[category]) category = f.cat; heightIn = Math.max(heightIn, f.h ?? 0); }
      traits = category === t.cat ? [...t.traits] : [...(category === 'dense' ? ['obscuring'] : []), 'difficult_ground'];
    }
    const fit = fitShape(t.card, shape.poly);
    if (shape.poly && (!fit || fit.err > 0.05)) warnings.push(`Terrain area ${t.no} is not a true ${shape.label.toLowerCase()} (${shape.size}) on the official layout${fit ? `: off by ${fmtLen(fit.err)}` : ''}.`);
    if (!shape.poly) warnings.push(`Terrain area ${t.no} is a piece this guide does not know (${t.id}).`);
    // the angle of the reference edge, from the fit (all corners) when there is one
    let dir;
    if (fit && shape.axis) {
      const [i, j] = shape.axis, d = sub(fit.T[j], fit.T[i]), c = Math.cos(fit.rot), s = Math.sin(fit.rot);
      dir = Math.atan2(d[0] * s + d[1] * c, d[0] * c - d[1] * s);
    } else {
      let best = null;
      t.card.forEach((a, i) => { const b = t.card[(i + 1) % t.card.length], l = dist(a, b); if (!best || l > best.l + 1e-9) best = { l, a, b }; });
      dir = Math.atan2(best.b[1] - best.a[1], best.b[0] - best.a[0]);
    }
    const deg = (((dir * 180) / Math.PI) % 180 + 180) % 180;
    const axisAligned = Math.min(deg % 90, 90 - (deg % 90)) <= 0.5;
    const isRect = t.card.length === 4 && t.card.every((p, i) => {
      const a = t.card[(i + 3) % 4], b = t.card[(i + 1) % 4], u = sub(a, p), v = sub(b, p);
      return Math.abs(dot(u, v)) / (Math.hypot(...u) * Math.hypot(...v)) < Math.sin(Math.PI / 180);
    });
    const { anchors, place } = measure(t.card, fit, isRect && axisAligned);
    return {
      no: t.no,
      id: t.id,
      cls: t.cls,
      kind: t.kind,
      label: shape.label,
      size: shape.size,
      poly: t.card,
      centroid: t.cen,
      angleDeg: Math.round(deg) % 180,
      axisAligned,
      rect: isRect,
      category,
      heightIn,
      traits,
      objective: objectives.find(o => o.hostNos.includes(t.no))?.role ?? null,
      twin: null,
      features: mine.map(f => { const hk = handedKind(f.kind, f.card), fs = shapeOf(hk); return { id: f.id, kind: f.kind, drawn: hk, label: fs.label, size: fs.size, poly: f.card, heightIn: f.h, category: f.cat }; }),
      anchors,
      place,
    };
  });

  // the 180° turn about the table centre: footprints, features and objectives onto their own kind, zone 1 onto zone 2
  let symmetric180 = true;
  for (const f of footprints) {
    const turned = f.poly.map(rot180);
    const g = footprints.find(h => h.kind === f.kind && polyGap(turned, h.poly) <= 0.05);
    f.twin = g ? g.no : null;
    if (!g) symmetric180 = false;
  }
  for (const f of feats) {
    const turned = f.card.map(rot180);
    if (!feats.some(h => h.kind === f.kind && polyGap(turned, h.card) <= 0.05)) symmetric180 = false;
  }
  for (const o of objectives) if (!objectives.some(q => q.role === o.role && dist(rot180([o.x, o.y]), [q.x, q.y]) <= 0.05)) symmetric180 = false;
  const dep = DEPLOYMENTS[L.deployment];
  const zones = (dep?.zones ?? []).map(z => ({ player: z.player, poly: z.poly.map(v => toCard(v).map(r2)) }));
  const z1 = zones.find(z => z.player === 1), z2 = zones.find(z => z.player === 2);
  if (z1 && z2 && polyGap(z1.poly.map(rot180), z2.poly) > 0.05) symmetric180 = false;
  // the zones' colours as the Event Companion's (see the header): tint 1 (its red) the zone toward the top-left
  for (const z of zones) { const c = centroid(z.poly); z.cen = c[0] + c[1]; }
  [...zones].sort((p, q) => p.cen - q.cen).forEach((z, i) => { z.tint = i + 1; delete z.cen; });

  // sanity checks
  for (const f of footprints) {
    const off = Math.max(0, ...f.poly.map(([X, Y]) => Math.max(-X, X - CARD.w, -Y, Y - CARD.h)));
    if (off > 0.01) warnings.push(`Terrain area ${f.no} (${f.label}) runs ${fmtLen(off)} off the table on the official layout.`);
  }
  for (const f of feats) {
    const t = host.get(f);
    if (!t) continue;
    const on = overlapArea(f.card, t.card) / (f.areaSq || 1);
    const off = Math.max(...f.card.map(p => Math.min(...tops.map(q => outside(p, q.card)))));
    if (on < 0.5) warnings.push(`A ${shapeOf(f.kind).label.toLowerCase()} (${f.id}) stands mostly off terrain area ${t.no} on the official layout.`);
    else if (off > FEATURE_OVERHANG) warnings.push(`A ${shapeOf(f.kind).label.toLowerCase()} (${f.id}) reaches ${fmtLen(off)} past terrain area ${t.no} on the official layout.`);
  }
  for (let i = 0; i < footprints.length; i++) for (let j = i + 1; j < footprints.length; j++) {
    const depth = overlapDepth(footprints[i].poly, footprints[j].poly);
    if (depth > OVERLAP_DEPTH) warnings.push(`Terrain areas ${footprints[i].no} and ${footprints[j].no} overlap by about ${fmtLen(depth)} on the official layout: place them edge to edge.`);
  }

  const [a, b] = L.matchup.split('-vs-');
  return {
    id: L.id,
    letter: layoutLetter(L.variant),
    matchup: L.matchup,
    dispositions: [a, b],
    deployment: { id: L.deployment, name: dep?.name ?? L.deployment },
    zones,
    objectives,
    footprints,
    symmetric180,
    warnings,
  };
}
