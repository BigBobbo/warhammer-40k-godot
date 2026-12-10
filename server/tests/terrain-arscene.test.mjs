// Terrain Setup, live AR guide (public/terrain/arscene.mjs): the words of the overlay (edges named from where the
// person stands, checked against a simulated table for every way to tap the corners), the focus steps, the walls'
// solids (every face outward), the measurements on the table and the label size on screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const R = await import(new URL('../public/terrain/arscene.mjs', import.meta.url).href);
const T = await import(new URL('../public/terrain/layout.mjs', import.meta.url).href);
const A = await import(new URL('../public/terrain/armap.mjs', import.meta.url).href);
const V = await import(new URL('../public/terrain/mapview.mjs', import.meta.url).href);
const { LAYOUTS } = await import(new URL('../public/calc/terrain-11e.mjs', import.meta.url).href);
const M = 0.0254;

const LAYOUT = T.cardLayout('take_and_hold_vs_disruption_2'); // Layout B, Crucible of Battle

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

test('edges are named from where the person stands: your edge, the far edge, their left and right', () => {
  // at the card's left edge (a long edge, the usual way round): the card's top is on their left, its bottom on their
  // right, its right edge the far one
  assert.equal(R.seenEdge('top', 'left'), 'left');
  assert.equal(R.seenEdge('bottom', 'left'), 'right');
  assert.equal(R.fromWord('right', 'left'), 'from the far edge');
  assert.equal(R.fromWord('left', 'left'), 'from your edge');
  // at the card's top edge (a short edge), facing down the map: the card's right is on their left
  assert.equal(R.seenEdge('right', 'top'), 'left');
  assert.equal(R.seenEdge('left', 'top'), 'right');
  assert.equal(R.seenEdge('bottom', 'top'), 'far');
  // turned 180°: at the card's right edge its bottom is on their left; at its bottom edge, left and right as on the card
  assert.equal(R.seenEdge('bottom', 'right'), 'left');
  assert.equal(R.seenEdge('left', 'right'), 'far');
  assert.equal(R.fromWord('left', 'bottom'), 'from left');
  assert.equal(R.fromWord('top', 'bottom'), 'from the far edge');
  // no table yet: the card's words, as on the 2D map
  assert.equal(R.fromWord('top'), 'from top');
  const w = T.whereOnTable([24, 10]);
  assert.equal(R.describeAt(w, null), '20.0" from right · 10.0" from top');
  // at a long edge (the card's left or right) the card's top / bottom distance is the one to their left or right: first
  assert.equal(R.describeAt(w, 'left'), '10.0" from left · 20.0" from the far edge');
  assert.equal(R.describeAt(w, 'right'), '10.0" from right · 20.0" from your edge');
  // at a short edge (the card's top or bottom) its left / right distance comes first
  assert.equal(R.describeAt(T.whereOnTable([10, 8]), 'top'), '10.0" from right · 8.0" from your edge');
  assert.equal(R.describeAt(T.whereOnTable([10, 8]), 'top', 'cm'), '25.4 cm from right · 20.3 cm from your edge');
  assert.equal(R.describeAt(T.whereOnTable([10, 8]), 'bottom'), '10.0" from left · 8.0" from the far edge');
});

