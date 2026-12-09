// Terrain Setup (public/terrain/layout.mjs): the layout card (the Event Companion page: portrait, 44" x 60") in card
// inches, the footprints, and the measurement model — proved by re-placing every footprint of all 45 layouts from its
// anchors alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const T = await import(new URL('../public/terrain/layout.mjs', import.meta.url).href);
const { LAYOUTS, DEPLOYMENTS, MATCHUPS } = await import(new URL('../public/calc/terrain-11e.mjs', import.meta.url).href);
const { inPoly } = await import(new URL('../public/calc/board.mjs', import.meta.url).href);

const ALL = LAYOUTS.map(l => T.cardLayout(l.id));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const rot180 = ([X, Y]) => [44 - X, 60 - Y];
const area = (p) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
/** worst vertex distance between two polygons as point sets */
const polyGap = (A, B) => {
  if (A.length !== B.length) return Infinity;
  const one = (P, Q) => Math.max(...P.map(p => Math.min(...Q.map(q => dist(p, q)))));
  return Math.max(one(A, B), one(B, A));
};
const segDist = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
};
const outside = (p, poly) => (inPoly(p[0], p[1], poly) ? 0 : Math.min(...poly.map((a, i) => segDist(p, a, poly[(i + 1) % poly.length]))));
const edges = (p) => p.map((a, i) => dist(a, p[(i + 1) % p.length]));

test('card frame: the Event Companion page, portrait 44" x 60", is the game\'s frame (Hammer and Anvil on the short edges, Dawn of War on the long ones)', () => {
  assert.deepEqual(T.CARD, { w: 44, h: 60 });
  // the page frame is the game's board frame: corners on corners, the centre on the centre, nothing turned or mirrored
  for (const p of [[0, 0], [44, 0], [44, 60], [0, 60], [22, 30], [3.25, 51.5]]) {
    assert.deepEqual(T.toCard(p), p);
    assert.notEqual(T.toCard(p), p, 'a new array: callers may change it');
  }
  const tri = [[1, 1], [10, 2], [4, 9]];
  assert.ok(Math.abs(area(tri.map(T.toCard)) - area(tri)) < 1e-9, 'signed areas keep their sign');
  const span = (poly, i) => [Math.min(...poly.map(p => p[i])), Math.max(...poly.map(p => p[i]))];
  // the evidence (Event Companion v1.2, page 9, take_and_hold_mirror_1): every layout page draws the board 340 x 462 pt
  // (44" wide, 60" tall), and area-large-14's outline measures x 13.97..21.02", y 5.88..17.52" from its top-left corner
  const big = T.cardLayout('take_and_hold_mirror_1').footprints.find(f => f.id === 'area-large-14');
  const pdf = [[13.97, 21.02], [5.88, 17.52]];
  for (const i of [0, 1]) span(big.poly, i).forEach((v, k) => assert.ok(Math.abs(v - pdf[i][k]) < 0.2, `${'xy'[i]} ${v} vs the page's ${pdf[i][k]}`));
  // (Event Companion v1.4 redrew take_and_hold_vs_disruption_3 with Sweeping Engagement: take_and_hold_vs_disruption_1
  // is Hammer and Anvil now; take_and_hold_mirror_2 became Search and Destroy, take_and_hold_mirror_3 is Dawn of War)
  const ha = T.cardLayout('take_and_hold_vs_disruption_1');
  assert.equal(ha.deployment.id, 'hammer_anvil');
  const [h1, h2] = [1, 2].map(n => ha.zones.find(z => z.player === n).poly);
  assert.deepEqual([span(h1, 0), span(h1, 1)], [[0, 44], [0, 18]], 'player 1: the top short edge');
  assert.deepEqual([span(h2, 0), span(h2, 1)], [[0, 44], [42, 60]], 'player 2: the bottom short edge');
  const dw = T.cardLayout('take_and_hold_mirror_3');
  assert.equal(dw.deployment.id, 'dawn_of_war');
  const [d1, d2] = [1, 2].map(n => dw.zones.find(z => z.player === n).poly);
  assert.deepEqual([span(d1, 0), span(d1, 1)], [[32, 44], [0, 60]], 'player 1: the right long edge');
  assert.deepEqual([span(d2, 0), span(d2, 1)], [[0, 12], [0, 60]], 'player 2: the left long edge');
});

