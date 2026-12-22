// Terrain Setup (/terrain/): the layout card drawn as SVG markup (a string): the set-up map, the layout cards'
// mini-maps, the close-up of the selected piece and the printed sheet. Pure (no DOM), unit-tested in
// tests/terrain-mapview.test.mjs.
//
// UNITS. The SVG's user unit is one card inch (layout.mjs: the Event Companion's portrait frame, X right along the
// short 44" edge, Y down along the long 60" edge, origin top-left), so every piece is drawn straight from cardLayout()
// and the map is the same way up as the layout's page in the Event Companion. Text, number badges and marks keep one size
// on screen: the caller says how wide the drawing is shown (widthPx, CSS px) and px sizes are turned into inches with
// it. Line widths are in px through `vector-effect: non-scaling-stroke` (terrain.css).
//
// COLOURS are not in the markup: every element has a class (tm-*) that terrain.css styles from theme variables, so
// the map follows the light / dark theme and prints in light colours.
//
// OBJECTIVES (11th edition core rules 14.01): an objective whose location point coincides with a terrain area is a
// TERRAIN OBJECTIVE - that terrain area is the objective, and a model is within range of it while it is within that
// area (14.02). Every objective of the 45 official layouts is one, so its area(s) are drawn as the objective (a ring
// inside the area, in the objective colour) with a small mark on the location point; no 40 mm marker, no 3" range.
// Only an objective on no terrain area (14.01.01; none in today's data) is drawn as the 40 mm marker with its range.
//
// MEASUREMENTS ("tapes"). Each anchor of a piece (layout.mjs) is a point with its distances to the nearest long edge
// (x: left or right) and to the nearest short edge (y: top or bottom). It is drawn as two dimension lines from the point, square to those edges,
// each with a label pill (its distance in the chosen units). Tapes on the same line from the same edge that READ the
// same in the chosen units (two pieces sharing a corner) are drawn once, with both owners, so a label is always every
// owner's own number. Labels are placed greedily, the selected piece's first, then the shortest tapes: each takes the
// best of several spots (along its line, beside it, past or on the table edge, past the anchor): in the drawing,
// covering no other label, anchor number, number badge or objective mark, and not on another tape's line away from
// its own (it would read as that tape's number), else the spot that does least of that. `cull` (the interactive map):
// a tape whose label finds no clean spot is left out (line and label) rather than drawn over something, the selected
// piece's always kept; so is a tape whose line would run through a label already placed, unless that label can move
// to another clean spot off the line; under SPARSE_PPI only the selected piece's tapes are drawn; the svg's
// data-hidden says how many were left out. Paint order: the other tapes' lines and labels, then the number badges,
// then the selected piece's labels and its points on top.

import { CARD, MARKER_R, anchorPoint, fmtLen } from './layout.mjs';
import { OBJECTIVE_RANGE, inPoly } from '@w40k/geometry/board';

/** Margin around the drawn view, CSS px: room for the edge lengths and for labels past a table edge. */
export const PAD_PX = 28;
const MINI_PAD_PX = 3;
/** How far a close-up follows a tape toward its edge (inches) before it lets the line run off the drawing. */
export const CLOSEUP_REACH = 7;

// px sizes of the marks
const FONT = { tape: 11, tapeAll: 10, tapeSel: 12, badge: 11, edge: 11, pin: 9.5 };
const BADGE_R = 9.5;
const PILL_PAD = 4.5;
const GAP = 2;
/** inches two labels keep apart at least (more than the markup's 0.01" rounding) */
const LABEL_APART = 0.02;
/** The anchors' numbers (1, 2) on the whole-table map from this scale (px per inch) up: a map about 360 px wide (a
 *  phone held upright; held sideways the close-up numbers them). */
const PIN_MIN_PPI = 7;
/** Under this many px per inch, the interactive map (cull) draws only the selected piece's measurements. */
export const SPARSE_PPI = 6;
/** A terrain objective's location point (px radius, on screen), its tap target, and how far inside its terrain area
 *  the objective's ring is drawn (px). */
const OBJ_PT_PX = 4.5, OBJ_HIT_PX = 11, OBJ_INSET_PX = 3.5;
/** The cost of a label on another tape's line while not on its own (it would read as that tape's number). */
const OTHER_LINE = 2.5;

const num = (v) => String(Math.round(v * 100) / 100);
const pts = (poly) => poly.map(p => `${num(p[0])},${num(p[1])}`).join(' ');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A selection key (a footprint number or an objective id) -> its owner tag on the drawing ('f7', 'o:obj_center'). */
export const ownerOf = (key) => (key == null ? null : typeof key === 'number' ? `f${key}` : `o:${key}`);

/** A terrain objective (11e 14.01): its location point is in a terrain area, which is the objective. */
export const isTerrainObjective = (ob) => Array.isArray(ob?.hostNos) && ob.hostNos.length > 0;

/**
 * A convex polygon moved in by d (inches) on every side: where a terrain objective's ring is drawn inside its area.
 * The polygon itself when it is too small for that.
 */