test('the words match a simulated table for all 8 ways to tap the corners, either placement, any world turn', () => {
  const K = [[0, 0], [44, 0], [44, 60], [0, 60]]; // the card (portrait), clockwise
  const SEQ = [0, 1, 2, 3].flatMap(i => [1, -1].map(dir => [K[i], K[(i + dir + 4) % 4], K[(i + 2 * dir + 4) % 4]]));
  const rnd = rng(7);
  let n = 0;
  for (const phi of [0.4, 2.5, -1.2]) for (const seq of SEQ) for (const flip of [false, true]) {
    // the real table: the card laid down by a proper placement, read 2% long by AR
    const c = Math.cos(phi), s = Math.sin(phi), o = [0.3, -0.75, -0.9], k = 1.02;
    const W = (X, Y) => [o[0] + (c * X - s * Y) * k * M, o[1], o[2] + (s * X + c * Y) * k * M];
    const t = A.tableFromTaps(...seq.map(P => W(...P)), { flip });
    // the person: at the edge of taps 1 and 2, facing into the table; left of facing (y down) is (fy, -fx)
    const [p1, p2] = seq, mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    const inward = p1[0] === p2[0] ? [p1[0] === 0 ? 1 : -1, 0] : [0, p1[1] === 0 ? 1 : -1];
    const left = [inward[1], -inward[0]];
    // distances of a point to the person's own edge, the far edge and their left / right edges
    // (facing along X they stand at the card's left or right edge: across the table is its width, along their edge
    // its height)
    const span = inward[0] ? 44 : 60, side = inward[0] ? 60 : 44;
    for (let i = 0; i < 6; i++) {
      const P = [2 + rnd() * 40, 2 + rnd() * 56];
      if (Math.abs(P[0] - 22) < 0.2 || Math.abs(P[1] - 30) < 0.2) continue;
      const along = (P[0] - mid[0]) * inward[0] + (P[1] - mid[1]) * inward[1]; // from their edge, into the table
      const lat = (P[0] - mid[0]) * left[0] + (P[1] - mid[1]) * left[1];       // to their left of the middle
      const toLeft = side / 2 - lat, toRight = side / 2 + lat;
      const lr = toLeft < toRight ? `${T.fmtLen(toLeft)} from left` : `${T.fmtLen(toRight)} from right`;
      const nf = along < span / 2 ? `${T.fmtLen(along)} from your edge` : `${T.fmtLen(span - along)} from the far edge`;
      const got = R.describeAt(T.whereOnTable(t.toCard(W(...P))), t.near);
      assert.equal(got, `${lr} · ${nf}`, `phi ${phi}, taps ${JSON.stringify(seq)}, flip ${flip}, point ${P.map(v => v.toFixed(2))}`);
      n++;
    }
  }
  assert.ok(n > 250, `${n} points checked`);
});