test('layoutOptions: the three layouts of a pairing in either order, missions following the order', () => {
  const ab = T.layoutOptions('take-and-hold', 'disruption'), ba = T.layoutOptions('disruption', 'take-and-hold');
  assert.deepEqual(ab.map(o => [o.letter, o.variant, o.id]), [['A', 1, 'take_and_hold_vs_disruption_1'], ['B', 2, 'take_and_hold_vs_disruption_2'], ['C', 3, 'take_and_hold_vs_disruption_3']]);
  assert.deepEqual(ba.map(o => o.id), ab.map(o => o.id));
  // (as the Event Companion v1.4 draws them: v1.2 had Sweeping Engagement for A and Hammer and Anvil for C)
  assert.deepEqual(ab.map(o => o.deployment), [{ id: 'hammer_anvil', name: 'Hammer and Anvil' }, { id: 'crucible_of_battle', name: 'Crucible of Battle' }, { id: 'sweeping_engagement', name: 'Sweeping Engagement' }]);
  const mine = (a, b) => MATCHUPS.find(m => m.mine === a && m.theirs === b).mission;
  assert.deepEqual(ab[0].missions, { A: mine('take-and-hold', 'disruption'), B: mine('disruption', 'take-and-hold') });
  assert.deepEqual(ba[0].missions, { A: ab[0].missions.B, B: ab[0].missions.A });
  // every pairing (15, mirrors included) has its 3 layouts; together all 45
  const ids = new Set();
  const D = T.DISPOSITIONS.map(d => d.id);
  for (const [i, a] of D.entries()) for (const b of D.slice(i)) {
    const o = T.layoutOptions(a, b);
    assert.deepEqual(o.map(x => x.letter), ['A', 'B', 'C'], `${a} v ${b}`);
    for (const x of o) { ids.add(x.id); assert.ok(DEPLOYMENTS[x.deployment.id] && x.deployment.name, x.id); assert.ok(x.missions.A && x.missions.B, x.id); }
  }
  assert.equal(ids.size, 45);
  assert.deepEqual(T.layoutOptions('nope', 'disruption'), []);
  assert.equal(T.cardLayout('nope'), null);
});

test('every layout: 16 numbered footprints, every other piece a feature of exactly one of them', () => {
  assert.equal(ALL.length, 45);
  for (const c of ALL) {
    const L = LAYOUTS.find(l => l.id === c.id);
    assert.ok(c.footprints.length >= 16 && c.footprints.length <= 18, c.id);
    assert.equal(c.footprints.length, 16, `${c.id}: the data has 16 per layout`);
    assert.deepEqual(c.footprints.map(f => f.no), c.footprints.map((_, i) => i + 1), c.id);
    const seen = new Map();
    for (const f of c.footprints) {
      assert.ok(T.SHAPES[f.kind], `${c.id} ${f.id}: a known kind`);
      assert.equal(f.label, T.SHAPES[f.kind].label);
      assert.ok(f.size.includes('"'), f.size);
      for (const x of f.features) {
        assert.ok(!seen.has(x.id), `${c.id}: ${x.id} listed twice`);
        seen.set(x.id, f.no);
        assert.ok(x.label && x.poly.length >= 4 && x.heightIn > 0 && ['dense', 'light'].includes(x.category), `${c.id} ${x.id}`);
      }
    }
    // the data's pieces, all accounted for: footprints + features
    const ids = new Set([...c.footprints.map(f => f.id), ...seen.keys()]);
    assert.equal(ids.size, L.pieces.length, c.id);
    for (const p of L.pieces) assert.ok(ids.has(p.id), `${c.id}: ${p.id}`);
    // every terrain area is a footprint
    for (const p of L.pieces.filter(p => p.cls === 'area')) assert.ok(c.footprints.some(f => f.id === p.id), `${c.id}: ${p.id}`);
  }
  // (take_and_hold_vs_reconnaissance_3's free-standing corner-short-19, the case this used to pin, went with the card's
  // v1.4 redraw: every wall of every layout now has a parent area)
  // disruption_vs_reconnaissance_1: the game data has two catwalks standing free (footprints of their own); the Event
  // Companion draws a short line area under each, so they are that area's features (the web data adds the areas)
  const dr = T.cardLayout('disruption_vs_reconnaissance_1');
  assert.deepEqual(dr.footprints.filter(f => f.cls === 'feature'), []);
  for (const id of ['area-short-line-43', 'area-short-line-44']) {
    const f = dr.footprints.find(g => g.id === id);
    assert.deepEqual([f.kind, f.features.map(x => x.kind)], ['short-line', ['catwalk']], id);
  }
});