export function insetPoly(poly, d) {
  const n = poly.length, copy = () => poly.map(p => [p[0], p[1]]);
  if (n < 3 || !(d > 0)) return copy();
  const area2 = (P) => P.reduce((a, p, i) => { const q = P[(i + 1) % n]; return a + p[0] * q[1] - q[0] * p[1]; }, 0);
  const a2 = area2(poly), s = a2 > 0 ? 1 : -1;
  // each side's line moved inward by d: n . p = c
  const lines = poly.map((a, i) => {
    const b = poly[(i + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey) || 1;
    const nx = (-ey / l) * s, ny = (ex / l) * s;
    return { nx, ny, c: a[0] * nx + a[1] * ny + d, a };
  });
  const out = poly.map((_, i) => {
    const P = lines[(i + n - 1) % n], Q = lines[i], det = P.nx * Q.ny - P.ny * Q.nx;
    if (Math.abs(det) < 1e-9) return [Q.a[0] + Q.nx * d, Q.a[1] + Q.ny * d];
    return [(P.c * Q.ny - Q.c * P.ny) / det, (P.nx * Q.c - Q.nx * P.c) / det];
  });
  const b2 = area2(out);
  return Math.sign(b2) === Math.sign(a2) && Math.abs(b2) > 1e-6 && Math.abs(b2) < Math.abs(a2) ? out : copy();
}

// width of a label in em (tabular digits); good enough to keep labels apart
const CHAR_EM = { '.': 0.3, ',': 0.3, '"': 0.42, ' ': 0.3, '-': 0.4, '–': 0.55, c: 0.52, m: 0.86, '←': 0.9, '→': 0.9, '↑': 0.6, '↓': 0.6 };
const textEm = (s) => [...s].reduce((w, ch) => w + (CHAR_EM[ch] ?? (/[0-9]/.test(ch) ? 0.6 : /[⅛¼⅜½⅝¾⅞]/.test(ch) ? 0.86 : 0.62)), 0);

/**
 * The tapes to draw: every anchor's two dimension lines, for every piece (measure 'all', objectives too when that
 * layer is on) or only the selected piece ('selected'; 'none': no tapes). units: the units the labels read in (tapes
 * are merged only when they read the same).
 * -> [{ key, owners: ['f7', 'f9'], axis: 'x'|'y', edge, d (inches, as the anchor gives it), from: [X, Y] (the anchor
 *      point), to: [X, Y] (on the edge), sel: boolean (a tape of the selected piece) }]
 */
export function tapes(layout, { measure = 'selected', objectives = true, selected = null, units = 'in' } = {}) {
  const out = new Map();
  const selOwner = ownerOf(selected);
  const add = (owner, anchor) => {
    const P = anchorPoint(anchor);
    for (const axis of ['x', 'y']) {
      const t = anchor[axis];
      const E = axis === 'x' ? [t.edge === 'left' ? 0 : CARD.w, P[1]] : [P[0], t.edge === 'top' ? 0 : CARD.h];
      const line = axis === 'x' ? P[1] : P[0];
      // the same line (to 0.05") from the same edge, reading the same in these units: one tape with both owners (its
      // label is then each owner's own number, as their cards and rows say)
      const key = `${axis}|${t.edge}|${Math.round(line * 20)}|${fmtLen(t.d, units)}`;
      const had = out.get(key);
      if (had) {
        if (!had.owners.includes(owner)) had.owners.push(owner);
        // (the selected piece's own numbers: the label then matches its card to the last digit)
        if (owner === selOwner) Object.assign(had, { sel: true, d: t.d, from: P, to: E });
        continue;
      }
      out.set(key, { key, owners: [owner], axis, edge: t.edge, d: t.d, from: P, to: E, sel: owner === selOwner });
    }
  };
  if (measure === 'none') return [];
  for (const f of layout.footprints) {
    const o = `f${f.no}`;
    if (measure === 'all' || o === selOwner) for (const a of f.anchors) add(o, a);
  }
  for (const ob of layout.objectives) {
    const o = `o:${ob.id}`;
    if ((measure === 'all' && objectives) || o === selOwner) add(o, ob.anchor);
  }
  return [...out.values()];
}

/** The item a key names: { kind: 'f', fp } | { kind: 'o', obj } | null. */
function itemOf(layout, key) {
  if (typeof key === 'number') { const fp = layout.footprints.find(f => f.no === key); return fp ? { kind: 'f', fp } : null; }
  if (typeof key === 'string') { const obj = layout.objectives.find(o => o.id === key); return obj ? { kind: 'o', obj } : null; }
  return null;
}

/**
 * Where a footprint's number badge goes (card inches): its centroid, unless an objective marker is there (most
 * objectives sit in the middle of a terrain area); then the badge moves off the marker, along or across the piece,
 * to the first spot that keeps it on the piece and off its walls. r: the badge radius, inches.
 */
export function badgeSpot(f, objectives, r) {
  const c = f.centroid;
  if (!objectives.some(ob => Math.hypot(ob.x - c[0], ob.y - c[1]) < r + MARKER_R + r * 0.15)) return c;
  let u = [1, 0], best = 0;
  f.poly.forEach((a, i) => { const b = f.poly[(i + 1) % f.poly.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > best) { best = l; u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; } });
  const n = [-u[1], u[0]], s = r + MARKER_R + r * 0.25;
  const dirs = [u, [-u[0], -u[1]], n, [-n[0], -n[1]]];
  // (then, when none of those is clean - a small map, whose numbers are large against the pieces - shorter steps,
  // and the farthest the piece reaches each way: a number at the end of its piece rather than on the mark)
  const reach = (d) => {
    let t = Infinity;
    f.poly.forEach((a, i) => {
      const b = f.poly[(i + 1) % f.poly.length], e = [b[0] - a[0], b[1] - a[1]], den = d[0] * e[1] - d[1] * e[0];
      if (Math.abs(den) < 1e-12) return;
      const w = [a[0] - c[0], a[1] - c[1]], tt = (w[0] * e[1] - w[1] * e[0]) / den, ss = (w[0] * d[1] - w[1] * d[0]) / den;
      if (tt > 1e-9 && ss >= -1e-9 && ss <= 1 + 1e-9) t = Math.min(t, tt);
    });
    return Number.isFinite(t) ? Math.max(0, t - 0.1) : 0;
  };
  const cands = [[u, s], [dirs[1], s], [n, s], [dirs[3], s], [u, s * 1.5], [dirs[1], s * 1.5],
    ...dirs.map(d => [d, s * 0.75]), ...dirs.map(d => [d, reach(d)])].map(([d, k]) => [c[0] + d[0] * k, c[1] + d[1] * k]);
  let pick = null;
  for (const p of cands) {
    const ring = [p, [p[0] + r, p[1]], [p[0] - r, p[1]], [p[0], p[1] + r], [p[0], p[1] - r]];
    const off = ring.filter(q => !inPoly(q[0], q[1], f.poly)).length;
    const walls = ring.filter(q => f.features.some(w => inPoly(q[0], q[1], w.poly))).length;
    const marks = objectives.filter(ob => Math.hypot(ob.x - p[0], ob.y - p[1]) < r + MARKER_R).length;
    const cost = off * 10 + walls * 3 + marks * 20;
    if (!pick || cost < pick.cost) pick = { cost, p };
    if (!cost) break;
  }
  return pick.p;
}

/** The distance from a point to the segment A -> B. */
function segDist(Q, A, B) {
  const d = [B[0] - A[0], B[1] - A[1]], l2 = d[0] * d[0] + d[1] * d[1];
  const t = l2 ? Math.max(0, Math.min(1, ((Q[0] - A[0]) * d[0] + (Q[1] - A[1]) * d[1]) / l2)) : 0;
  return Math.hypot(Q[0] - A[0] - t * d[0], Q[1] - A[1] - t * d[1]);
}
/**
 * Where an anchor's number (1, 2) goes (card inches): `s` from the point, its circle (radius r) clear of the tapes'
 * lines (from each anchor to its table edges) and of the piece (poly, null for an objective), as near as can be to
 * straight away from the piece's centre c; else the spot that does least of that.
 */
export function pinSpot(P, c, poly, lines, s, r) {
  const a0 = Math.atan2(P[1] - c[1], P[0] - c[0]), R = r * 1.2;
  let best = null;
  // (a little further out when nothing that near is clear: two tapes close together, as where a piece's two
  // anchors are under an inch apart across, leave no room between them for the number at the nearest step; a clear
  // spot at the nearest step, in any direction, always costs less than one further out)
  for (const [k, far] of [[1, 0], [1.35, 1], [1.7, 2]]) for (const deg of [0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90, -90, 105, -105, 120, -120, 135, -135, 150, -150, 165, -165, 180]) {
    const a = a0 + (deg * Math.PI) / 180, Q = [P[0] + Math.cos(a) * s * k, P[1] + Math.sin(a) * s * k];
    let cost = Math.abs(deg) / 120 + far * 2;
    for (const [A, B] of lines) if (segDist(Q, A, B) < R) cost += 3;
    if (poly) {
      if (inPoly(Q[0], Q[1], poly)) cost += 4;
      else if (poly.some((q, i) => segDist(Q, q, poly[(i + 1) % poly.length]) < r)) cost += 1.5;
    }
    if (!best || cost < best.cost - 1e-9) best = { cost, Q };
  }
  return best.Q;
}

/**
 * The part of the table a close-up of one piece shows (card inches): the piece (a terrain objective: its terrain
 * area(s)), its anchors, and its tapes up to
 * CLOSEUP_REACH inches toward their edges (all the way, edge included, when the edge is that near), grown to `aspect`
 * (width / height) and kept on the table (plus a margin). null for an unknown key.
 */
export function closeUpView(layout, key, { aspect = 1.5, margin = 1.5, reach = CLOSEUP_REACH } = {}) {
  const it = itemOf(layout, key);
  if (!it) return null;
  const P = [];
  if (it.kind === 'f') P.push(...it.fp.poly, ...it.fp.features.flatMap(f => f.poly));
  else if (isTerrainObjective(it.obj)) {
    // a terrain objective: its terrain area(s), which are the objective, and the location point
    P.push([it.obj.x, it.obj.y], ...layout.footprints.filter(f => it.obj.hostNos.includes(f.no)).flatMap(f => f.poly));
  } else { const r = OBJECTIVE_RANGE; P.push([it.obj.x - r, it.obj.y - r], [it.obj.x + r, it.obj.y + r]); }
  let x0 = Math.min(...P.map(p => p[0])) - margin, x1 = Math.max(...P.map(p => p[0])) + margin;
  let y0 = Math.min(...P.map(p => p[1])) - margin, y1 = Math.max(...P.map(p => p[1])) + margin;
  for (const t of tapes(layout, { measure: 'selected', selected: key })) {
    const len = t.d, go = len <= reach + margin ? len + margin : reach;
    const [X, Y] = t.from;
    if (t.axis === 'x') { if (t.edge === 'left') x0 = Math.min(x0, X - go); else x1 = Math.max(x1, X + go); y0 = Math.min(y0, Y - margin); y1 = Math.max(y1, Y + margin); }
    else { if (t.edge === 'top') y0 = Math.min(y0, Y - go); else y1 = Math.max(y1, Y + go); x0 = Math.min(x0, X - margin); x1 = Math.max(x1, X + margin); }
  }
  const edge = Math.min(margin, 0.75); // (past a table edge: just enough to see the edge)
  const lo = [-edge, -edge], hi = [CARD.w + edge, CARD.h + edge];
  x0 = Math.max(x0, lo[0]); x1 = Math.min(x1, hi[0]); y0 = Math.max(y0, lo[1]); y1 = Math.min(y1, hi[1]);
  // grow the short side to the aspect, centred, then slide back onto the table
  const fit = (a0, a1, want, L, H) => {
    const w = Math.min(want, H - L), c = (a0 + a1) / 2;
    let s = c - w / 2, e = c + w / 2;
    if (s < L) { e += L - s; s = L; }
    if (e > H) { s -= e - H; e = H; }
    return [Math.max(s, L), Math.min(e, H)];
  };
  if ((x1 - x0) / (y1 - y0) < aspect) [x0, x1] = fit(x0, x1, (y1 - y0) * aspect, lo[0], hi[0]);
  else [y0, y1] = fit(y0, y1, (x1 - x0) / aspect, lo[1], hi[1]);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The height (px) of a drawing shown widthPx wide: mapSvg's own aspect. */
export function mapHeightPx(widthPx, { view = null, mini = false, padPx = mini ? MINI_PAD_PX : PAD_PX } = {}) {
  const v = view ?? { x: 0, y: 0, w: CARD.w, h: CARD.h };
  const ppi = Math.max(0.5, (widthPx - 2 * padPx) / v.w);
  return v.h * ppi + 2 * padPx;
}
/** ...and the width (px) of a drawing heightPx tall (the map fitted to the room a screen has under it). */
export function mapWidthPx(heightPx, { view = null, mini = false, padPx = mini ? MINI_PAD_PX : PAD_PX } = {}) {
  const v = view ?? { x: 0, y: 0, w: CARD.w, h: CARD.h };
  const ppi = Math.max(0.5, (heightPx - 2 * padPx) / v.h);
  return v.w * ppi + 2 * padPx;
}

// ---------------------------------------------------------------------------------------------------------------
// label placement
const overlap = (a, b) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? (w * h) / (a.w * a.h) : 0;
};
const inside = (a, b) => a.x >= b.x - 1e-9 && a.y >= b.y - 1e-9 && a.x + a.w <= b.x + b.w + 1e-9 && a.y + a.h <= b.y + b.h + 1e-9;

/** Clip the segment P -> E to a box: -> [t0, t1] (fractions of P -> E) or null when it misses the box. */
function clipSeg(P, E, b) {
  let t0 = 0, t1 = 1;
  const d = [E[0] - P[0], E[1] - P[1]];
  for (const [p, q] of [[-d[0], P[0] - b.x], [d[0], b.x + b.w - P[0]], [-d[1], P[1] - b.y], [d[1], b.y + b.h - P[1]]]) {
    if (Math.abs(p) < 1e-12) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
  }
  return t0 <= t1 ? [t0, t1] : null;
}

/** Spots to try for a label of size w x h on a tape, best first (card inches). */
function spots(t, w, h, g, seg) {
  const P = t.from, E = t.to, L = Math.hypot(E[0] - P[0], E[1] - P[1]) || 1e-9;
  // a piece flush with the table edge has a 0" tape: its label sits beside that point on the edge (then past it)
  const flush = L <= 1e-6;
  const OUT = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
  const u = flush ? OUT[t.edge] : [(E[0] - P[0]) / L, (E[1] - P[1]) / L], n = [-u[1], u[0]];
  const along = t.axis === 'x' ? w / 2 : h / 2, across = t.axis === 'x' ? h / 2 : w / 2;
  const at = (s, side = 0) => [P[0] + u[0] * s + n[0] * side, P[1] + u[1] * s + n[1] * side];
  const [s0, s1] = [seg[0] * L, seg[1] * L], span = s1 - s0;
  const mid = (f) => s0 + span * f;
  const out = [];
  const roomy = span >= 2 * along + 2 * g;
  const inLine = [0.5, 0.32, 0.68, 0.18, 0.82].map(f => at(mid(f)));
  const beside = [0.5, 0.25, 0.75].flatMap(f => [at(mid(f), across + g), at(mid(f), -(across + g))]);
  const edgeShown = seg[1] >= 1 - 1e-9;
  const pastEdge = edgeShown ? [at(L + along + g)] : [];
  // on the table edge, at the end of the line (half on the table, half in the margin); then beside the end of the
  // line, either side
  const onEdge = edgeShown ? [at(L), at(Math.max(s0 + along + g, L - along / 2))] : [];
  const byEnd = edgeShown ? [1, -1].flatMap(k => [at(L + along + g, k * (across + g)), at(L, k * (across + g))]) : [];
  const pastAnchor = seg[0] <= 1e-9 ? [at(-(along + g))] : [];
  // (clear of the point by more than the gap: the piece's other tape starts there)
  if (flush) out.push(...[1, -1].flatMap(k => [at(0, k * (across + 2.5 * g)), at(along + g, k * (across + 2.5 * g))]), ...pastEdge, ...beside, ...onEdge);
  else if (roomy) out.push(...inLine, ...beside, ...pastEdge, ...onEdge, ...byEnd, ...pastAnchor);
  else out.push(...pastEdge, ...onEdge, ...beside, ...byEnd, ...inLine, ...pastAnchor);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
/**
 * The map as SVG markup. opts:
 *  widthPx (720): how wide it is shown, CSS px (sizes text and marks; the markup also carries width / height);
 *  view (null: the whole table): { x, y, w, h } card inches to show (a close-up: closeUpView());
 *  measure ('selected'): 'all' every piece's tapes (and the objectives' with that layer on), 'selected' the
 *    selected piece's only, 'none';
 *  zones, objectives, walls, grid (true): layers; selected (null): a footprint number or an objective id;
 *  placed ([]): footprint numbers marked placed (their badge turns "done"); units ('in'|'in8'|'cm');
 *  cull (false): leave out the tapes whose labels find no clean spot (the interactive map; the printed sheet keeps
 *    every one); the svg's data-tapes / data-hidden say how many there were and how many were left out;
 *  mini (false): a thumbnail (no grid, badges, tapes or edge lengths; small objective dots);
 *  focus (false): the other pieces fade (the close-up); padPx: the margin round the view (PAD_PX; 3 for a mini-map);
 *  label: the accessible name; id: the svg element's id.
 */
export function mapSvg(layout, o = {}) {
  const opt = { widthPx: 720, view: null, measure: 'selected', zones: true, objectives: true, walls: true, grid: true, selected: null, placed: [], units: 'in', cull: false, mini: false, focus: false, label: '', id: '', ...o };
  const view = opt.view ?? { x: 0, y: 0, w: CARD.w, h: CARD.h };
  const mini = !!opt.mini;
  const padPx = opt.padPx ?? (mini ? MINI_PAD_PX : PAD_PX);
  const ppi = Math.max(0.5, (opt.widthPx - 2 * padPx) / view.w);
  const px = (v) => v / ppi;
  const pad = px(padPx);
  const vb = { x: view.x - pad, y: view.y - pad, w: view.w + 2 * pad, h: view.h + 2 * pad };
  const heightPx = vb.h * ppi;
  const sel = itemOf(layout, opt.selected);
  const selOwner = sel ? ownerOf(opt.selected) : null;
  const placed = new Set(opt.placed);
  const out = [];
  let nTapes = 0, hidden = 0;

  // the table: mat, grid, centre lines. The grid's lines are 6" apart, stronger every 12", counted from the centre
  // lines so it is the same both ways round (the 180° turn maps it onto itself, as it does every layout): down the 60"
  // that is every 6" from either short edge; across the 44", 4", 10", 16" from either long edge (a grid line on a
  // centre line is left out)
  out.push(`<rect class="tm-mat" x="0" y="0" width="${CARD.w}" height="${CARD.h}"/>`);
  if (opt.grid && !mini) {
    const at = (size, step) => { const c = size / 2, v = []; for (let k = -Math.floor(c / step); k <= Math.floor(c / step); k++) { const x = c + k * step; if (k && x > 0 && x < size) v.push(x); } return v; };
    const lines = (step, skip) => {
      let d = '';
      for (const x of at(CARD.w, step)) if (!skip(x, 'x')) d += `M${x} 0V${CARD.h}`;
      for (const y of at(CARD.h, step)) if (!skip(y, 'y')) d += `M0 ${y}H${CARD.w}`;
      return d;
    };
    const on12 = (v, a) => Math.abs(v - (a === 'x' ? CARD.w : CARD.h) / 2) % 12 === 0;
    out.push(`<g class="tm-gridlines" aria-hidden="true"><path class="tm-grid" d="${lines(6, on12)}"/>`
      + `<path class="tm-grid12" d="${lines(12, () => false)}"/>`
      + `<path class="tm-centre" d="M${CARD.w / 2} 0V${CARD.h}M0 ${CARD.h / 2}H${CARD.w}"/></g>`);
  }

  // deployment zones
  if (opt.zones) out.push(`<g class="tm-zones">${layout.zones.map(z => `<polygon class="tm-zone z${z.tint ?? z.player}" data-player="${z.player}" data-tint="${z.tint ?? z.player}" points="${pts(z.poly)}"/>`).join('')}</g>`);

  // the objectives shown (every one with the layer on; the selected one always) and the terrain areas that are one
  const objs = layout.objectives.filter(ob => opt.objectives || selOwner === `o:${ob.id}`);
  const objArea = new Map();
  for (const ob of objs) for (const no of ob.hostNos ?? []) objArea.set(no, ob);
  const inset = Math.max(0.2, px(OBJ_INSET_PX));

  // terrain: every footprint, its features (walls) on it; the selected one last, over its neighbours. A terrain
  // objective's area carries the objective's ring (inside its edge, under its walls).
  const selHosts = sel?.kind === 'o' ? sel.obj.hostNos ?? [] : [];
  const fpSvg = (f) => {
    const isSel = selOwner === `f${f.no}`, inFocus = isSel || selHosts.includes(f.no);
    const cls = ['tm-fp', `cat-${f.category}`, isSel ? 'sel' : '', placed.has(f.no) ? 'done' : '', opt.focus && !inFocus ? 'ctx' : ''].filter(Boolean).join(' ');
    const halo = isSel ? `<polygon class="tm-halo" points="${pts(f.poly)}"/>` : '';
    const ob = objArea.get(f.no);
    const ring = ob ? `<polygon class="tm-objarea role-${ob.role}${selOwner === `o:${ob.id}` ? ' sel' : ''}" data-for="${esc(ob.id)}" points="${pts(insetPoly(f.poly, inset))}"/>` : '';
    const walls = opt.walls ? f.features.map(w => `<polygon class="tm-wall ${w.category}" data-kind="${esc(w.kind)}" points="${pts(w.poly)}"/>`).join('') : '';
    return `<g class="${cls}" data-no="${f.no}" data-kind="${esc(f.kind)}">${halo}<polygon class="tm-area" points="${pts(f.poly)}"/>${ring}${walls}</g>`;
  };
  const fps = [...layout.footprints].sort((a, b) => (selOwner === `f${a.no}`) - (selOwner === `f${b.no}`));
  out.push(`<g class="tm-fps">${fps.map(fpSvg).join('')}</g>`);

  // objectives: a terrain objective's location point (its area is ringed above); an objective on no terrain area
  // (14.01.01) is the 40 mm marker and its control range (3" from the marker)
  if (objs.length) {
    out.push(`<g class="tm-objs">${objs.map(ob => {
      const isSel = selOwner === `o:${ob.id}`, terrain = isTerrainObjective(ob);
      const cls = ['tm-obj', `role-${ob.role}`, terrain ? 'terrain' : 'marker', isSel ? 'sel' : ''].filter(Boolean).join(' ');
      const c = `cx="${num(ob.x)}" cy="${num(ob.y)}"`;
      if (mini) return `<g class="${cls}" data-obj="${esc(ob.id)}"><circle class="tm-obj-mark" ${c} r="${num(Math.max(MARKER_R, 1.1))}"/></g>`;
      if (terrain) {
        return `<g class="${cls}" data-obj="${esc(ob.id)}"><circle class="tm-obj-hit" ${c} r="${num(px(OBJ_HIT_PX))}"/>`
          + `<circle class="tm-obj-pt" ${c} r="${num(px(OBJ_PT_PX))}"/><circle class="tm-obj-dot" ${c} r="${num(px(OBJ_PT_PX * 0.4))}"/></g>`;
      }
      return `<g class="${cls}" data-obj="${esc(ob.id)}"><circle class="tm-obj-range" ${c} r="${num(OBJECTIVE_RANGE)}"/>`
        + `<circle class="tm-obj-mark" ${c} r="${num(MARKER_R)}"/><circle class="tm-obj-dot" ${c} r="${num(MARKER_R * 0.32)}"/></g>`;
    }).join('')}</g>`);
  }
  out.push(`<rect class="tm-border" x="0" y="0" width="${CARD.w}" height="${CARD.h}"/>`);

  if (!mini) {
    // obstacles for the labels: number badges, objective marks, the edge lengths
    const obstacles = [];
    const r = px(BADGE_R);
    const spot = new Map(layout.footprints.map(f => [f.no, badgeSpot(f, layout.objectives, r)]));
    // (k: cost per part covered; flat: cost of covering it at all - a pin's or a badge's number must stay readable)
    // (hard: covering more than a corner of it is a fault, so `cull` will not take that spot; whole: any of it)
    for (const f of layout.footprints) { const c = spot.get(f.no); obstacles.push({ x: c[0] - r, y: c[1] - r, w: 2 * r, h: 2 * r, k: 1.5, flat: 1, hard: true }); }
    for (const ob of objs) {
      const R = isTerrainObjective(ob) ? px(OBJ_PT_PX + 1) : MARKER_R;
      obstacles.push({ x: ob.x - R, y: ob.y - R, w: 2 * R, h: 2 * R, k: 0.4 });
    }
    const edgeLbl = [
      { t: `${CARD.w}"`, x: CARD.w / 2, y: -pad / 2, rot: 0 }, { t: `${CARD.w}"`, x: CARD.w / 2, y: CARD.h + pad / 2, rot: 0 },
      { t: `${CARD.h}"`, x: -pad / 2, y: CARD.h / 2, rot: -90 }, { t: `${CARD.h}"`, x: CARD.w + pad / 2, y: CARD.h / 2, rot: 90 },
    ];
    // (hard: the 44" at the top and bottom and the 60" at the sides say which way up the map is, as the Event
    // Companion's page; on a small map a label goes elsewhere, or is left out, rather than over them)
    for (const e of edgeLbl) {
      const w = px(textEm(e.t) * FONT.edge + 6), h = px(FONT.edge + 4);
      const [W, H] = e.rot ? [h, w] : [w, h];
      obstacles.push({ x: e.x - W / 2, y: e.y - H / 2, w: W, h: H, k: 1, flat: 1, hard: true });
    }
    // the selected piece's anchors: a dot on each, numbered 1 and 2 when there are two (the number outside the
    // piece, off the lines of its tapes, as near as it can be to straight away from the piece's centre: a number on
    // a tape's line would hide it and take its label's spot by the table edge). A small map (a phone) leaves the
    // numbers to the close-up, so its labels have room
    const pins = [];
    const numbered = !!opt.view || ppi >= PIN_MIN_PPI;
    if (sel) {
      const anchors = sel.kind === 'f' ? sel.fp.anchors : [sel.obj.anchor];
      const c = sel.kind === 'f' ? sel.fp.centroid : [sel.obj.x, sel.obj.y];
      const lines = anchors.flatMap((a) => { const P = anchorPoint(a); return [[P, [a.x.edge === 'left' ? 0 : CARD.w, P[1]]], [P, [P[0], a.y.edge === 'top' ? 0 : CARD.h]]]; });
      anchors.forEach((a, i) => {
        const [X, Y] = anchorPoint(a);
        const pin = anchors.length > 1 && numbered ? pinSpot([X, Y], c, sel.kind === 'f' ? sel.fp.poly : null, lines, px(12), px(7)) : null;
        // (its circle, 7 px, and a pixel round it: a label stays clear of it)
        if (pin) obstacles.push({ x: pin[0] - px(8), y: pin[1] - px(8), w: px(16), h: px(16), k: 1.5, flat: 4, hard: true, whole: true, pin: true });
        pins.push({ i, X, Y, pin });
      });
    }

    // tapes: lines, then their labels on top
    const all = tapes(layout, { measure: opt.measure, objectives: opt.objectives, selected: sel ? opt.selected : null, units: opt.units });
    nTapes = all.length;
    const many = opt.measure === 'all';
    const placedBoxes = [];
    const bounds = { x: vb.x, y: vb.y, w: vb.w, h: vb.h };
    const order = [...all].sort((a, b) => (b.sel - a.sel) || (a.d - b.d));
    const clipTo = view.w < CARD.w || view.h < CARD.h ? { x: view.x, y: view.y, w: view.w, h: view.h } : bounds;
    // the visible part of every tape
    const shown = order.map((t) => {
      const seg = clipSeg(t.from, t.to, clipTo);
      const at = (k) => [t.from[0] + (t.to[0] - t.from[0]) * k, t.from[1] + (t.to[1] - t.from[1]) * k];
      return seg ? { t, seg, A: at(seg[0]), B: at(seg[1]) } : null;
    }).filter(Boolean);
    // a label keeps off every tape's line (it would read as that tape's number). With cull, a line is certain once its
    // tape is kept (the selected piece's always are): a clean spot must keep off those; a tape whose line would run
    // through a label already placed, away from that label's own line, is left out
    const certain = new Set(opt.cull ? shown.filter(s => s.t.sel) : shown);
    const g = px(GAP);
    const grow = (b) => ({ x: b.x - g, y: b.y - g, w: b.w + 2 * g, h: b.h + 2 * g });
    const kept = [];
    /** A tape's label: its text and size (a tape running off a close-up says which way its edge is). */
    const labelOf = ({ t, seg }) => {
      const fontPx = t.sel ? FONT.tapeSel : many ? FONT.tapeAll : FONT.tape;
      const arrow = seg[1] < 1 - 1e-9 ? { left: '← ', right: '', top: '↑ ', bottom: '↓ ' }[t.edge] : '';
      const after = seg[1] < 1 - 1e-9 && t.edge === 'right' ? ' →' : '';
      const text = `${arrow}${fmtLen(t.d, opt.units)}${after}`;
      return { fontPx, text, w: px(textEm(text) * fontPx + 2 * PILL_PAD), h: px(fontPx + 6) };
    };
    /**
     * Every spot of a tape's label with its cost, not counting the labels placed (withLabels adds them). hard: it
     * leaves the drawing, covers a number badge or a point's number, or keeps not off the certain lines (away from
     * its own).
     */
    const spotsOf = (s, { w, h }) => spots(s.t, w, h, g, s.seg).map((c, i) => {
      const { t } = s, box = { x: c[0] - w / 2, y: c[1] - h / 2, w, h };
      let cost = i * 0.01, hard = false;
      if (!inside(box, bounds)) { cost += 50; hard = true; }
      for (const b of obstacles) { const k = overlap(box, b); if (k > 0) { cost += (b.flat ?? 0) + 4 * b.k * k; if (b.hard && (b.whole || overlap(b, box) > 0.08)) hard = true; } }
      // on (or touching) another tape's line: worst on a tape of the same piece (its two numbers would swap); on
      // another piece's, bad unless the label is on its own line too (where the two lines cross)
      const near = grow(box), onOwn = !!clipSeg(s.A, s.B, box);
      let same = 0, other = 0;
      for (const o of shown) {
        if (o === s || !clipSeg(o.A, o.B, near)) continue;
        if (o.t.owners.some(w => t.owners.includes(w))) { same++; if (certain.has(o)) hard = true; } else { other++; if (!onOwn && certain.has(o)) hard = true; }
      }
      // (off its own line, on a line of its own piece reads as that line's number: worse than on its own line where the
      // two cross - a corner two pieces share, 1" from one piece's other point: p23 of the Event Companion v1.4)
      cost += 2 * Math.min(1, same) + (same && !onOwn ? 1 : 0) + (other ? (onOwn ? 0.5 : OTHER_LINE) : 0);
      return { c, box, cost, hard };
    });
    /** A spot's cost with the labels already placed (boxes): a label on a label is a fault. */
    // (two labels just touching count as one on the other: the markup rounds to 0.01", and edge to edge they would
    // read as one)
    const apart = (b) => ({ x: b.x - LABEL_APART, y: b.y - LABEL_APART, w: b.w + 2 * LABEL_APART, h: b.h + 2 * LABEL_APART });
    const withLabels = (sp, boxes) => {
      let { cost, hard } = sp;
      for (const b of boxes) { const k = overlap(sp.box, apart(b)); if (k > 0) { cost += 3 + 10 * k; hard = true; } }
      return { ...sp, cost, hard };
    };
    const keep = (s, lab, pick) => { placedBoxes.push(pick.box); certain.add(s); kept.push({ s, t: s.t, box: pick.box, c: pick.c, ...lab }); };
    /**
     * (cull) Move the labels `blockers` off tape s's line, each to its cheapest clean spot that keeps off that line too
     * (s's line taken as certain); all or none. -> moved
     */
    const moveAside = (blockers, s) => {
      if (blockers.some(k => k.t.sel)) return false;
      const was = blockers.map(k => ({ k, box: k.box, c: k.c }));
      const had = certain.has(s);
      certain.add(s);
      for (const k of blockers) {
        const others = placedBoxes.filter(b => b !== k.box);
        let to = null;
        for (const sp0 of spotsOf(k.s, k)) {
          const sp = withLabels(sp0, others);
          if (sp.hard || clipSeg(s.A, s.B, grow(sp.box))) continue;
          if (!to || sp.cost < to.cost - 1e-12) to = sp;
        }
        if (!to) {
          // (undo: every label back where it was)
          for (const w of was) { placedBoxes[placedBoxes.indexOf(w.k.box)] = w.box; w.k.box = w.box; w.k.c = w.c; }
          if (!had) certain.delete(s);
          return false;
        }
        placedBoxes[placedBoxes.indexOf(k.box)] = to.box;
        k.box = to.box; k.c = to.c;
      }
      if (!had) certain.delete(s);
      return true;
    };

    // the selected piece's labels (two, four for a piece with two points) are placed together: the spots that leave
    // the fewest of them covering something (another of them, a number, a line they must keep off), the cheapest of
    // those. (One at a time, the first could take the spot the last one needs: on a small map the labels are large.)
    const selShown = shown.filter(s => s.t.sel);
    if (selShown.length) {
      const cand = selShown.map((s) => {
        const lab = labelOf(s);
        return { s, lab, spots: spotsOf(s, lab).sort((a, b) => (a.hard - b.hard) || (a.cost - b.cost)).slice(0, 16) };
      });
      const pick = new Array(cand.length), FAULT = 1000;
      let best = null, budget = 40000;
      const search = (i, score) => {
        if ((best && score >= best.score - 1e-12) || budget-- <= 0) return;
        if (i === cand.length) { best = { score, picks: [...pick] }; return; }
        for (const sp of cand[i].spots) {
          const placed = withLabels(sp, pick.slice(0, i).map(p => p.box));
          pick[i] = placed;
          search(i + 1, score + placed.cost + (placed.hard ? FAULT : 0));
        }
      };
      search(0, 0);
      // (a small map: if the points' numbers leave the labels no clean arrangement, the map goes without the numbers -
      // the card and the close-up have them - and the labels are placed again)
      if (best.score >= FAULT && pins.some(p => p.pin) && !opt.view) {
        for (let i = obstacles.length - 1; i >= 0; i--) if (obstacles[i].pin) obstacles.splice(i, 1);
        for (const p of pins) p.pin = null;
        for (const cd of cand) cd.spots = spotsOf(cd.s, cd.lab).sort((a, b) => (a.hard - b.hard) || (a.cost - b.cost)).slice(0, 16);
        best = null; budget = 40000;
        search(0, 0);
      }
      cand.forEach((cd, i) => keep(cd.s, cd.lab, best.picks[i]));
    }

    // then every other tape's label, the shortest tapes first: its cheapest spot; `clean`: the cheapest that is not
    // hard (and covers no label placed)
    // (cull, on a map under SPARSE_PPI - a phone held sideways: every piece's labels would bury the terrain, so only the
    // selected piece's are drawn; the rest are counted as left out)
    const sparse = opt.cull && many && ppi < SPARSE_PPI;
    for (const s of shown) {
      if (s.t.sel) continue;
      if (sparse) { hidden++; continue; }
      const { t } = s;
      // (cull) its line would run through a label already placed, away from that label's own line: that label moves to
      // another clean spot off this line if it has one (not the selected piece's), else this tape is left out
      if (opt.cull) {
        const blockers = kept.filter(k => clipSeg(s.A, s.B, grow(k.box)) && !clipSeg(k.s.A, k.s.B, k.box));
        if (blockers.length && !moveAside(blockers, s)) { hidden++; continue; }
      }
      const lab = labelOf(s);
      let best = null, clean = null;
      for (const sp0 of spotsOf(s, lab)) {
        const sp = withLabels(sp0, placedBoxes);
        if (!best || sp.cost < best.cost - 1e-12) best = sp;
        if (!sp.hard && (!clean || sp.cost < clean.cost - 1e-12)) clean = sp;
      }
      // (cull: a clean spot, else the tape is left out)
      const pick = opt.cull ? clean : best;
      if (!pick) { hidden++; continue; }
      keep(s, lab, pick);
    }
    const dataOf = (t) => `data-owner="${esc(t.owners.join(' '))}" data-axis="${t.axis}" data-edge="${t.edge}" data-d="${num(t.d)}"`;
    const lineSvg = ({ t }) => {
      const [P, E] = [t.from, t.to], tick = px(5);
      const tk = t.axis === 'x' ? `M${num(E[0])} ${num(E[1] - tick)}V${num(E[1] + tick)}` : `M${num(E[0] - tick)} ${num(E[1])}H${num(E[0] + tick)}`;
      return `<g class="tm-tape${t.sel ? ' sel' : ''}" ${dataOf(t)}><path class="tm-tape-line" d="M${num(P[0])} ${num(P[1])}L${num(E[0])} ${num(E[1])}${tk}"/></g>`;
    };
    const pillSvg = ({ t, box, c, w, h, fontPx, text }) => `<g class="tm-pill${t.sel ? ' sel' : ''}" ${dataOf(t)}><rect x="${num(box.x)}" y="${num(box.y)}" width="${num(w)}" height="${num(h)}" rx="${num(h / 2)}"/>`
      + `<text x="${num(c[0])}" y="${num(c[1])}" font-size="${num(px(fontPx))}">${esc(text)}</text></g>`;
    // paint order: the other tapes, the number badges over their labels, the selected piece's labels and points on top
    const lo = kept.filter(k => !k.t.sel), hi = kept.filter(k => k.t.sel);
    if (kept.length) out.push(`<g class="tm-tapes">${[...lo, ...hi].map(lineSvg).join('')}</g>`);
    if (lo.length) out.push(`<g class="tm-pills">${lo.map(pillSvg).join('')}</g>`);

    // number badges
    out.push(`<g class="tm-badges">${layout.footprints.map(f => {
      const isSel = selOwner === `f${f.no}`;
      const cls = ['tm-badge', isSel ? 'sel' : '', placed.has(f.no) ? 'done' : '', opt.focus && !isSel && !selHosts.includes(f.no) ? 'ctx' : ''].filter(Boolean).join(' ');
      const [X, Y] = spot.get(f.no);
      return `<g class="${cls}" data-no="${f.no}"><circle cx="${num(X)}" cy="${num(Y)}" r="${num(r)}"/>`
        + `<text x="${num(X)}" y="${num(Y)}" font-size="${num(px(FONT.badge))}">${f.no}</text></g>`;
    }).join('')}</g>`);

    if (hi.length) out.push(`<g class="tm-pills tm-pills-sel">${hi.map(pillSvg).join('')}</g>`);

    if (pins.length) {
      out.push(`<g class="tm-anchors">${pins.map(({ i, X, Y, pin }) => `<circle class="tm-anchor" data-anchor="${i}" cx="${num(X)}" cy="${num(Y)}" r="${num(px(3.5))}"/>`
        + (pin ? `<g class="tm-pin" data-anchor="${i}"><circle cx="${num(pin[0])}" cy="${num(pin[1])}" r="${num(px(7))}"/><text x="${num(pin[0])}" y="${num(pin[1])}" font-size="${num(px(FONT.pin))}">${i + 1}</text></g>` : '')).join('')}</g>`);
    }

    // the edge lengths (not on a close-up, where they would be cut off)
    if (!opt.view) out.push(`<g class="tm-edges" aria-hidden="true">${edgeLbl.map(e => `<text class="tm-edge-len" x="${num(e.x)}" y="${num(e.y)}" font-size="${num(px(FONT.edge))}"${e.rot ? ` transform="rotate(${e.rot} ${num(e.x)} ${num(e.y)})"` : ''}>${esc(e.t)}</text>`).join('')}</g>`);
  }

  const attrs = [
    'xmlns="http://www.w3.org/2000/svg"',
    opt.id ? `id="${esc(opt.id)}"` : '',
    `class="tmap${mini ? ' mini' : ''}${opt.measure === 'all' ? ' measure-all' : ''}"`,
    `viewBox="${num(vb.x)} ${num(vb.y)} ${num(vb.w)} ${num(vb.h)}"`,
    `width="${num(opt.widthPx)}" height="${num(heightPx)}"`,
    'preserveAspectRatio="xMidYMid meet"',
    'role="img"',
    `aria-label="${esc(opt.label || `Terrain layout ${layout.letter}: ${layout.footprints.length} terrain areas`)}"`,
    `data-ppi="${num(ppi)}"`,
    `data-tapes="${nTapes}" data-hidden="${hidden}"`,
    opt.cull && opt.measure === 'all' && !mini && ppi < SPARSE_PPI ? 'data-sparse="1"' : '',
  ].filter(Boolean).join(' ');
  return `<svg ${attrs}>${out.join('')}</svg>`;
}
