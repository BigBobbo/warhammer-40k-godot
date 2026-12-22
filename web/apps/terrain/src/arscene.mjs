// Terrain Setup (/terrain/), the live AR guide's scene and words: what arguide.mjs draws on the real table (card
// inches) and what its overlay says. Pure (no DOM, no Three.js, no WebXR), unit-tested in
// tests/terrain-arscene.test.mjs.
//
// EDGES AS THE PERSON SEES THEM. On the 2D map an edge is the card's (left / right / top / bottom). At the table the
// person stands at one edge (armap.tableFromTaps().near says which edge of the card that is), so the AR guide names
// the edges from where they stand: "your edge", "the far edge", "left", "right" (their left and right as they face
// the table). The 180° turn that armap may choose changes nothing here: the words follow the person, not the card.
//
// GEOMETRY. Everything is in card inches (layout.mjs: the Event Companion page, portrait, X right along the 44" edge,
// Y down along the 60" edge); heights in inches. 3D positions are [X, h, Y], the frame armap's `matrix` maps to the WebXR world (a proper rotation, so
// faces wound outward here stay outward there).

import { CARD, fmtLen, anchorPoint } from './layout.mjs';
import { tapes, badgeSpot } from './mapview.mjs';
import { triangulate } from '@w40k/geometry/armath';
import { inPoly } from '@w40k/geometry/board';

/** On-screen sizes of the labels on the table (CSS px, the label's height). `pill`: every piece's tapes at once (smaller, there are
 *  dozens); `pillFocus`: the focused piece's. */
export const LABEL_PX = { badge: 30, badgeFocus: 38, pill: 20, pillFocus: 27, pin: 21 };

// ---------------------------------------------------------------------------------------------------------------
// Words

// The card's edges as seen from the person's edge (`near`, the card edge they stand at; they face the opposite one)
const SEEN = {
  bottom: { bottom: 'near', top: 'far', left: 'left', right: 'right' },
  top: { top: 'near', bottom: 'far', right: 'left', left: 'right' },
  left: { left: 'near', right: 'far', top: 'left', bottom: 'right' },
  right: { right: 'near', left: 'far', bottom: 'left', top: 'right' },
};
/**
 * A card edge ('left'|'right'|'top'|'bottom') as the person at the table sees it: 'left' | 'right' | 'far' | 'near'.
 * Without a table (near null) the card's own word.
 */
export const seenEdge = (edge, near = null) => SEEN[near]?.[edge] ?? edge;
/** "from left", "from right", "from the far edge", "from your edge" (or the card's "from top" without a table). */
export function fromWord(edge, near = null) {
  const s = seenEdge(edge, near);
  return s === 'far' ? 'from the far edge' : s === 'near' ? 'from your edge' : `from ${s}`;
}
/**
 * A point's distances to the nearest edges (layout.anchorAt or whereOnTable: { x: { edge, d }, y: { edge, d } }) in
 * words: '11.4" from left · 22.0" from the far edge'. With a table, the one to the person's left or right first.
 */
export function describeAt(w, near = null, units = 'in') {
  const sideways = near === 'left' || near === 'right'; // (at the card's left or right edge, a long one, its top / bottom are left / right)
  const parts = (sideways ? ['y', 'x'] : ['x', 'y']).map(k => `${fmtLen(w[k].d, units)} ${fromWord(w[k].edge, near)}`);
  return parts.join(' · ');
}

/** 'Table read as 60.4" × 44.1" – you are at a long edge' (the long side first, as AR measured it). */
export function tableLine(t) {
  const [a, b] = [t.edgeIn, t.sideIn].sort((p, q) => q - p);
  return `Table read as ${a.toFixed(1)}" × ${b.toFixed(1)}" – you are at a ${t.edge} edge`;
}

const CORNER_MSG = [
  'Stand at any edge. Corner 1: the corner on your left of the edge in front of you.',
  'Corner 2: the corner on your right of the same edge.',
  'Corner 3: the far corner on your right.',
];
/**
 * The top bar while the corners are tapped. n: corners tapped so far (0-2); hit: the table is found under the ring;
 * fromPrevIn: inches from the last corner tapped to the ring (the edge being measured), or null.
 * -> { big, msg }
 */
export function cornerPrompt(n, { hit = false, fromPrevIn = null, units = 'in' } = {}) {
  if (!hit) return { big: 'Find the table', msg: 'Move the phone slowly over the table until the ring sits on it.' };
  const k = Math.max(0, Math.min(2, n));
  const run = k > 0 && Number.isFinite(fromPrevIn) ? ` ${fmtLen(fromPrevIn, units)} from corner ${k}.` : '';
  return { big: `Tap corner ${k + 1} of 3`, msg: CORNER_MSG[k] + run };
}