test('features are listed under the footprint they stand on, not under the data\'s parent link (50 point elsewhere)', () => {
  for (const c of ALL) {
    for (const f of c.footprints) for (const x of f.features) {
      // near its footprint: the wrong links put walls up to 41" away
      const off = Math.max(...x.poly.map(p => outside(p, f.poly)));
      assert.ok(off < 3.5, `${c.id}: ${x.id} is ${off.toFixed(2)}" off footprint ${f.no}`);
      // and at most FEATURE_OVERHANG off every footprint (catwalks overhang their short line by 0.5")
      const loose = Math.max(...x.poly.map(p => Math.min(...c.footprints.map(g => outside(p, g.poly)))));
      assert.ok(loose <= T.FEATURE_OVERHANG, `${c.id}: ${x.id} ${loose}`);
    }
  }
  // take_and_hold_mirror_1: the data puts corner-short-9 under area-medium-7, 40" from where it stands
  const m1 = T.cardLayout('take_and_hold_mirror_1');
  const holder = m1.footprints.find(f => f.features.some(x => x.id === 'corner-short-9'));
  assert.equal(holder.id, 'area-medium-8');
  const wall = holder.features.find(x => x.id === 'corner-short-9');
  assert.ok(wall.poly.every(p => outside(p, holder.poly) < 0.01));
  // categories and heights follow the features found on a footprint: these two large areas carry ruin walls
  const t1 = T.cardLayout('take_and_hold_vs_reconnaissance_1');
  for (const id of ['area-large-7', 'area-large-8']) {
    const f = t1.footprints.find(g => g.id === id);
    assert.deepEqual([f.category, f.heightIn, f.traits], ['dense', 5, ['obscuring', 'difficult_ground']], id);
    assert.ok(f.features.some(x => x.kind === 'corner-ruin-balanced-right'), id);
  }
  for (const c of ALL) for (const f of c.footprints.filter(g => g.cls === 'area')) {
    if (!f.features.length) assert.deepEqual([f.category, f.heightIn], ['exposed', 0], `${c.id} #${f.no}`);
    else assert.equal(f.heightIn, Math.max(...f.features.map(x => x.heightIn)), `${c.id} #${f.no}`);
  }
});

test('handed features are named by the outline drawn, not by the data\'s id (F7): the same shape, the same name', () => {
  // a proper (unmirrored) rigid fit, worked out here apart from the module: worst vertex distance, inches
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const properFit = (poly, tpl) => {
    const n = poly.length; let best = Infinity;
    if (tpl.length !== n) return best;
    for (const dir of [1, -1]) for (let s = 0; s < n; s++) {
      const map = poly.map((_, j) => (((dir * (j - s)) % n) + n) % n);
      const cT = [0, 0], cP = [0, 0];
      for (let j = 0; j < n; j++) for (const k of [0, 1]) { cT[k] += tpl[map[j]][k] / n; cP[k] += poly[j][k] / n; }
      let C = 0, S = 0;
      for (let j = 0; j < n; j++) { const a = sub(tpl[map[j]], cT), b = sub(poly[j], cP); C += a[0] * b[0] + a[1] * b[1]; S += a[0] * b[1] - a[1] * b[0]; }
      const r = Math.atan2(S, C), c = Math.cos(r), si = Math.sin(r);
      let err = 0;
      for (let j = 0; j < n; j++) { const a = sub(tpl[map[j]], cT); err = Math.max(err, dist([cP[0] + a[0] * c - a[1] * si, cP[1] + a[0] * si + a[1] * c], poly[j])); }
      best = Math.min(best, err);
    }
    return best;
  };
  const handed = ['corner-ruin-left', 'corner-ruin-right', 'corner-ruin-balanced-left', 'corner-ruin-balanced-right'];
  const count = {}; let renamed = 0;
  for (const c of ALL) for (const f of c.footprints) for (const w of f.features) {
    if (!handed.includes(w.kind)) { assert.equal(w.drawn, w.kind, w.id); continue; }
    assert.equal(w.label, T.SHAPES[w.drawn].label, `${c.id} ${w.id}`);
    assert.ok(properFit(w.poly, T.SHAPES[w.drawn].poly) < 0.05, `${c.id} ${w.id}: drawn as ${w.drawn}`);
    count[w.drawn] = (count[w.drawn] ?? 0) + 1;
    if (w.drawn !== w.kind) renamed++;
  }
  // since the rebuild from the Event Companion's cards (2026-12-05) every ruin takes the outline its card art is drawn
  // with: EF and GH art, on every card, give 90 left and 90 right corners; the AB and CD art both give the right-hand
  // balanced outline (as most of the game data had it), but page 39 (disruption_vs_reconnaissance_1), the one card
  // that draws its two AB ruins mirrored, gives the left. So 88 balanced-left ids are drawn as the right-hand outline
  assert.deepEqual(count, { 'corner-ruin-left': 90, 'corner-ruin-right': 90, 'corner-ruin-balanced-left': 2, 'corner-ruin-balanced-right': 178 });
  // (88 until the Event Companion v1.4's Take and Hold cards, 2026-12-09: their pieces are named by the outline drawn,
  // so the 20 renamed balanced ruins of those 10 cards went with them; their balanced ruins are right-handed too)
  assert.equal(renamed, 68);
  const m1 = T.cardLayout('take_and_hold_mirror_1').footprints.flatMap(f => f.features).find(w => w.id === 'corner-ruin-balanced-left-46');
  assert.equal(m1.label, 'Ruin corner (balanced, right)');
  assert.equal(T.handedKind('corner-ruin-balanced-left', T.SHAPES['corner-ruin-balanced-left'].poly), 'corner-ruin-balanced-left');
  assert.equal(T.handedKind('large', T.SHAPES.large.poly), 'large');
});

