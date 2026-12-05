// The web apps' 45 official 11e layouts against the committed PDF-derived fixture
// (server/tools/data/terrain-11e-pdf-layouts.json, written by scripts/40kdc/rebuild-layouts-from-pdf.py from the
// Event Companion's layout cards; gen-calc-terrain.mjs applies it to build public/calc/terrain-11e.mjs).
// Checks: the bundled data IS the fixture's geometry; every layout is exactly 180-degree symmetric (areas, walls,
// objectives); every area is where the card draws it, to 0.3" plus what its provenance documents (a printed label
// that moves it, the twin it was averaged with, a turn to make it square, a contact kept); every wall / feature stands
// on its footprint where the card's art draws it (the art's outline recorded per feature from the PDF); every card's
// 28 pieces are there; pieces the card draws touching touch; and facts read off particular cards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { LAYOUTS } = await import(new URL('../public/calc/terrain-11e.mjs', import.meta.url).href);
const { SHAPES } = await import(new URL('../public/terrain/layout.mjs', import.meta.url).href);
const SHAPE_AREA = Object.fromEntries(Object.entries(SHAPES).map(([k, v]) => [k, Math.abs(v.poly.reduce((t, a, i) => { const b = v.poly[(i + 1) % v.poly.length]; return t + a[0] * b[1] - a[1] * b[0]; }, 0)) / 2]));
const FIX = JSON.parse(readFileSync(new URL('../tools/data/terrain-11e-pdf-layouts.json', import.meta.url), 'utf8'));
const W = 44, H = 60;
const r180 = ([x, y]) => [W - x, H - y];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const kindOf = (id) => id.replace(/-\d+$/, '');
/** The worst vertex distance between two polygons of the same vertices in either order and any start (cyclic). */
const polyGap = (P, Q) => {
  if (P.length !== Q.length) return Infinity;
  const n = P.length;
  let best = Infinity;
  for (const R of [Q, [...Q].reverse()]) for (let s = 0; s < n; s++) best = Math.min(best, Math.max(...P.map((p, i) => dist(p, R[(i + s) % n]))));
  return best;
};
const centroid = (poly) => {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [x0, y0] = poly[j], [x1, y1] = poly[i], f = x0 * y1 - x1 * y0;
    a += f; cx += (x0 + x1) * f; cy += (y0 + y1) * f;
  }
  return [cx / (3 * a), cy / (3 * a)];
};
const byId = (L) => Object.fromEntries(L.pieces.map(p => [p.id, p]));
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const segPoint = (p, a, b) => {
  const d = sub(b, a), L = dot(d, d), t = L ? Math.max(0, Math.min(1, dot(sub(p, a), d) / L)) : 0;
  return dist(p, [a[0] + d[0] * t, a[1] + d[1] * t]);
};
const edges = (P) => P.map((p, i) => [p, P[(i + 1) % P.length]]);
/** Separating-axis overlap depth of two convex polygons (0 when apart or touching). */
const satDepth = (P, Q) => {
  let d = Infinity;
  for (const R of [P, Q]) for (const [a, b] of edges(R)) {
    const l = dist(a, b);
    if (l < 1e-12) continue;
    const n = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
    const sp = P.map(v => dot(v, n)), sq = Q.map(v => dot(v, n));
    const o = Math.min(Math.max(...sp), Math.max(...sq)) - Math.max(Math.min(...sp), Math.min(...sq));
    if (o <= 0) return 0;
    d = Math.min(d, o);
  }
  return d;
};
/** Gap between two convex polygons: > 0 apart, < 0 the depth they overlap. */
const gapOf = (P, Q) => {
  const depth = satDepth(P, Q);
  if (depth > 1e-9) return -depth;
  let g = Infinity;
  for (const [X, Y] of [[P, Q], [Q, P]]) for (const v of X) for (const [a, b] of edges(Y)) g = Math.min(g, segPoint(v, a, b));
  return g;
};
/** The rigid motion (least squares, same vertex order) taking polygon A onto polygon B, as a function on points. */
const rigid = (Ap, Bp) => {
  const ca = centroid(Ap), cb = centroid(Bp);
  let sc = 0, sd = 0;
  Ap.forEach((p, i) => { const a = sub(p, ca), b = sub(Bp[i], cb); sc += a[0] * b[1] - a[1] * b[0]; sd += dot(a, b); });
  const th = Math.atan2(sc, sd), c = Math.cos(th), s = Math.sin(th);
  return ([x, y]) => { const v = [x - ca[0], y - ca[1]]; return [cb[0] + c * v[0] - s * v[1], cb[1] + s * v[0] + c * v[1]]; };
};
const inPoly = ([x, y], P) => {
  let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, yi] = P[i], [xj, yj] = P[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
};
/** How far a point is outside a polygon (0 inside). */
const outside = (v, P) => (inPoly(v, P) ? 0 : Math.min(...edges(P).map(([a, b]) => segPoint(v, a, b))));
/** A piece's class: a ruin and its mirror image (left / right) are one piece. */
const pieceClass = (id) => kindOf(id).replace(/-(left|right)$/, '');
const layout = (id) => LAYOUTS.find(l => l.id === id);

