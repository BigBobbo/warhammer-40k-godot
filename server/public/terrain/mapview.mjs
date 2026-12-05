// Terrain Setup (/terrain/): the layout card drawn as SVG markup (a string): the set-up map, the layout cards'
// mini-maps, the close-up of the selected piece and the printed sheet. Pure (no DOM), unit-tested in
// tests/terrain-mapview.test.mjs.
//
// UNITS. The SVG's user unit is one card inch (layout.mjs: X right along the 60" edge, Y down along the 44" edge,
// origin top-left), so every piece is drawn straight from cardLayout(). Text, number badges and marks keep one size
// on screen: the caller says how wide the drawing is shown (widthPx, CSS px) and px sizes are turned into inches with
// it. Line widths are in px through `vector-effect: non-scaling-stroke` (terrain.css).
//
// COLOURS are not in the markup: every element has a class (tm-*) that terrain.css styles from theme variables, so
// the map follows the light / dark theme and prints in light colours.
//
// MEASUREMENTS ("tapes"). Each anchor of a piece (layout.mjs) is a point with its distances to the nearest short edge
// (x) and to the nearest long edge (y). It is drawn as two dimension lines from the point, square to those edges,
// each with a label pill (its distance in the chosen units). Identical tapes (two pieces sharing a corner, to 0.05")
// are drawn once, with both owners (and the selected piece's own number). Labels are placed greedily, the selected
// piece's first, then the shortest tapes: each takes the best of several spots (along its line, beside it, past or on
// the table edge, past the anchor): in the drawing, covering no other label, anchor number, number badge or objective
// marker, and not on another tape's line, else the spot that does least of that.

import { CARD, MARKER_R, anchorPoint, fmtLen } from './layout.mjs';
import { OBJECTIVE_RANGE, inPoly } from '../calc/board.mjs';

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
/** The anchors' numbers (1, 2) on the whole-table map from this scale (px per inch) up: a map about 600 px wide. */
const PIN_MIN_PPI = 9;

const num = (v) => String(Math.round(v * 100) / 100);
const pts = (poly) => poly.map(p => `${num(p[0])},${num(p[1])}`).join(' ');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A selection key (a footprint number or an objective id) -> its owner tag on the drawing ('f7', 'o:obj_center'). */
export const ownerOf = (key) => (key == null ? null : typeof key === 'number' ? `f${key}` : `o:${key}`);

// width of a label in em (tabular digits); good enough to keep labels apart
const CHAR_EM = { '.': 0.3, ',': 0.3, '"': 0.42, ' ': 0.3, '-': 0.4, '–': 0.55, c: 0.52, m: 0.86, '←': 0.9, '→': 0.9, '↑': 0.6, '↓': 0.6 };
const textEm = (s) => [...s].reduce((w, ch) => w + (CHAR_EM[ch] ?? (/[0-9]/.test(ch) ? 0.6 : /[⅛¼⅜½⅝¾⅞]/.test(ch) ? 0.86 : 0.62)), 0);

/**
 * The tapes to draw: every anchor's two dimension lines, for every piece (measure 'all', objectives too when that
 * layer is on) or only the selected piece ('selected'; 'none': no tapes).
 * -> [{ key, owners: ['f7', 'f9'], axis: 'x'|'y', edge, d (inches, as the anchor gives it), from: [X, Y] (the anchor
 *      point), to: [X, Y] (on the edge), sel: boolean (a tape of the selected piece) }]
 */