test('numbering in reading order: rows top to bottom (a gap over 1" in Y between centroids starts a row), each left to right; twins are k and 17 - k', () => {
  for (const c of ALL) {
    // the rule, worked out again from the centroids the layout returns (not with layout.mjs's own helper)
    const byY = [...c.footprints].sort((a, b) => a.centroid[1] - b.centroid[1] || a.centroid[0] - b.centroid[0]);
    const rows = [];
    for (const f of byY) {
      const row = rows.at(-1);
      if (row && f.centroid[1] - row.at(-1).centroid[1] <= 1 + 1e-9) row.push(f); else rows.push([f]);
    }
    const want = rows.flatMap(r => r.sort((a, b) => a.centroid[0] - b.centroid[0] || a.centroid[1] - b.centroid[1]).map(f => f.no));
    assert.deepEqual(c.footprints.map(f => f.no), want, c.id);
    // so a row runs left to right, and a number never goes back up the map past the start of its own row
    for (const r of rows) for (let i = 1; i < r.length; i++) assert.ok(r[i].no === r[i - 1].no + 1 && r[i].centroid[0] >= r[i - 1].centroid[0], `${c.id} #${r[i].no}`);
    // the rule reads the same from the other end: a piece's twin (the same piece, the table turned 180°) is 17 - k
    assert.deepEqual(c.footprints.map(f => f.twin), c.footprints.map(f => 17 - f.no), `${c.id}: twins k and 17 - k`);
  }
  // the staggered rows that a row measured from its first piece cut wrongly: disruption_vs_disruption_2's pieces at
  // y 17.04, 17.58 and 18.05 (0.01" past 1" from the first) are one row
  const d2 = T.cardLayout('disruption_vs_disruption_2');
  const row = d2.footprints.filter(f => f.centroid[1] > 16.5 && f.centroid[1] < 18.5);
  assert.equal(row.length, 3);
  assert.deepEqual(row.map(f => f.no), [3, 4, 5]);
  assert.ok(row[0].centroid[0] < row[1].centroid[0] && row[1].centroid[0] < row[2].centroid[0], 'left to right');
  // e.g. the first layout: #1 is the topmost, #16 the bottommost, its top row left to right
  const d1 = T.cardLayout('disruption_vs_disruption_1');
  assert.ok(d1.footprints.every(f => f.centroid[1] >= d1.footprints[0].centroid[1] && f.centroid[1] <= d1.footprints[15].centroid[1]));
  assert.deepEqual(d1.footprints.slice(0, 3).map(f => f.kind), ['large', 'medium', 'large'], 'the top row, left to right');
  assert.ok(d1.footprints[0].centroid[0] < d1.footprints[1].centroid[0] && d1.footprints[1].centroid[0] < d1.footprints[2].centroid[0]);
});

test('zone colours as the Event Companion: tint 1 (its red) is the zone toward the top-left on every layout', () => {
  // (measured on the PDF's 45 layout pages: the red zone is the top one, or the left one on Dawn of War and Sweeping
  // Engagement, where the data's player 1 is on the right)
  const sideways = new Set(['dawn_of_war', 'sweeping_engagement']);
  const cen = (p) => [p.reduce((s, v) => s + v[0], 0) / p.length, p.reduce((s, v) => s + v[1], 0) / p.length];
  let swapped = 0;
  for (const c of ALL) {
    assert.deepEqual(c.zones.map(z => z.tint).sort(), [1, 2], c.id);
    const red = c.zones.find(z => z.tint === 1), blue = c.zones.find(z => z.tint === 2), [r, b] = [cen(red.poly), cen(blue.poly)];
    if (sideways.has(c.deployment.id)) assert.ok(r[0] < 22 && b[0] > 22, `${c.id}: red on the left`);
    else assert.ok(r[1] < 30 && b[1] > 30, `${c.id}: red at the top`);
    if (red.player !== 1) swapped++;
  }
  assert.equal(swapped, 15, 'the 15 Dawn of War and Sweeping Engagement layouts');
});