test('the fixture covers the 45 cards once each, pages 9 to 53, with provenance for every area', () => {
  const ids = Object.keys(FIX.layouts);
  assert.equal(ids.length, 45);
  assert.equal(LAYOUTS.length, 45);
  assert.deepEqual([...ids].sort(), LAYOUTS.map(l => l.id).sort());
  const pages = ids.map(id => FIX.layouts[id].page).sort((a, b) => a - b);
  assert.deepEqual(pages, Array.from({ length: 45 }, (_, i) => i + 9));
  assert.match(FIX.source.pdf ?? JSON.stringify(FIX.source), /Event Companion|ec12|\.pdf/i);
  for (const id of ids) {
    const F = FIX.layouts[id];
    assert.ok(/ vs /.test(F.card) && /[ABC]$/.test(F.card), `${id}: ${F.card}`);
    for (const p of layout(id).pieces.filter(q => q.cls === 'area')) {
      assert.ok(F.provenance[p.id]?.outline, `${id} ${p.id}: fitted to the card's own outline`);
      assert.ok(F.provenance[p.id].pdf_fit_poly?.length === p.poly.length, `${id} ${p.id}: the drawn outline recorded`);
    }
  }
});

test('terrain-11e.mjs is the fixture\'s geometry: every polygon, changed parent and link, added area and objective', () => {
  for (const L of LAYOUTS) {
    const F = FIX.layouts[L.id], P = byId(L);
    for (const [pid, fp] of Object.entries(F.pieces)) {
      assert.ok(P[pid], `${L.id}: ${pid} in the bundle`);
      assert.deepEqual(P[pid].poly, fp.poly, `${L.id} ${pid}: polygon`);
      if ('parent' in fp) assert.equal(P[pid].parent, fp.parent, `${L.id} ${pid}: parent`);
      if ('link' in fp) assert.equal(P[pid].link ?? null, fp.link, `${L.id} ${pid}: link`);
    }
    for (const a of F.added) assert.deepEqual(P[a.id], a, `${L.id}: added ${a.id}`);
    for (const r of F.removed ?? []) {
      assert.equal(P[r.id], undefined, `${L.id}: ${r.id} removed (${r.why})`);
      assert.ok(P[r.replaced_by] && pieceClass(r.replaced_by) !== pieceClass(r.id), `${L.id}: ${r.id} replaced by another piece, ${r.replaced_by}`);
    }
    // every piece of the bundle comes from the fixture (nothing left over from the game data unmeasured)
    for (const p of L.pieces) assert.ok(F.pieces[p.id] || F.added.some(a => a.id === p.id), `${L.id}: ${p.id} measured`);
    assert.deepEqual(L.objectives, F.objectives, `${L.id}: objectives`);
    for (const o of L.objectives) for (const h of o.host ?? []) assert.equal(P[h]?.cls, 'area', `${L.id} ${o.id}: hosted by an area`);
  }
});