/**
 * The little map of the corners (SVG markup): the table as the person sees it (not the card: they may stand at any
 * edge; drawn from a short edge, as the 2D map tells them to stand, 44:60), "You" at its near edge, corners 1 (your
 * left), 2 (your right) and 3 (far right); `done` of them tapped (green), the next one marked (accent).
 */
export function cornerDiagram(done = 0) {
  const w = 56, h = Math.round((w * 60) / 44), x0 = (140 - w) / 2, y0 = 12; // the table seen from a short edge, 44:60
  const C = [[x0, y0 + h], [x0 + w, y0 + h], [x0 + w, y0]];
  const edge = (a, b, on) => `<line class="arg-d-edge${on ? ' on' : ''}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`;
  const dots = C.map(([x, y], i) => {
    const st = i < done ? 'done' : i === done ? 'next' : 'todo';
    return `<g class="arg-d-c ${st}" data-corner="${i + 1}">${st === 'next' ? `<circle class="arg-d-ring" cx="${x}" cy="${y}" r="12"/>` : ''}`
      + `<circle cx="${x}" cy="${y}" r="8.5"/><text x="${x}" y="${y}">${i + 1}</text></g>`;
  }).join('');
  return `<svg class="arg-diagram" viewBox="0 0 140 ${y0 + h + 30}" width="140" height="${y0 + h + 30}" role="img" aria-label="Tap corner ${Math.min(done + 1, 3)}: the numbered corners, with you at the edge in front">`
    + `<rect class="arg-d-table" x="${x0}" y="${y0}" width="${w}" height="${h}" rx="2"/>`
    + edge(C[0], C[1], done >= 2) + edge(C[1], C[2], done >= 3)
    + `<circle class="arg-d-other" cx="${x0}" cy="${y0}" r="3"/>`
    + `<path class="arg-d-you" d="M${x0 + w / 2 - 6} ${y0 + h + 16}l6 -8l6 8z"/><text class="arg-d-you-t" x="${x0 + w / 2}" y="${y0 + h + 24}">You</text>`
    + dots + '</svg>';
}

// ---------------------------------------------------------------------------------------------------------------
// Focus and the placed marks (the footprints by number, as on the 2D map)

/** The footprint numbers in order. */
export const focusOrder = (layout) => layout.footprints.map(f => f.no);
/** One step from `focus` (dir 1 or -1), stopping at the ends; from no focus: the first (1) or the last (-1). */
export function stepFocus(order, focus, dir) {
  if (!order.length) return null;
  const i = order.indexOf(focus);
  if (i < 0) return dir < 0 ? order[order.length - 1] : order[0];
  return order[Math.max(0, Math.min(order.length - 1, i + (dir < 0 ? -1 : 1)))];
}
/** The next footprint not yet placed after `after` (wrapping round), or null when every one is placed. */
export function nextUnplaced(order, placed, after = null) {
  const done = new Set(placed);
  const i = order.indexOf(after);
  for (let k = 1; k <= order.length; k++) {
    const no = order[(i + k + order.length) % order.length];
    if (!done.has(no)) return no;
  }
  return null;
}
/** The footprint under a card point (the smallest one, where two overlap), or null. */
export function footprintAt(layout, [X, Y]) {
  let best = null;
  for (const f of layout.footprints) {
    if (!inPoly(X, Y, f.poly)) continue;
    const a = Math.abs(signedArea(f.poly));
    if (!best || a < best.a) best = { no: f.no, a };
  }
  return best?.no ?? null;
}

/** Off square, in whole degrees (0 when square to the table). */
export const turnDeg = (f) => { const a = ((f.angleDeg % 90) + 90) % 90; return Math.round(Math.min(a, 90 - a)); };

/**
 * The bottom bar's words for the focused footprint (null: every piece).
 * -> { title, detail, lines: [{ pin: 1|2|null, text }] } ('3 of 16 · Large area'; '11.5" × 7" · rotated 34°'; the
 *    anchors in words, from the edges as the person sees them)
 */
export function focusWords(layout, focus, { near = null, units = 'in', placed = [] } = {}) {
  const N = layout.footprints.length, done = new Set(placed);
  const nDone = layout.footprints.filter(f => done.has(f.no)).length;
  const f = layout.footprints.find(x => x.no === focus);
  if (!f) return { title: `All ${N} pieces`, detail: `${nDone} of ${N} placed`, lines: [{ pin: null, text: 'Tap a piece on the table, or step through them with the arrows.' }] };
  const two = f.anchors.length > 1;
  return {
    title: `${f.no} of ${N} · ${f.label}`,
    detail: [f.size, f.axisAligned ? 'square to the table' : `rotated ${turnDeg(f)}°`, done.has(f.no) ? 'placed' : ''].filter(Boolean).join(' · '),
    lines: f.anchors.map((a, k) => ({ pin: two ? k + 1 : null, text: describeAt(a, near, units) })),
  };
}