test('the measurement model: every footprint of all 45 layouts re-placed from its anchors alone, within 0.05"', () => {
  let worst = 0, oneAnchor = 0, twoAnchors = 0;
  for (const c of ALL) for (const f of c.footprints) {
    const where = `${c.id} #${f.no} ${f.id}`;
    const S = T.SHAPES[f.kind];
    // `local` is the catalogue shape itself (exact sizes): same sides in the same order, same area
    const want = edges(S.poly), got = edges(f.place.local), n = want.length;
    assert.equal(got.length, n, where);
    const cyc = (arr, k, dir) => arr.map((_, i) => arr[(((k + dir * i) % n) + n) % n]);
    assert.ok([1, -1].some(dir => want.some((_, k) => cyc(got, k, dir).every((g, i) => Math.abs(g - want[i]) < 1e-3))), `${where}: sides ${got}`);
    assert.ok(Math.abs(Math.abs(area(f.place.local)) - Math.abs(area(S.poly))) < 1e-3, where);
    assert.ok(f.place.err <= 0.02, `${where}: the data is a true ${f.kind} (${f.place.err})`);
    let pts;
    if (f.anchors.length === 1) {
      oneAnchor++;
      // a rectangle square to the table, measured at the corner nearest a table corner; it runs away from both edges
      assert.ok(f.rect && f.axisAligned && [0, 90].includes(f.angleDeg) && f.place.frame === 'corner', where);
      const a = f.anchors[0], P = T.anchorPoint(a), su = a.x.edge === 'left' ? 1 : -1, sv = a.y.edge === 'top' ? 1 : -1;
      const tapes = (p) => { const b = T.anchorAt(p); return b.x.d + b.y.d; };
      assert.ok(f.poly.every(p => tapes(p) >= a.x.d + a.y.d - 0.021), `${where}: the corner nearest a table corner`);
      assert.ok(f.place.local.every(([u, v]) => u >= 0 && v >= 0), `${where}: extends away from the edges`);
      // which way its long side runs: along X at 0°, along Y at 90°
      const spanU = Math.max(...f.place.local.map(l => l[0])), spanV = Math.max(...f.place.local.map(l => l[1]));
      assert.equal(spanU >= spanV ? 0 : 90, f.angleDeg, where);
      pts = f.place.local.map(([u, v]) => [P[0] + su * u, P[1] + sv * v]);
    } else {
      twoAnchors++;
      assert.equal(f.anchors.length, 2, where);
      assert.ok(!(f.rect && f.axisAligned) && f.place.frame === 'edge', where);
      // both ends of one edge of the footprint, the piece on the right of anchors[0] -> anchors[1] (clockwise on the card)
      const [A, B] = f.anchors.map(T.anchorPoint), n2 = f.poly.length;
      const ia = f.poly.findIndex(p => dist(p, A) < 0.006), ib = f.poly.findIndex(p => dist(p, B) < 0.006);
      assert.ok(ia >= 0 && ib >= 0 && (Math.abs(ia - ib) === 1 || Math.abs(ia - ib) === n2 - 1), `${where}: an edge`);
      assert.ok(f.place.local.every(([, v]) => v >= -1e-6), `${where}: lies on the right`);
      // a long outside edge, the one whose midpoint is nearest a table edge
      const near = (m) => Math.min(m[0], 44 - m[0], m[1], 60 - m[1]);
      const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      const longest = Math.max(...edges(f.poly));
      const cands = f.poly.map((p, i) => [p, f.poly[(i + 1) % n2]]).filter(([p, q]) => dist(p, q) >= 0.75 * longest - 0.05);
      assert.ok(near(mid(A, B)) <= Math.min(...cands.map(([p, q]) => near(mid(p, q)))) + 0.021, `${where}: nearest a table edge`);
      const L = dist(A, B), u = [(B[0] - A[0]) / L, (B[1] - A[1]) / L], v = [-u[1], u[0]];
      pts = f.place.local.map(([s, t]) => [A[0] + s * u[0] + t * v[0], A[1] + s * u[1] + t * v[1]]);
    }
    pts.forEach((p, i) => {
      const e = dist(p, f.poly[i]);
      worst = Math.max(worst, e);
      assert.ok(e <= 0.05, `${where}: vertex ${i} re-placed ${e.toFixed(3)}" off`);
    });
  }
  assert.ok(oneAnchor > 300 && twoAnchors > 200, `${oneAnchor} one-anchor, ${twoAnchors} two-anchor footprints`);
  assert.ok(worst < 0.03, `worst ${worst}`);
});