test('every layout is exactly 180-degree symmetric: areas, walls and objectives (to 0.02")', () => {
  for (const L of LAYOUTS) {
    for (const p of L.pieces) {
      const Q = p.poly.map(r180);
      // its twin: the same kind of piece (a wall drawn with the other hand's art keeps its id: any wall of that family)
      const fam = (id) => kindOf(id).replace(/-(left|right)$/, '');
      const twins = L.pieces.filter(q => q.cls === p.cls && fam(q.id) === fam(p.id));
      const gap = Math.min(...twins.map(q => polyGap(Q, q.poly)));
      assert.ok(gap <= 0.02, `${L.id} ${p.id}: turned 180 degrees it is ${gap.toFixed(3)}" from any ${kindOf(p.id)}`);
    }
    for (const o of L.objectives) {
      const T = r180([o.x, o.y]);
      const gap = Math.min(...L.objectives.filter(q => q.role === o.role).map(q => dist(T, [q.x, q.y])));
      assert.ok(gap <= 0.02, `${L.id} ${o.id}: turned 180 degrees it is ${gap.toFixed(3)}" from any ${o.role} objective`);
    }
  }
});

test('every area is where the card draws it: 0.3" plus what its provenance documents', () => {
  let worst = 0, n = 0;
  for (const L of LAYOUTS) {
    const F = FIX.layouts[L.id];
    for (const p of L.pieces.filter(q => q.cls === 'area' && F.provenance[q.id]?.pdf_fit_poly)) {
      const pv = F.provenance[p.id];
      const shift = pv.label_shift ? Math.hypot(...pv.label_shift) : 0;
      const turn = pv.label_turn_deg ? (Math.abs(pv.label_turn_deg) * Math.PI / 180) * 7 : 0; // (a corner up to 7" from the centre)
      const square = pv.squared_deg ? (Math.abs(pv.squared_deg) * Math.PI / 180) * 7 : 0;
      const contact = pv.contact_shift ? Math.hypot(...pv.contact_shift) : 0;
      const allowed = 0.3 + shift + contact + (pv.twin_gap_in ?? 0) + turn + square + Math.max(0, (pv.outline?.fit_max ?? 0) - 0.1);
      const gap = polyGap(p.poly, pv.pdf_fit_poly);
      n++;
      worst = Math.max(worst, gap - allowed);
      assert.ok(gap <= allowed, `${L.id} ${p.id}: ${gap.toFixed(2)}" from the drawn outline (allowed ${allowed.toFixed(2)}")`);
    }
  }
  assert.ok(n >= 700, `${n} areas checked`);
});

test('every card carries the same 28 pieces (a ruin and its mirror image are one piece)', () => {
  const want = { barricade: 4, catwalk: 2, 'corner-ruin': 4, 'corner-ruin-balanced': 4, 'corner-short': 6, 'corner-tiny': 2, gantry: 2, generator: 2, pipe: 2 };
  for (const L of LAYOUTS) {
    const got = {};
    for (const p of L.pieces.filter(q => q.cls !== 'area')) got[pieceClass(p.id)] = (got[pieceClass(p.id)] ?? 0) + 1;
    assert.deepEqual(got, want, `${L.id}: ${JSON.stringify(got)}`);
  }
});