test('the corner step: what to tap, the distance from the last corner, the little map', () => {
  assert.deepEqual(R.cornerPrompt(0), { big: 'Find the table', msg: 'Move the phone slowly over the table until the ring sits on it.' });
  assert.equal(R.cornerPrompt(0, { hit: true }).big, 'Tap corner 1 of 3');
  assert.match(R.cornerPrompt(0, { hit: true }).msg, /corner on your left of the edge in front of you/);
  const p2 = R.cornerPrompt(1, { hit: true, fromPrevIn: 59.84 });
  assert.equal(p2.big, 'Tap corner 2 of 3');
  assert.match(p2.msg, /on your right of the same edge\. 59\.8" from corner 1\.$/);
  assert.match(R.cornerPrompt(2, { hit: true, fromPrevIn: 44, units: 'in8' }).msg, /far corner on your right\. 44" from corner 2\.$/);
  for (const done of [0, 1, 2, 3]) {
    const svg = R.cornerDiagram(done);
    const states = [1, 2, 3].map(i => svg.match(new RegExp(`class="arg-d-c (\\w+)" data-corner="${i}"`))[1]);
    assert.deepEqual(states, [1, 2, 3].map(i => (i <= done ? 'done' : i === done + 1 ? 'next' : 'todo')), `done ${done}`);
    assert.ok(svg.includes('>You</text>') && svg.startsWith('<svg') && svg.endsWith('</svg>'));
  }
  // corner 1 bottom left, 2 bottom right (the edge "You" stand at), 3 top right
  const pos = (svg, i) => svg.match(new RegExp(`data-corner="${i}">(?:<circle class="arg-d-ring"[^>]*/>)?<circle cx="([\\d.]+)" cy="([\\d.]+)"`)).slice(1).map(Number);
  const d = R.cornerDiagram(0), [c1, c2, c3] = [1, 2, 3].map(i => pos(d, i));
  assert.ok(c1[1] === c2[1] && c1[0] < c2[0] && c3[0] === c2[0] && c3[1] < c2[1], JSON.stringify({ c1, c2, c3 }));
  // seen from a short edge (where the 2D map says to stand): the near edge 44", the table 60" deep
  const ratio = (c2[1] - c3[1]) / (c2[0] - c1[0]);
  assert.ok(Math.abs(ratio - 60 / 44) < 0.03, `the table drawn ${ratio.toFixed(3)} deep per wide`);
});

test('the table line: the long side first, the edge the person is at', () => {
  assert.equal(R.tableLine({ edgeIn: 61.8, sideIn: 45.32, edge: 'long' }), 'Table read as 61.8" × 45.3" – you are at a long edge');
  assert.equal(R.tableLine({ edgeIn: 44.06, sideIn: 60.44, edge: 'short' }), 'Table read as 60.4" × 44.1" – you are at a short edge');
});

test('focus: steps stop at the ends, Placed moves on to the next piece not placed, a tap finds the piece under it', () => {
  const order = R.focusOrder(LAYOUT);
  assert.deepEqual(order, LAYOUT.footprints.map(f => f.no));
  assert.equal(R.stepFocus(order, 3, 1), 4);
  assert.equal(R.stepFocus(order, 3, -1), 2);
  assert.equal(R.stepFocus(order, 1, -1), 1);
  assert.equal(R.stepFocus(order, 16, 1), 16);
  assert.equal(R.stepFocus(order, null, 1), 1);
  assert.equal(R.stepFocus(order, null, -1), 16);
  assert.equal(R.nextUnplaced(order, [3, 4, 5], 3), 6);
  assert.equal(R.nextUnplaced(order, [14, 15, 16], 15), 1, 'wraps round');
  assert.equal(R.nextUnplaced(order, order.filter(n => n !== 2), 9), 2);
  assert.equal(R.nextUnplaced(order, order, 4), null, 'all placed');
  assert.equal(R.nextUnplaced(order, [], null), 1);
  // every footprint of every layout is found from its own centroid; the open table is no piece
  for (const L of LAYOUTS) {
    const C = T.cardLayout(L.id);
    for (const f of C.footprints) assert.equal(R.footprintAt(C, f.centroid), f.no, `${L.id} footprint ${f.no}`);
  }
  assert.equal(R.footprintAt(LAYOUT, [43, 30]), null);
});

test('the bottom bar\'s words for the focused piece: number, name, size, turn and its points from the person\'s edges', () => {
  const f2 = LAYOUT.footprints.find(f => f.no === 2); // a turned short line: two points
  const w = R.focusWords(LAYOUT, 2, { near: 'left', placed: [1, 2] });
  assert.equal(w.title, '2 of 16 · Short line area');
  assert.equal(w.detail, `6" × 2" · rotated ${R.turnDeg(f2)}° · placed`);
  assert.deepEqual(w.lines.map(l => l.pin), [1, 2]);
  assert.deepEqual(w.lines.map(l => l.text), f2.anchors.map(a => R.describeAt(a, 'left')));
  // its first point, [22.2, 10.61] on the card (the Event Companion v1.4 redraw of this layout, read off the card's
  // raster and moved onto its printed 21" / 17" labels; v1.2 had [22.18, 12.38]): 10.61" from the top edge (their
  // left), 21.8" from the right
  assert.deepEqual(f2.anchors[0].pt, [22.2, 10.61]);
  assert.equal(w.lines[0].text, '10.6" from left · 21.8" from the far edge');
  assert.equal(R.focusWords(LAYOUT, 2, { near: 'right' }).lines[0].text, '10.6" from right · 21.8" from your edge');
  const w1 = R.focusWords(LAYOUT, 1, { near: 'left' });
  assert.equal(w1.detail, '11.5" × 7" · square to the table');
  // (the card draws this large area 4" from the top edge and 5" from the left, in v1.2 and v1.4; the game data had 3")
  assert.deepEqual(w1.lines, [{ pin: null, text: '4.0" from left · 5.0" from your edge' }]);
  const all = R.focusWords(LAYOUT, null, { placed: [1, 2, 99] });
  assert.equal(all.title, 'All 16 pieces');
  assert.equal(all.detail, '2 of 16 placed');
});

test('the top bar once pinned: where the ring is, and what a tap would do', () => {
  const where = T.whereOnTable([24, 10]);
  assert.deepEqual(R.pinnedPrompt(LAYOUT, { where, near: 'left', focus: 3 }), { big: '10.0" from left · 20.0" from the far edge', msg: 'Put 3 · Medium area in the blue outline, its walls where the ghosts stand.' });
  assert.equal(R.pinnedPrompt(LAYOUT, { where, near: 'left', over: 8, focus: 3 }).msg, 'Over 8 · Medium area: tap to focus it.');
  assert.equal(R.pinnedPrompt(LAYOUT, { where: T.whereOnTable([-2, 5]) }).big, 'Off the table');
  assert.equal(R.pinnedPrompt(LAYOUT, {}).big, 'Point at the table');
  assert.match(R.pinnedPrompt(LAYOUT, { where }).msg, /^Tap a piece to focus it/);
});

// the outward normal test: a point just off each face (along its normal) is outside the solid
const tri = (p, i) => [p.slice(i, i + 3), p.slice(i + 3, i + 6), p.slice(i + 6, i + 9)];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const inPoly = (X, Y, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > Y) !== (yj > Y) && X < ((xj - xi) * (Y - yi)) / (yj - yi) + xi) c = !c; } return c; };