test('anchors: the distances describe the point, from the nearest edges; objectives measured at the marker', () => {
  for (const c of ALL) {
    const all = [...c.footprints.flatMap(f => f.anchors), ...c.objectives.map(o => o.anchor)];
    for (const a of all) {
      assert.ok(dist(T.anchorPoint(a), a.pt) < 0.006, JSON.stringify(a));
      // x: from the nearest long (60") edge, left or right; y: from the nearest short (44") edge, top or bottom
      assert.ok(a.x.d >= 0 && a.x.d <= 22 && a.y.d >= 0 && a.y.d <= 30, JSON.stringify(a));
      assert.equal(a.x.edge, a.pt[0] < 22 ? 'left' : a.pt[0] > 22 ? 'right' : a.x.edge);
      assert.equal(a.y.edge, a.pt[1] < 30 ? 'top' : a.pt[1] > 30 ? 'bottom' : a.y.edge);
    }
    for (const o of c.objectives) {
      assert.deepEqual(o.anchor.pt, [o.x, o.y]);
      assert.ok(['home', 'expansion', 'central'].includes(o.role) && o.hostNos.length >= 1, `${c.id} ${o.id}`);
      for (const no of o.hostNos) assert.equal(c.footprints[no - 1].objective, o.role, `${c.id} ${o.id}`);
      assert.equal(o.player, o.role === 'home' ? (o.id.endsWith('1') ? 1 : 2) : null, `${c.id} ${o.id}`);
    }
    // each home objective sits on a footprint in its player's deployment zone half
    assert.equal(c.objectives.filter(o => o.role === 'home').length, 2, c.id);
  }
  const one = T.anchorAt([8, 6.5]);
  assert.deepEqual(one, { pt: [8, 6.5], x: { edge: 'left', d: 8 }, y: { edge: 'top', d: 6.5 } });
  assert.deepEqual(T.anchorAt([31.13, 56.6]), { pt: [31.13, 56.6], x: { edge: 'right', d: 12.87 }, y: { edge: 'bottom', d: 3.4 } });
  // on a centre line: measured from the top-left / bottom-right diagonal side
  assert.equal(T.anchorAt([22, 10]).x.edge, 'left');
  assert.equal(T.anchorAt([22, 40]).x.edge, 'right');
  assert.equal(T.anchorAt([12, 30]).y.edge, 'top');
  assert.equal(T.anchorAt([32, 30]).y.edge, 'bottom');
  assert.deepEqual([T.anchorAt([22, 30]).x.edge, T.anchorAt([22, 30]).y.edge], ['left', 'top']);
});

test('180° symmetry, with whole polygons: all 45 layouts, twins and their measurements', () => {
  const flip = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
  for (const c of ALL) {
    assert.equal(c.symmetric180, true, c.id);
    for (const f of c.footprints) {
      assert.ok(f.twin && f.twin !== f.no, `${c.id} #${f.no}`);
      const t = c.footprints[f.twin - 1];
      assert.equal(t.twin, f.no, `${c.id} #${f.no}: twins pair up`);
      assert.ok(polyGap(f.poly.map(rot180), t.poly) <= 0.05, `${c.id} #${f.no}: the turned polygon lands on #${t.no}`);
      assert.deepEqual([t.kind, t.category, t.heightIn, t.angleDeg, t.objective, t.anchors.length], [f.kind, f.category, f.heightIn, f.angleDeg, f.objective, f.anchors.length], `${c.id} #${f.no}`);
      // the two halves of the table measure the same, from opposite edges
      for (const a of f.anchors) {
        assert.ok(t.anchors.some(b => b.x.edge === flip[a.x.edge] && b.y.edge === flip[a.y.edge] && Math.abs(b.x.d - a.x.d) <= 0.011 && Math.abs(b.y.d - a.y.d) <= 0.011), `${c.id} #${f.no} ${JSON.stringify(a)}`);
      }
      // the features turn onto the twin's features
      for (const x of f.features) assert.ok(c.footprints.some(g => g.features.some(y => y.kind === x.kind && polyGap(x.poly.map(rot180), y.poly) <= 0.05)), `${c.id} ${x.id}`);
    }
    for (const o of c.objectives) {
      const q = c.objectives.find(p => p.role === o.role && dist(rot180([o.x, o.y]), [p.x, p.y]) <= 0.05);
      assert.ok(q, `${c.id} ${o.id}`);
      if (o.role === 'home') assert.equal(q.player, 3 - o.player, `${c.id}: the turn swaps the home objectives`);
    }
    const [z1, z2] = [1, 2].map(n => c.zones.find(z => z.player === n).poly);
    assert.ok(polyGap(z1.map(rot180), z2) <= 0.05, `${c.id}: the turn swaps the deployment zones`);
  }
});