test('every wall and feature stands on its footprint where the card\'s art draws it (to 0.3" plus half its twin gap)', () => {
  let n = 0, kept = [];
  for (const L of LAYOUTS) {
    const F = FIX.layouts[L.id], P = byId(L);
    for (const f of L.pieces.filter(q => q.cls !== 'area')) {
      const pv = F.provenance[f.id] ?? {};
      const art = pv.placed_from_art;
      if (!art) {
        // the documented exceptions: no art on the card (pages 29 and 32 draw no catwalk image), or art no other card
        // uses (page 29's two short-corner images): the piece keeps the data's place on its footprint
        assert.ok(pv.no_card_art || pv.art_not_calibrated, `${L.id} ${f.id}: not placed from the card's art and no reason recorded`);
        kept.push(`${L.id} ${f.id}`);
        continue;
      }
      const host = P[f.parent];
      assert.equal(host?.cls, 'area', `${L.id} ${f.id}: parented to an area`);
      const drawn = F.provenance[f.parent]?.drawn_poly;
      assert.equal(drawn?.length, host.poly.length, `${L.id} ${f.parent}: its drawn outline recorded`);
      // where the art puts it on the card, moved with its footprint from where the card draws that to where it is
      const T = rigid(drawn, host.poly);
      const want = art.art_poly.map(T);
      // a twin the card draws turned the other way (page 43's barricades: both pairs' prongs toward the same edge) is
      // its twin's exact 180-degree turn: its place, not its turn, is the art's
      const turned = pv.twin_turn_differs && pv.twin_turn_differs.kept_turn_of !== f.id;
      const gap = turned ? dist(centroid(want), centroid(f.poly)) : polyGap(want, f.poly);
      const allowed = 0.3 + (pv.twin_gap_in ?? 0) / 2 + (pv.slid_onto_area ? Math.hypot(...pv.slid_onto_area) : 0);
      assert.ok(gap <= allowed, `${L.id} ${f.id}: ${gap.toFixed(2)}" from its card art (image ${art.image_xref} at ${art.image_centre}; allowed ${allowed.toFixed(2)})`);
      n++;
    }
    // every feature keeps its piece's shape: its area is the piece's (a twin average must not fold it flat)
    const area = (P) => Math.abs(P.reduce((t, a, i) => { const b = P[(i + 1) % P.length]; return t + a[0] * b[1] - a[1] * b[0]; }, 0)) / 2;
    for (const f of L.pieces.filter(q => q.cls !== 'area')) {
      const want = SHAPE_AREA[kindOf(f.id)];
      if (want) assert.ok(Math.abs(area(f.poly) - want) <= 0.03 * want, `${L.id} ${f.id}: area ${area(f.poly).toFixed(2)} sq in, the piece's is ${want.toFixed(2)}`);
    }
    // and it stands on the terrain (review G7): no corner off the areas, but a catwalk's designed 0.5" overhang
    const areas = L.pieces.filter(q => q.cls === 'area');
    for (const f of L.pieces.filter(q => q.cls !== 'area')) {
      const off = Math.max(...f.poly.map(v => Math.min(...areas.map(a => outside(v, a.poly)))));
      const max = kindOf(f.id) === 'catwalk' ? 0.65 : 0.02;
      assert.ok(off <= max, `${L.id} ${f.id}: a corner ${off.toFixed(2)}" off the terrain areas (allowed ${max})`);
    }
  }
  assert.ok(n >= 1250, `${n} features checked against the art`);
  assert.ok(kept.length <= 8, `kept the data's place: ${kept.join(', ')}`);
});

test('pieces the card draws touching touch; pieces it draws apart do not overlap', () => {
  let n = 0;
  for (const L of LAYOUTS) {
    const F = FIX.layouts[L.id], P = byId(L);
    for (const [a, pv] of Object.entries(F.provenance)) {
      for (const [b, drawnGap] of Object.entries(pv.drawn_contacts ?? {})) {
        if (a > b || !P[a] || !P[b]) continue;
        const g = gapOf(P[a].poly, P[b].poly);
        n++;
        // within 0.1" of the drawing (the card's line width and its own asymmetry: twins are averaged)
        assert.ok(Math.abs(g - drawnGap) <= 0.1, `${L.id} ${a}~${b}: drawn ${drawnGap.toFixed(2)}" apart, ${g.toFixed(3)}" in the data`);
      }
    }
    const areas = L.pieces.filter(q => q.cls === 'area');
    for (let i = 0; i < areas.length; i++) for (let j = i + 1; j < areas.length; j++) {
      const d = satDepth(areas[i].poly, areas[j].poly);
      assert.ok(d <= 0.1, `${L.id} ${areas[i].id} and ${areas[j].id} overlap ${d.toFixed(2)}" deep`);
    }
  }
  assert.ok(n >= 60, `${n} drawn contacts checked`);
});