export function tapes(layout, { measure = 'selected', objectives = true, selected = null } = {}) {
  const out = new Map();
  const selOwner = ownerOf(selected);
  const add = (owner, anchor) => {
    const P = anchorPoint(anchor);
    for (const axis of ['x', 'y']) {
      const t = anchor[axis];
      const E = axis === 'x' ? [t.edge === 'left' ? 0 : CARD.w, P[1]] : [P[0], t.edge === 'top' ? 0 : CARD.h];
      const line = axis === 'x' ? P[1] : P[0];
      // the same line from the same edge, as long (to 0.05"): one tape with both owners
      const key = `${axis}|${t.edge}|${Math.round(line * 20)}|${Math.round(t.d * 20)}`;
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
  const cands = [[u, s], [[-u[0], -u[1]], s], [n, s], [[-n[0], -n[1]], s], [u, s * 1.5], [[-u[0], -u[1]], s * 1.5]].map(([d, k]) => [c[0] + d[0] * k, c[1] + d[1] * k]);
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

/**
 * The part of the table a close-up of one piece shows (card inches): the piece, its anchors, and its tapes up to
 * CLOSEUP_REACH inches toward their edges (all the way, edge included, when the edge is that near), grown to `aspect`
 * (width / height) and kept on the table (plus a margin). null for an unknown key.
 */
export function closeUpView(layout, key, { aspect = 1.5, margin = 1.5, reach = CLOSEUP_REACH } = {}) {
  const it = itemOf(layout, key);
  if (!it) return null;
  const P = [];
  if (it.kind === 'f') P.push(...it.fp.poly, ...it.fp.features.flatMap(f => f.poly));
  else { const r = OBJECTIVE_RANGE; P.push([it.obj.x - r, it.obj.y - r], [it.obj.x + r, it.obj.y + r]); }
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
  const u = [(E[0] - P[0]) / L, (E[1] - P[1]) / L], n = [-u[1], u[0]];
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
  if (roomy) out.push(...inLine, ...beside, ...pastEdge, ...onEdge, ...byEnd, ...pastAnchor);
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
 *  mini (false): a thumbnail (no grid, badges, tapes or edge lengths; small objective dots);
 *  focus (false): the other pieces fade (the close-up); padPx: the margin round the view (PAD_PX; 3 for a mini-map);
 *  label: the accessible name; id: the svg element's id.
 */
export function mapSvg(layout, o = {}) {
  const opt = { widthPx: 720, view: null, measure: 'selected', zones: true, objectives: true, walls: true, grid: true, selected: null, placed: [], units: 'in', mini: false, focus: false, label: '', id: '', ...o };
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

  // the table: mat, grid (6" lines, stronger every 12"), centre lines
  out.push(`<rect class="tm-mat" x="0" y="0" width="${CARD.w}" height="${CARD.h}"/>`);
  if (opt.grid && !mini) {
    const lines = (step, skip) => {
      let d = '';
      for (let x = step; x < CARD.w; x += step) if (!skip(x, 'x')) d += `M${x} 0V${CARD.h}`;
      for (let y = step; y < CARD.h; y += step) if (!skip(y, 'y')) d += `M0 ${y}H${CARD.w}`;
      return d;
    };
    out.push(`<g class="tm-gridlines" aria-hidden="true"><path class="tm-grid" d="${lines(6, (v, a) => v % 12 === 0 || (a === 'x' && v === CARD.w / 2))}"/>`
      + `<path class="tm-grid12" d="${lines(12, (v, a) => a === 'x' && v === CARD.w / 2)}"/>`
      + `<path class="tm-centre" d="M${CARD.w / 2} 0V${CARD.h}M0 ${CARD.h / 2}H${CARD.w}"/></g>`);
  }

  // deployment zones
  if (opt.zones) out.push(`<g class="tm-zones">${layout.zones.map(z => `<polygon class="tm-zone z${z.player}" data-player="${z.player}" points="${pts(z.poly)}"/>`).join('')}</g>`);

  // terrain: every footprint, its features (walls) on it; the selected one last, over its neighbours
  const fpSvg = (f) => {
    const isSel = selOwner === `f${f.no}`;
    const cls = ['tm-fp', `cat-${f.category}`, isSel ? 'sel' : '', placed.has(f.no) ? 'done' : '', opt.focus && !isSel ? 'ctx' : ''].filter(Boolean).join(' ');
    const halo = isSel ? `<polygon class="tm-halo" points="${pts(f.poly)}"/>` : '';
    const walls = opt.walls ? f.features.map(w => `<polygon class="tm-wall ${w.category}" data-kind="${esc(w.kind)}" points="${pts(w.poly)}"/>`).join('') : '';
    return `<g class="${cls}" data-no="${f.no}" data-kind="${esc(f.kind)}">${halo}<polygon class="tm-area" points="${pts(f.poly)}"/>${walls}</g>`;
  };
  const fps = [...layout.footprints].sort((a, b) => (selOwner === `f${a.no}`) - (selOwner === `f${b.no}`));
  out.push(`<g class="tm-fps">${fps.map(fpSvg).join('')}</g>`);

  // objectives: the 40 mm marker and its control range (3" from the marker), the selected one always
  const objs = layout.objectives.filter(ob => opt.objectives || selOwner === `o:${ob.id}`);
  if (objs.length) {
    out.push(`<g class="tm-objs">${objs.map(ob => {
      const isSel = selOwner === `o:${ob.id}`;
      const cls = ['tm-obj', `role-${ob.role}`, isSel ? 'sel' : ''].filter(Boolean).join(' ');
      if (mini) return `<g class="${cls}" data-obj="${esc(ob.id)}"><circle class="tm-obj-mark" cx="${num(ob.x)}" cy="${num(ob.y)}" r="${num(Math.max(MARKER_R, 1.1))}"/></g>`;
      return `<g class="${cls}" data-obj="${esc(ob.id)}"><circle class="tm-obj-range" cx="${num(ob.x)}" cy="${num(ob.y)}" r="${num(OBJECTIVE_RANGE)}"/>`
        + `<circle class="tm-obj-mark" cx="${num(ob.x)}" cy="${num(ob.y)}" r="${num(MARKER_R)}"/><circle class="tm-obj-dot" cx="${num(ob.x)}" cy="${num(ob.y)}" r="${num(MARKER_R * 0.32)}"/></g>`;
    }).join('')}</g>`);
  }
  out.push(`<rect class="tm-border" x="0" y="0" width="${CARD.w}" height="${CARD.h}"/>`);

  if (!mini) {
    // obstacles for the labels: number badges, objective markers, the edge lengths
    const obstacles = [];
    const r = px(BADGE_R);
    const spot = new Map(layout.footprints.map(f => [f.no, badgeSpot(f, layout.objectives, r)]));
    // (k: cost per part covered; flat: cost of covering it at all - a pin's or a badge's number must stay readable)
    for (const f of layout.footprints) { const c = spot.get(f.no); obstacles.push({ x: c[0] - r, y: c[1] - r, w: 2 * r, h: 2 * r, k: 1.5, flat: 1 }); }
    for (const ob of objs) obstacles.push({ x: ob.x - MARKER_R, y: ob.y - MARKER_R, w: 2 * MARKER_R, h: 2 * MARKER_R, k: 0.4 });
    const edgeLbl = [
      { t: `${CARD.w}"`, x: CARD.w / 2, y: -pad / 2, rot: 0 }, { t: `${CARD.w}"`, x: CARD.w / 2, y: CARD.h + pad / 2, rot: 0 },
      { t: `${CARD.h}"`, x: -pad / 2, y: CARD.h / 2, rot: -90 }, { t: `${CARD.h}"`, x: CARD.w + pad / 2, y: CARD.h / 2, rot: 90 },
    ];
    for (const e of edgeLbl) {
      const w = px(textEm(e.t) * FONT.edge + 6), h = px(FONT.edge + 4);
      const [W, H] = e.rot ? [h, w] : [w, h];
      obstacles.push({ x: e.x - W / 2, y: e.y - H / 2, w: W, h: H, k: 1, flat: 1 });
    }
    // the selected piece's anchors: a dot on each, numbered 1 and 2 when there are two (the number outside the
    // piece, away from its centre). A small map (a phone) leaves the numbers to the close-up, so its labels have room
    const pins = [];
    const numbered = !!opt.view || ppi >= PIN_MIN_PPI;
    if (sel) {
      const anchors = sel.kind === 'f' ? sel.fp.anchors : [sel.obj.anchor];
      const c = sel.kind === 'f' ? sel.fp.centroid : [sel.obj.x, sel.obj.y];
      anchors.forEach((a, i) => {
        const [X, Y] = anchorPoint(a);
        const dx = X - c[0], dy = Y - c[1], l = Math.hypot(dx, dy) || 1, s = px(12);
        const pin = anchors.length > 1 && numbered ? [X + (dx / l) * s, Y + (dy / l) * s] : null;
        if (pin) obstacles.push({ x: pin[0] - px(7), y: pin[1] - px(7), w: px(14), h: px(14), k: 1.5, flat: 4 });
        pins.push({ i, X, Y, pin });
      });
    }

    // tapes: lines, then their labels on top
    const all = tapes(layout, { measure: opt.measure, objectives: opt.objectives, selected: sel ? opt.selected : null });
    const many = opt.measure === 'all';
    const lines = [], pills = [], placedBoxes = [];
    const bounds = { x: vb.x, y: vb.y, w: vb.w, h: vb.h };
    const order = [...all].sort((a, b) => (b.sel - a.sel) || (a.d - b.d));
    const clipTo = view.w < CARD.w || view.h < CARD.h ? { x: view.x, y: view.y, w: view.w, h: view.h } : bounds;
    // the visible part of every tape: a label must not sit on another tape's line (it would read as that one's)
    const shown = order.map((t) => {
      const seg = clipSeg(t.from, t.to, clipTo);
      const at = (k) => [t.from[0] + (t.to[0] - t.from[0]) * k, t.from[1] + (t.to[1] - t.from[1]) * k];
      return seg ? { t, seg, A: at(seg[0]), B: at(seg[1]) } : null;
    }).filter(Boolean);
    for (const { t, seg } of shown) {
      const fontPx = t.sel ? FONT.tapeSel : many ? FONT.tapeAll : FONT.tape;
      // a tape running off a close-up says which way its edge is
      const arrow = seg[1] < 1 - 1e-9 ? { left: '← ', right: '', top: '↑ ', bottom: '↓ ' }[t.edge] : '';
      const after = seg[1] < 1 - 1e-9 && t.edge === 'right' ? ' →' : '';
      const text = `${arrow}${fmtLen(t.d, opt.units)}${after}`;
      const w = px(textEm(text) * fontPx + 2 * PILL_PAD), h = px(fontPx + 6);
      let best = null;
      const g = px(GAP);
      spots(t, w, h, g, seg).forEach((c, i) => {
        const box = { x: c[0] - w / 2, y: c[1] - h / 2, w, h };
        let cost = i * 0.01;
        if (!inside(box, bounds)) cost += 50;
        for (const b of placedBoxes) { const k = overlap(box, b); if (k > 0) cost += 3 + 10 * k; }
        for (const b of obstacles) { const k = overlap(box, b); if (k > 0) cost += (b.flat ?? 0) + 4 * b.k * k; }
        // on (or touching) another tape's line: worst on a tape of the same piece (its two numbers would swap), mild
        // otherwise
        const near = { x: box.x - g, y: box.y - g, w: box.w + 2 * g, h: box.h + 2 * g };
        let same = 0, other = 0;
        for (const o of shown) {
          if (o.t === t || !clipSeg(o.A, o.B, near)) continue;
          if (o.t.owners.some(w => t.owners.includes(w))) same++; else other++;
        }
        cost += 2 * Math.min(1, same) + Math.min(1, 0.5 * other);
        if (!best || cost < best.cost - 1e-12) best = { cost, box, c };
      });
      placedBoxes.push(best.box);
      const [P, E] = [t.from, t.to];
      const tick = px(5), cls = `tm-tape${t.sel ? ' sel' : ''}`;
      const tk = t.axis === 'x' ? `M${num(E[0])} ${num(E[1] - tick)}V${num(E[1] + tick)}` : `M${num(E[0] - tick)} ${num(E[1])}H${num(E[0] + tick)}`;
      const own = esc(t.owners.join(' '));
      const data = `data-owner="${own}" data-axis="${t.axis}" data-edge="${t.edge}" data-d="${num(t.d)}"`;
      lines.push(`<g class="${cls}" ${data}><path class="tm-tape-line" d="M${num(P[0])} ${num(P[1])}L${num(E[0])} ${num(E[1])}${tk}"/></g>`);
      pills.push(`<g class="tm-pill${t.sel ? ' sel' : ''}" ${data}><rect x="${num(best.box.x)}" y="${num(best.box.y)}" width="${num(w)}" height="${num(h)}" rx="${num(h / 2)}"/>`
        + `<text x="${num(best.c[0])}" y="${num(best.c[1])}" font-size="${num(px(fontPx))}">${esc(text)}</text></g>`);
    }
    if (lines.length) out.push(`<g class="tm-tapes">${lines.join('')}</g>`);

    // number badges
    out.push(`<g class="tm-badges">${layout.footprints.map(f => {
      const isSel = selOwner === `f${f.no}`;
      const cls = ['tm-badge', isSel ? 'sel' : '', placed.has(f.no) ? 'done' : '', opt.focus && !isSel ? 'ctx' : ''].filter(Boolean).join(' ');
      const [X, Y] = spot.get(f.no);
      return `<g class="${cls}" data-no="${f.no}"><circle cx="${num(X)}" cy="${num(Y)}" r="${num(r)}"/>`
        + `<text x="${num(X)}" y="${num(Y)}" font-size="${num(px(FONT.badge))}">${f.no}</text></g>`;
    }).join('')}</g>`);

    if (pills.length) out.push(`<g class="tm-pills">${pills.join('')}</g>`);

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
  ].filter(Boolean).join(' ');
  return `<svg ${attrs}>${out.join('')}</svg>`;
}