test('footprint facts: angle, square to the table, rectangle; the rest of the card', () => {
  for (const c of ALL) {
    assert.ok(['A', 'B', 'C'].includes(c.letter) && c.dispositions.length === 2 && c.matchup === `${c.dispositions[0]}-vs-${c.dispositions[1]}`, c.id);
    assert.ok(T.DISPOSITIONS.some(d => d.id === c.dispositions[0]) && T.DISPOSITIONS.some(d => d.id === c.dispositions[1]), c.id);
    assert.equal(c.zones.length, 2, c.id);
    for (const f of c.footprints) {
      const where = `${c.id} #${f.no}`;
      assert.ok(Number.isInteger(f.angleDeg) && f.angleDeg >= 0 && f.angleDeg < 180, where);
      if (f.axisAligned) assert.ok([0, 90].includes(f.angleDeg), where);
      assert.equal(f.rect, f.kind !== 'trapezoid', where);
      if (f.rect) {
        // the angle of the long side, worked out here from the polygon
        const i = edges(f.poly).indexOf(Math.max(...edges(f.poly))), a = f.poly[i], b = f.poly[(i + 1) % 4];
        const deg = ((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI + 360) % 180;
        const diff = Math.abs(deg - f.angleDeg) % 180;
        assert.ok(Math.min(diff, 180 - diff) <= 1, `${where}: ${deg} vs ${f.angleDeg}`);
      }
      assert.ok(['dense', 'light', 'exposed'].includes(f.category), where);
      assert.ok(f.traits.includes('difficult_ground') || f.cls === 'feature', where);
      assert.equal(f.traits.includes('obscuring'), f.category === 'dense', where);
      // inside the table
      assert.ok(f.poly.every(([X, Y]) => X >= 0 && X <= 44 && Y >= 0 && Y <= 60), where);
      assert.ok(inPoly(f.centroid[0], f.centroid[1], f.poly), where);
    }
    // the turned pieces: 0.57° and 1.0° off square are turned (two anchors); square ones are square to 0.001°
    for (const f of c.footprints.filter(g => g.rect && !g.axisAligned)) assert.equal(f.anchors.length, 2);
  }
  // (the game data had this medium 1 degree off square; the Event Companion draws it turned 37.6 degrees, and its two
  // printed measurements, 10" and 20" to two of its corners, turn it to 36.8)
  const off = T.cardLayout('disruption_vs_reconnaissance_3').footprints.find(f => f.id === 'area-medium-35');
  assert.deepEqual([off.axisAligned, off.angleDeg, off.anchors.length], [false, 37, 2]);
  // the trapezoid's angle is its 11.5" straight side's (not the slanted side's)
  const trap = T.cardLayout('purge_the_foe_vs_purge_the_foe_3').footprints.find(f => f.id === 'area-trapezoid-1');
  assert.ok(trap.kind === 'trapezoid' && !trap.rect && trap.anchors.length === 2);
  const s = trap.place.local, straight = s.findIndex((p, i) => Math.abs(dist(p, s[(i + 1) % 4]) - 11.5) < 1e-3);
  const [p, q] = [trap.poly[straight], trap.poly[(straight + 1) % 4]];
  const sd = ((Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI + 360) % 180;
  assert.ok(Math.min(Math.abs(sd - trap.angleDeg), 180 - Math.abs(sd - trap.angleDeg)) <= 1, `${sd} vs ${trap.angleDeg}`);
  // a new object on every call
  const a = T.cardLayout('disruption_vs_disruption_1');
  a.footprints[0].poly[0][0] = -99;
  assert.notEqual(T.cardLayout('disruption_vs_disruption_1').footprints[0].poly[0][0], -99);
});

test('sanity checks: on the table, features on their footprints, overlaps only where GW\'s data has them', () => {
  // none since the rebuild from the Event Companion's cards (2026-12-05): GW's dataset overlapped the central
  // trapezoids of disruption_vs_disruption_1 by 0.2" and two medium / short line pairs of
  // take_and_hold_vs_reconnaissance_2 by 0.3" (the cards draw them edge to edge); a wall of take_and_hold_mirror_2
  // reached 2.2" past its trapezoid (the card draws it on the trapezoid's other corner). The 10 Take and Hold cards
  // the Event Companion v1.4 redrew (rebuilt 2026-12-09) keep it that way
  const warned = Object.fromEntries(ALL.filter(c => c.warnings.length).map(c => [c.id, c.warnings]));
  assert.deepEqual(warned, {});
  // worked out here, independently: how far one footprint must slide to clear another (separating axes; every
  // footprint is convex). Every pair is apart or touching (to the data's 0.01" rounding).
  const turns = (P) => P.map((a, i) => { const b = P[(i + 1) % P.length], q = P[(i + 2) % P.length]; return (b[0] - a[0]) * (q[1] - b[1]) - (b[1] - a[1]) * (q[0] - b[0]); });
  const convex = (P) => turns(P).every(t => t >= -1e-4) || turns(P).every(t => t <= 1e-4);
  const depth = (A, B) => {
    let d = Infinity;
    for (const P of [A, B]) for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length], l = dist(a, b), n = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
      const span = (Q) => [Math.min(...Q.map(p => p[0] * n[0] + p[1] * n[1])), Math.max(...Q.map(p => p[0] * n[0] + p[1] * n[1]))];
      const [a0, a1] = span(A), [b0, b1] = span(B), o = Math.min(a1, b1) - Math.max(a0, b0);
      if (o <= 0) return 0;
      d = Math.min(d, o);
    }
    return d;
  };
  const deep = [];
  for (const c of ALL) {
    for (const f of c.footprints) assert.ok(convex(f.poly), `${c.id} #${f.no}`);
    for (let i = 0; i < 16; i++) for (let j = i + 1; j < 16; j++) {
      const d = depth(c.footprints[i].poly, c.footprints[j].poly);
      assert.ok(Math.abs(d - T.overlapDepth(c.footprints[i].poly, c.footprints[j].poly)) < 1e-9);
      if (d > 0.03) deep.push(`${c.id} ${i + 1}/${j + 1} ${d.toFixed(2)}`);
    }
  }
  assert.deepEqual(deep, []);
  // the pairs GW's dataset overlapped, now edge to edge
  const d1 = T.cardLayout('disruption_vs_disruption_1');
  assert.deepEqual([7, 10].map(n => [d1.footprints[n - 1].kind, d1.footprints[n - 1].objective]), [['trapezoid', 'central'], ['trapezoid', 'central']]);
  assert.ok(T.overlapDepth(d1.footprints[6].poly, d1.footprints[9].poly) <= 0.03);
  // (take_and_hold_vs_reconnaissance_2's medium / short line pairs went with the card's v1.4 redraw)
});