test('a wall\'s solid: top and sides, every face wound outward (L-shaped walls too), at its height', () => {
  const shapes = { rect: T.SHAPES.generator.poly, L: T.SHAPES['corner-ruin-left'].poly, Lr: T.SHAPES['corner-ruin-right'].poly, bar: T.SHAPES.barricade.poly };
  for (const [name, poly0] of Object.entries(shapes)) for (const reversed of [false, true]) {
    const poly = reversed ? [...poly0].reverse() : poly0, h = 5;
    const p = R.prismTris(poly, h);
    const n = poly.length;
    assert.equal(p.length / 9, (n - 2) + 2 * n, `${name}: ${n - 2} top triangles and 2 per side`);
    let topArea = 0;
    for (let i = 0; i < p.length; i += 9) {
      const [a, b, c] = tri(p, i);
      const nrm = cross3(sub3(b, a), sub3(c, a)), l = Math.hypot(...nrm);
      assert.ok(l > 1e-9, `${name}: no empty triangle`);
      const isTop = a[1] === h && b[1] === h && c[1] === h;
      if (isTop) { assert.ok(nrm[1] > 0, `${name}: the top faces up`); topArea += l / 2; continue; }
      assert.ok(Math.abs(nrm[1]) < 1e-9, `${name}: the sides stand upright`);
      const cen = [(a[0] + b[0] + c[0]) / 3, (a[2] + b[2] + c[2]) / 3];
      const out = [cen[0] + (nrm[0] / l) * 0.05, cen[1] + (nrm[2] / l) * 0.05];
      const back = [cen[0] - (nrm[0] / l) * 0.05, cen[1] - (nrm[2] / l) * 0.05];
      assert.ok(!inPoly(out[0], out[1], poly) && inPoly(back[0], back[1], poly), `${name}${reversed ? ' (reversed)' : ''}: a side faces out`);
    }
    const area = Math.abs(poly.reduce((s, q, i) => s + q[0] * poly[(i + 1) % n][1] - poly[(i + 1) % n][0] * q[1], 0)) / 2;
    assert.ok(Math.abs(topArea - area) < 1e-6, `${name}: the top covers the wall (${topArea} vs ${area})`);
  }
});