test('facts read off the cards', () => {
  // p10, TAKE AND HOLD vs TAKE AND HOLD B: the two centre mediums are one area (the centre objective's), linked
  const m2 = layout('take_and_hold_mirror_2'), P10 = byId(m2);
  assert.equal(FIX.layouts.take_and_hold_mirror_2.page, 10);
  assert.equal(P10['area-medium-3'].link, 'Center');
  assert.equal(P10['area-medium-4'].link, 'Center');
  const centre = m2.objectives.find(o => o.role === 'central');
  assert.deepEqual([...centre.host].sort(), ['area-medium-3', 'area-medium-4']);
  // and its two trapezoids, drawn 13.8" apart, are no longer linked into one area
  assert.equal(P10['area-trapezoid-13'].link ?? null, null);
  // the card draws a balanced ruin (AB art) at each trapezoid's sharp corner, the tiny corner at the top
  const near = (P, cls, at, r, parent) => Object.values(P).filter(f => f.cls !== 'area' && pieceClass(f.id) === cls
    && (!parent || f.parent === parent) && dist(centroid(f.poly), at) < r);
  assert.equal(near(P10, 'corner-ruin-balanced', [22.9, 41.4], 1.2, 'area-trapezoid-13').length, 1, 'p10 balanced ruin on the trapezoid');
  assert.ok(dist(centroid(P10['corner-tiny-15'].poly), [28.7, 34.3]) < 1.0, 'p10 tiny corner');
  // ... and its gold short corners on the far corner of large-29/30 (art at 34.5, 33.7), not 3.5" away (review F4)
  assert.equal(near(P10, 'corner-short', [34.5, 33.7], 1.0, 'area-large-29').length, 1, 'p10 short corner on its art');

  // walls the review found on the wrong piece, corner or side (F1, F3, F4): each now where the card's art is
  const P11 = byId(layout('take_and_hold_mirror_3'));
  assert.equal(near(P11, 'corner-ruin', [8.42, 49.96], 1.5, 'area-large-21').length, 1, 'p11: the GH ruin on large-21');
  assert.equal(near(P11, 'corner-short', [29.1, 51.81], 1.0, 'area-large-43').length, 1, 'p11: the gold short corner on large-43');
  assert.equal(Object.values(P11).filter(f => f.parent === 'area-large-43' && pieceClass(f.id) === 'corner-ruin').length, 0, 'p11: no long ruin on large-43');
  const P13 = byId(layout('take_and_hold_vs_purge_the_foe_2'));
  assert.equal(near(P13, 'corner-short', [33.37, 53.33], 1.0, 'area-large-17').length, 1, 'p13: the short corner on its art');
  const P15 = byId(layout('take_and_hold_vs_disruption_1'));
  assert.ok(dist(centroid(P15['corner-ruin-balanced-right-31'].poly), [9.14, 12.79]) < 2.0, 'p15: the CD ruin on the right of large-30, where its art is');
  assert.ok(dist(centroid(P15['corner-ruin-balanced-right-31'].poly), [5.63, 14.58]) > 3.0, 'p15: not on the left side');
  const P22 = byId(layout('take_and_hold_vs_priority_assets_2'));
  for (const g of ['generator-25', 'generator-26']) assert.ok(['area-medium-11', 'area-medium-12'].includes(P22[g].parent), `p22 ${g} on medium-11/12`);
  for (const k of [13, 14, 15, 16]) assert.ok(['area-medium-23', 'area-medium-24'].includes(P22[`corner-short-${k}`].parent), `p22 corner-short-${k} on medium-23/24`);
  const P49 = byId(layout('priority_assets_vs_reconnaissance_2'));
  assert.equal(near(P49, 'corner-tiny', [17.43, 33.87], 1.0, 'area-trapezoid-3').length, 1, 'p49: the tiny corner on its art');
  // the three cards whose data lacked 4 walls (F2) now carry them where the art is
  for (const [id, art] of [['take_and_hold_vs_disruption_2', [[36.47, 10.99], [7.36, 49.35]]], ['take_and_hold_vs_priority_assets_2', [[4.78, 37.69], [39.15, 22.52], [6.45, 31.35], [37.57, 28.65]]],
    ['disruption_vs_purge_the_foe_3', [[10.06, 12.95], [34.01, 47.02], [10.77, 6.76], [33.19, 53.33]]]]) {
    const added = FIX.layouts[id].added.filter(a => a.cls !== 'area');
    assert.equal(added.length, 4, `${id}: 4 walls added`);
    for (const at of art) assert.ok(added.some(a => dist(centroid(a.poly), at) < 2.0), `${id}: a wall added at the art at ${at}`);
  }

  // pieces drawn touching (review G1, G2): p36's centre trapezoids touch and the centre objective is on them
  const L36 = layout('disruption_vs_disruption_1'), P36 = byId(L36);
  assert.ok(gapOf(P36['area-trapezoid-7'].poly, P36['area-trapezoid-8'].poly) <= 0.06, 'p36 centre trapezoids touch');
  const oc = L36.objectives.find(o => o.id === 'obj_center');
  assert.ok(oc.host.some(h => satDepth(P36[h].poly, [[oc.x - 0.05, oc.y - 0.05], [oc.x + 0.05, oc.y - 0.05], [oc.x + 0.05, oc.y + 0.05], [oc.x - 0.05, oc.y + 0.05]]) > 0), 'p36 centre objective on its hosts');
  const P29 = byId(layout('disruption_vs_purge_the_foe_3'));
  assert.ok(gapOf(P29['area-medium-31'].poly, P29['area-short-line-37'].poly) <= 0.1, 'p29 medium-31 touches short-line-37');
  const P33 = byId(layout('purge_the_foe_vs_priority_assets_1'));
  assert.ok(gapOf(P33['area-medium-9'].poly, P33['area-short-line-15'].poly) <= 0.1, 'p33 medium-9 touches short-line-15');
  // printed labels a neighbour used to hold back (review G3, G4) now hold: the neighbour moves with the piece
  const lab = (id, pid, text, from) => FIX.layouts[id].provenance[pid].labels.find(l => l.label === text && l.from === from);
  assert.ok(Math.abs(lab('purge_the_foe_vs_reconnaissance_2', 'area-medium-27', '18"', 'board edge y=0').data - 18) <= 0.05, 'p31 18" holds');
  // p16's short-line-39 carries two labels (17" and 9") that its drawn angle cannot both meet exactly (the turn is held
  // to 1.5 deg): both now hold to 0.1" (the 9" was 0.29" off, held back by its neighbour), the rest is in label_not_met
  assert.ok(Math.abs(lab('take_and_hold_vs_disruption_2', 'area-short-line-39', '9"', 'board edge y=60').data - 9) <= 0.1 + 1e-9, 'p16 9" holds');
  assert.ok(Math.abs(lab('take_and_hold_vs_disruption_2', 'area-short-line-39', '17"', 'board edge x=0').data - 17) <= 0.1 + 1e-9, 'p16 17" holds');

  // p39, DISRUPTION vs RECONNAISSANCE A: 16 areas; its two catwalks stand on short-line areas the game data lacks
  const dr = layout('disruption_vs_reconnaissance_1'), P39 = byId(dr);
  assert.equal(FIX.layouts.disruption_vs_reconnaissance_1.page, 39);
  assert.equal(dr.pieces.filter(p => p.cls === 'area').length, 16);
  assert.deepEqual(FIX.layouts.disruption_vs_reconnaissance_1.added.map(a => a.id).sort(), ['area-short-line-43', 'area-short-line-44']);
  const cat = dr.pieces.filter(p => kindOf(p.id) === 'catwalk');
  assert.ok(cat.length >= 2);
  for (const c of cat) assert.equal(P39[c.parent]?.cls, 'area', `${c.id} parented to an area`);
  for (const id of ['area-short-line-43', 'area-short-line-44']) assert.ok(cat.some(c => c.parent === id), `${id} carries a catwalk`);

  // p27, DISRUPTION vs PURGE THE FOE A: the trapezoid's straight edge ends at the 27"/36" guide point (the mirror
  // image of the game data's piece: the old data put its corners elsewhere)
  const P27 = byId(layout('disruption_vs_purge_the_foe_1'));
  assert.ok(Object.values(P27).some(p => kindOf(p.id) === 'area-trapezoid' && p.poly.some(v => dist(v, [27, 36]) < 0.3)), 'a trapezoid corner at (27, 36)');
  assert.ok(FIX.layouts.disruption_vs_purge_the_foe_1.provenance['area-trapezoid-2'].mirrored, 'drawn as the mirror image');

  // p44, DISRUPTION vs PRIORITY ASSETS C: the card shows one expansion icon; the other is its 180-degree twin
  const p44 = layout('disruption_vs_priority_assets_3');
  const exp = p44.objectives.filter(o => o.role === 'expansion');
  assert.equal(exp.length, 2);
  assert.ok(dist(r180([exp[0].x, exp[0].y]), [exp[1].x, exp[1].y]) < 0.02);
  assert.ok(FIX.layouts.disruption_vs_priority_assets_3.notes.some(n => /no icon/.test(n)));

  // the printed label beats the drawing: p46's 15" (drawn 16.01") is held exactly
  const pv46 = FIX.layouts.reconnaissance_vs_reconnaissance_2.provenance['area-trapezoid-4'];
  assert.ok(pv46.labels.some(l => l.label === '15"' && Math.abs(l.data - 15) < 0.02 && Math.abs(l.drawn - 16.01) < 0.02));
});