test('formatting: inches to 0.1", to the nearest eighth, centimetres; edges; anchors described', () => {
  assert.equal(T.fmtLen(12), '12.0"');
  assert.equal(T.fmtLen(7.5), '7.5"');
  assert.equal(T.fmtLen(7.25), '7.3"', 'halves round up');
  assert.equal(T.fmtLen(11.96), '12.0"');
  assert.equal(T.fmtLen(0.04), '0.0"');
  assert.equal(T.fmtLen(-0.04), '0.0"', 'no minus zero');
  assert.equal(T.fmtLen(-1.26), '-1.3"');
  assert.equal(T.fmtLen(12, 'in8'), '12"');
  assert.equal(T.fmtLen(7.9375, 'in8'), '8"', '7 15/16 rounds up to 8');
  assert.equal(T.fmtLen(7.375, 'in8'), '7⅜"');
  assert.equal(T.fmtLen(0.5, 'in8'), '½"');
  assert.equal(T.fmtLen(11.97, 'in8'), '12"', 'just under a whole inch');
  assert.equal(T.fmtLen(0.99, 'in8'), '1"');
  assert.equal(T.fmtLen(0.93, 'in8'), '⅞"');
  assert.equal(T.fmtLen(0.0625, 'in8'), '⅛"');
  assert.equal(T.fmtLen(0.06, 'in8'), '0"');
  assert.equal(T.fmtLen(3.25, 'in8'), '3¼"');
  assert.equal(T.fmtLen(2.75, 'in8'), '2¾"');
  assert.equal(T.fmtLen(-0.5, 'in8'), '-½"');
  assert.equal(T.fmtLen(7.5, 'cm'), '19.1 cm');
  assert.equal(T.fmtLen(12, 'cm'), '30.5 cm');
  assert.equal(T.fmtLen(1, 'cm'), '2.5 cm');
  assert.equal(T.fmtLen(0.999, 'cm'), '2.5 cm');
  assert.equal(T.fmtLen(0, 'cm'), '0.0 cm');
  assert.equal(T.fmtLen(NaN), '–');
  assert.deepEqual(T.UNITS.map(u => u.id), ['in', 'in8', 'cm']);
  assert.deepEqual(['left', 'right', 'top', 'bottom'].map(T.edgeName), ['left edge', 'right edge', 'top edge', 'bottom edge']);
  const a = T.anchorAt([8, 6.5]);
  assert.equal(T.describeAnchor(a), '8.0" from left · 6.5" from top');
  assert.equal(T.describeAnchor(T.anchorAt([36.375, 56.25]), 'in8'), '7⅝" from right · 3¾" from bottom');
  assert.equal(T.describeAnchor(a, 'cm'), '20.3 cm from left · 16.5 cm from top');
});

test('whereOnTable: distances to the nearest edges for the AR readout, negative off the table', () => {
  assert.deepEqual(T.whereOnTable([10, 46]), { x: { edge: 'left', d: 10 }, y: { edge: 'bottom', d: 14 }, inside: true });
  assert.deepEqual(T.whereOnTable([42.5, 1.25]), { x: { edge: 'right', d: 1.5 }, y: { edge: 'top', d: 1.25 }, inside: true });
  const off = T.whereOnTable([-2, 20]);
  assert.deepEqual([off.x, off.inside], [{ edge: 'left', d: -2 }, false]);
  assert.equal(T.whereOnTable([45, 62]).y.d, -2);
  assert.equal(T.whereOnTable([45, 62]).x.d, -1);
  assert.deepEqual(T.whereOnTable([0, 0]), { x: { edge: 'left', d: 0 }, y: { edge: 'top', d: 0 }, inside: true });
});