/**
 * The top bar once the table is pinned. where: whereOnTable() of the ring (null: no table under it); over: the
 * footprint under the ring (or null). -> { big, msg }
 */
export function pinnedPrompt(layout, { where = null, over = null, focus = null, near = null, units = 'in' } = {}) {
  const big = !where ? 'Point at the table' : where.inside ? describeAt(where, near, units) : 'Off the table';
  const name = (no) => layout.footprints.find(f => f.no === no)?.label ?? 'Piece';
  let msg;
  if (over != null && over !== focus) msg = `Over ${over} · ${name(over)}: tap to focus it.`;
  else if (focus != null) msg = `Put ${focus} · ${name(focus)} in the blue outline, its walls where the ghosts stand.`;
  else msg = 'Tap a piece to focus it, or step through them below.';
  return { big, msg };
}

// ---------------------------------------------------------------------------------------------------------------
// Geometry (card inches)

function signedArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}

/**
 * A wall as a solid of its footprint polygon, h inches tall: its top and sides as triangles (no bottom: it stands on
 * the table), [X, h, Y] per vertex, every face wound outward (counter-clockwise seen from outside) and no vertex
 * shared, so flat normals come out right. -> Float32Array
 */
export function prismTris(poly, h) {
  let P = poly.map(p => [p[0], p[1]]);
  if (signedArea(P) < 0) P = P.reverse();
  const out = [];
  // top: armath.triangulate winds positively in (X, Y), which faces down in (X, h, Y): each triangle turned over
  const t = triangulate(P);
  for (let i = 0; i + 5 < t.length; i += 6) out.push(t[i], h, t[i + 1], t[i + 4], h, t[i + 5], t[i + 2], h, t[i + 3]);
  for (let i = 0; i < P.length; i++) {
    const [ax, ay] = P[i], [bx, by] = P[(i + 1) % P.length];
    out.push(ax, 0, ay, bx, h, by, bx, 0, by);
    out.push(ax, 0, ay, ax, h, ay, bx, h, by);
  }
  return new Float32Array(out);
}

/**
 * The measurements drawn on the table: the focused footprint's tapes, or with no focus and `all` every footprint's
 * (and the objectives' when they are shown); none otherwise. mapview.tapes() (one tape for identical ones) plus the
 * label's text in the units and where it sits along its line (a footprint's two points staggered, so their labels do
 * not sit side by side). -> [{ key, owners, axis, edge, d, from, to, sel, text, at: [X, Y], anchor: 0|1|null }]
 */
export function dims(layout, { focus = null, all = false, objectives = true, units = 'in' } = {}) {
  const f = focus != null ? layout.footprints.find(x => x.no === focus) : null;
  const measure = f ? 'selected' : all ? 'all' : 'none';
  const pts = f ? f.anchors.map(anchorPoint) : [];
  // (units: two pieces' tapes on one line are drawn as one only when they read the same in these units)
  return tapes(layout, { measure, objectives, selected: f ? f.no : null, units }).map(t => {
    const k = pts.findIndex(p => Math.hypot(p[0] - t.from[0], p[1] - t.from[1]) < 1e-6);
    const frac = pts.length > 1 && k >= 0 ? (k === 0 ? 0.4 : 0.6) : 0.5;
    return { ...t, text: fmtLen(t.d, units), at: [t.from[0] + (t.to[0] - t.from[0]) * frac, t.from[1] + (t.to[1] - t.from[1]) * frac], anchor: k >= 0 ? k : null };
  });
}

/** Where a footprint's number stands (card inches): mapview's badge spot (off an objective marker in the middle). */
export const numberSpot = (f, objectives) => badgeSpot(f, objectives, 1.1);

/** The card's edges: [X, Y] corners, clockwise from the top-left. */
export const CARD_CORNERS = [[0, 0], [CARD.w, 0], [CARD.w, CARD.h], [0, CARD.h]];

/**
 * The world height (metres) that shows `px` CSS px tall, for a sprite with sizeAttenuation off: p5 is the camera's
 * projectionMatrix.elements[5] and viewH the view's height in CSS px. (Perspective: the sprite's shader multiplies by
 * the depth, so the height on screen is p5 * height * viewH / 2 at any distance; orthographic: the same without it.)
 */
export const labelWorldHeight = (px, p5, viewH) => (p5 > 0 && viewH > 0 ? (2 * px) / (p5 * viewH) : 0);