test('measurements on the table: the focused piece\'s, every piece\'s with no focus, none when off; labels staggered', () => {
  const f2 = LAYOUT.footprints.find(f => f.no === 2);
  const d = R.dims(LAYOUT, { focus: 2, units: 'in' });
  assert.equal(d.length, 4);
  const want = f2.anchors.flatMap(a => ['x', 'y'].map(k => `${k}|${a[k].edge}|${T.fmtLen(a[k].d)}`)).sort();
  assert.deepEqual(d.map(t => `${t.axis}|${t.edge}|${t.text}`).sort(), want);
  assert.ok(d.every(t => t.sel && t.owners.includes('f2')));
  // the two points' labels sit at 40% and 60% of their lines
  for (const t of d) {
    const frac = Math.hypot(t.at[0] - t.from[0], t.at[1] - t.from[1]) / Math.hypot(t.to[0] - t.from[0], t.to[1] - t.from[1]);
    assert.ok(Math.abs(frac - (t.anchor === 0 ? 0.4 : 0.6)) < 1e-9, JSON.stringify(t));
  }
  // a one-point piece: its two tapes, labels in the middle, in cm
  const d1 = R.dims(LAYOUT, { focus: 1, units: 'cm' });
  assert.deepEqual(d1.map(t => t.text).sort(), ['10.2 cm', '12.7 cm']); // 4" and 5" (the game data had 3" and 5")
  assert.ok(d1.every(t => Math.abs(t.at[0] - (t.from[0] + t.to[0]) / 2) < 1e-9 && Math.abs(t.at[1] - (t.from[1] + t.to[1]) / 2) < 1e-9));
  // no focus: every piece's (one tape for identical ones), the objectives' with that layer
  const every = R.dims(LAYOUT, { all: true, objectives: true });
  assert.equal(every.length, V.tapes(LAYOUT, { measure: 'all', objectives: true }).length);
  assert.ok(LAYOUT.footprints.every(f => every.some(t => t.owners.includes(`f${f.no}`))));
  assert.ok(LAYOUT.objectives.every(o => every.some(t => t.owners.includes(`o:${o.id}`))));
  assert.ok(!R.dims(LAYOUT, { all: true, objectives: false }).some(t => t.owners.some(o => o.startsWith('o:'))));
  assert.deepEqual(R.dims(LAYOUT, {}), []);
  assert.deepEqual(R.dims(LAYOUT, { focus: 99 }), []);
});

test('numbers stand on their piece, off the objective marker in its middle', () => {
  for (const id of ['take_and_hold_vs_disruption_2', 'purge_the_foe_vs_reconnaissance_3', 'disruption_vs_reconnaissance_1']) {
    const L = T.cardLayout(id);
    for (const f of L.footprints) {
      const p = R.numberSpot(f, L.objectives);
      const onMarker = L.objectives.some(o => Math.hypot(o.x - p[0], o.y - p[1]) < T.MARKER_R + 0.5);
      assert.ok(!onMarker, `${id} ${f.no}: the number is off the marker`);
      assert.ok(Math.hypot(p[0] - f.centroid[0], p[1] - f.centroid[1]) < 6, `${id} ${f.no}: near its piece`);
    }
  }
});

test('labels keep one size on screen: the world height for a perspective and an orthographic camera', () => {
  // perspective, 60° field of view: at any depth the label is px tall
  const p5 = 1 / Math.tan(Math.PI / 6), viewH = 900, px = 30;
  const hWorld = R.labelWorldHeight(px, p5, viewH);
  for (const depth of [0.3, 1, 2.5]) {
    const ndc = (p5 * hWorld * depth) / depth; // the sprite's shader scales by the depth; the projection divides it out
    assert.ok(Math.abs((ndc * viewH) / 2 - px) < 1e-9);
  }
  // orthographic, 1.6 m tall view: the label is px / viewH of 1.6 m
  assert.ok(Math.abs(R.labelWorldHeight(px, 2 / 1.6, viewH) - (1.6 * px) / viewH) < 1e-12);
  assert.equal(R.labelWorldHeight(30, 0, 900), 0);
});
