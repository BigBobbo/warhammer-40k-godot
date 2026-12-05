// Terrain Setup (/terrain/): the map drawing (mapview.mjs), pure SVG markup built from layout.mjs. Every layout is
// drawn and read back with a strict little XML reader: the pieces, their numbers and walls, the layers, and the
// measurement labels, whose numbers must be layout.mjs's own (never typed in here).
// Run: node --test server/tests/terrain-mapview.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { DISPOSITIONS, layoutOptions, cardLayout, fmtLen, anchorPoint, CARD, MARKER_R } = await import(new URL('../public/terrain/layout.mjs', import.meta.url).href);
const { mapSvg, tapes, closeUpView, mapHeightPx, mapWidthPx, badgeSpot, ownerOf, PAD_PX, isTerrainObjective, insetPoly } = await import(new URL('../public/terrain/mapview.mjs', import.meta.url).href);
const { OBJECTIVE_RANGE, inPoly } = await import(new URL('../public/calc/board.mjs', import.meta.url).href);

/** Every layout of every pairing (each official layout once). */
const IDS = [...new Set(DISPOSITIONS.flatMap(a => DISPOSITIONS.flatMap(b => layoutOptions(a.id, b.id).map(o => o.id))))];
/** The sample of the app's own walkthrough: Take and Hold vs Disruption, Layout B. */
const SAMPLE = layoutOptions('take-and-hold', 'disruption').find(o => o.letter === 'B').id;
const keysOf = (L) => [...L.footprints.map(f => f.no), ...L.objectives.map(o => o.id)];
/** A phone held sideways: the portrait map fits the screen's height, about 250 px wide, with a narrower margin
 *  (app.mjs SHORT_PAD). */
const SIDEWAYS_W = 250, SIDEWAYS_PAD = 18;
const padFor = (widthPx) => (widthPx === SIDEWAYS_W ? SIDEWAYS_PAD : PAD_PX);
const byNo = (a, b) => a - b;

// ---------------------------------------------------------------------------------------------------------------
// A strict reader for the markup mapSvg writes: elements, attributes, text; throws on anything malformed (an
// unclosed or crossed tag, a repeated attribute, an unquoted value, a bare &).
function parse(xml) {
  const root = { tag: '#doc', attrs: {}, kids: [], text: '' };
  const stack = [root];
  const re = /<(\/?)([A-Za-z][\w.:-]*)((?:\s+[A-Za-z_:][\w.:-]*="[^"<>]*")*)\s*(\/?)>|([^<]+)/y;
  let at = 0;
  while (at < xml.length) {
    re.lastIndex = at;
    const m = re.exec(xml);
    if (!m) throw new Error(`malformed markup at ${at}: ${xml.slice(at, at + 80)}`);
    at = re.lastIndex;
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) { entities(m[5]); top.text += decode(m[5]); continue; }
    const [, close, tag, attrSrc, selfClose] = m;
    if (close) {
      if (attrSrc.trim() || selfClose) throw new Error(`bad end tag </${tag}>`);
      if (top.tag !== tag) throw new Error(`</${tag}> closes <${top.tag}>`);
      stack.pop();
      continue;
    }
    const attrs = {};
    for (const a of attrSrc.matchAll(/([A-Za-z_:][\w.:-]*)="([^"]*)"/g)) {
      if (a[1] in attrs) throw new Error(`<${tag}> repeats ${a[1]}`);
      entities(a[2]);
      attrs[a[1]] = decode(a[2]);
    }
    const el = { tag, attrs, kids: [], text: '' };
    top.kids.push(el);
    if (!selfClose) stack.push(el);
  }
  if (stack.length !== 1) throw new Error(`<${stack[stack.length - 1].tag}> is never closed`);
  if (root.kids.length !== 1 || root.text.trim()) throw new Error('not one root element');
  return root.kids[0];
}
function entities(s) { const bad = s.match(/&(?!(?:amp|lt|gt|quot|apos|#\d+);)/); if (bad) throw new Error(`a bare & in "${s}"`); }
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
const all = (el, pred, out = []) => { for (const k of el.kids) { if (pred(k)) out.push(k); all(k, pred, out); } return out; };
const hasClass = (el, c) => (el.attrs.class ?? '').split(/\s+/).includes(c);
const byClass = (el, c) => all(el, e => hasClass(e, c));
const textOf = (el) => el.text + el.kids.map(textOf).join('');
const draw = (L, opts) => {
  const s = mapSvg(L, opts);
  assert.doesNotMatch(s, /NaN|undefined|Infinity/, `${L.id}: a broken number in the markup`);
  return parse(s);
};
/** The measurement labels: owner(s), axis, edge, distance, text, box (card inches). */
const pillsOf = (svg) => byClass(svg, 'tm-pill').map((g) => {
  const r = g.kids.find(k => k.tag === 'rect'), t = g.kids.find(k => k.tag === 'text');
  return {
    owners: g.attrs['data-owner'].split(' '), axis: g.attrs['data-axis'], edge: g.attrs['data-edge'], d: Number(g.attrs['data-d']),
    sel: hasClass(g, 'sel'), text: textOf(t), box: { x: +r.attrs.x, y: +r.attrs.y, w: +r.attrs.width, h: +r.attrs.height },
  };
});
const viewBoxOf = (svg) => { const [x, y, w, h] = svg.attrs.viewBox.split(' ').map(Number); return { x, y, w, h }; };
const overlapArea = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const within = (a, b, tol = 0.02) => a.x >= b.x - tol && a.y >= b.y - tol && a.x + a.w <= b.x + b.w + tol && a.y + a.h <= b.y + b.h + tol;
/** Does the segment A -> B meet the box? (Liang-Barsky) */
function meets(A, B, b) {
  let t0 = 0, t1 = 1;
  const d = [B[0] - A[0], B[1] - A[1]];
  for (const [p, q] of [[-d[0], A[0] - b.x], [d[0], b.x + b.w - A[0]], [-d[1], A[1] - b.y], [d[1], b.y + b.h - A[1]]]) {
    if (Math.abs(p) < 1e-12) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
  }
  return t0 <= t1;
}
const circleBox = (c) => { const r = +c.attrs.r; return { x: +c.attrs.cx - r, y: +c.attrs.cy - r, w: 2 * r, h: 2 * r }; };
/** The table's edge lengths (44" at the top and bottom, 60" at the sides): the middle of each text, 1.2 by 0.7 of its
 *  font size round its anchor, turned with it at the sides. A label may touch the space round one, not cover a tenth
 *  of its text. */
const edgeLensOf = (svg) => byClass(svg, 'tm-edge-len').map((e) => {
  const fs = Number(e.attrs['font-size']), [w, h] = e.attrs.transform ? [0.7 * fs, 1.2 * fs] : [1.2 * fs, 0.7 * fs];
  return { text: textOf(e), box: { x: Number(e.attrs.x) - w / 2, y: Number(e.attrs.y) - h / 2, w, h } };
});
const coversEdgeLen = (box, e) => overlapArea(box, e.box) > 0.1 * e.box.w * e.box.h;
/** The measurements a piece (or objective) must show: layout.mjs's anchors, in the chosen units. */
const expectedOf = (L, key, units) => {
  const anchors = typeof key === 'number' ? L.footprints.find(f => f.no === key).anchors : [L.objectives.find(o => o.id === key).anchor];
  return anchors.flatMap(a => ['x', 'y'].map(axis => ({ axis, edge: a[axis].edge, text: fmtLen(a[axis].d, units) })));
};
const sortT = (list) => list.map(p => `${p.axis}|${p.edge}|${p.text}`).sort();

// ---------------------------------------------------------------------------------------------------------------
test('the map is drawn upright (portrait, as the Event Companion): taller than wide; width and height convert both ways', () => {
  assert.deepEqual(CARD, { w: 44, h: 60 });
  for (const [w, opts] of [[545, {}], [388, {}], [250, { padPx: 18 }], [112, { mini: true }], [360, { view: { x: 3, y: 5, w: 16, h: 10 }, padPx: 14 }]]) {
    const h = mapHeightPx(w, opts);
    if (!opts.view) assert.ok(h > w, `${w} px wide: ${h} px tall`);
    assert.ok(Math.abs(mapWidthPx(h, opts) - w) < 1e-9, `${w} -> ${h} -> ${mapWidthPx(h, opts)}`);
  }
  // the 44" edges are the map's top and bottom: the svg is 60 / 44 as tall as wide, less its margin
  assert.ok(Math.abs((mapHeightPx(545) - 2 * PAD_PX) / (545 - 2 * PAD_PX) - 60 / 44) < 1e-9);
  const svg = draw(cardLayout(SAMPLE), { widthPx: 545 });
  assert.ok(+svg.attrs.height > +svg.attrs.width && viewBoxOf(svg).h > viewBoxOf(svg).w);
});

test('there are layouts to draw, and the sample is one of them', () => {
  assert.ok(IDS.length >= 30, `${IDS.length} layouts`);
  assert.ok(IDS.includes(SAMPLE));
  assert.equal(ownerOf(7), 'f7');
  assert.equal(ownerOf('obj_x'), 'o:obj_x');
  assert.equal(ownerOf(null), null);
});

test('every layout is drawn whole: well-formed, every terrain area with its number and its walls', () => {
  for (const id of IDS) {
    const L = cardLayout(id);
    const svg = draw(L, { widthPx: 720 });
    assert.equal(svg.tag, 'svg');
    assert.equal(svg.attrs.xmlns, 'http://www.w3.org/2000/svg');
    assert.equal(svg.attrs.role, 'img');
    assert.ok(svg.attrs['aria-label'].length > 10);
    const vb = viewBoxOf(svg), W = +svg.attrs.width, H = +svg.attrs.height;
    assert.equal(W, 720);
    assert.ok(Math.abs(H - mapHeightPx(720)) < 0.02, `${id}: height ${H} vs ${mapHeightPx(720)}`);
    assert.ok(Math.abs(vb.w / vb.h - W / H) < 1e-3, `${id}: the viewBox and the size have one aspect`);
    assert.ok(vb.x < 0 && vb.y < 0 && vb.x + vb.w > CARD.w && vb.y + vb.h > CARD.h, `${id}: the whole table is in view, with a margin`);
    // the table, its border, the grid
    assert.equal(byClass(svg, 'tm-mat').length, 1);
    assert.equal(byClass(svg, 'tm-border').length, 1);
    assert.equal(byClass(svg, 'tm-gridlines').length, 1);
    // every terrain area, its category and its walls (one shape per feature, in the feature's category)
    const fps = byClass(svg, 'tm-fp');
    assert.deepEqual(fps.map(g => +g.attrs['data-no']).sort(byNo), L.footprints.map(f => f.no).sort(byNo), id);
    for (const f of L.footprints) {
      const g = fps.find(x => +x.attrs['data-no'] === f.no);
      assert.ok(hasClass(g, `cat-${f.category}`), `${id} piece ${f.no}: cat-${f.category}`);
      assert.equal(byClass(g, 'tm-area').length, 1);
      const walls = byClass(g, 'tm-wall');
      assert.equal(walls.length, f.features.length, `${id} piece ${f.no}: one wall shape per feature`);
      walls.forEach((w, i) => assert.ok(hasClass(w, f.features[i].category), `${id} piece ${f.no}: wall ${i} is ${f.features[i].category}`));
      assert.equal(byClass(g, 'tm-halo').length, 0, 'no halo when nothing is selected');
    }
    // a number badge for every piece: 1..N, each once
    const badges = byClass(svg, 'tm-badge');
    assert.deepEqual(badges.map(b => Number(textOf(b))).sort(byNo), L.footprints.map(f => f.no).sort(byNo), `${id}: badges`);
    assert.deepEqual(badges.map(b => Number(b.attrs['data-no'])).sort(byNo), L.footprints.map(f => f.no).sort(byNo));
    // nothing selected and Measurements off: no measurements; the table's edge lengths
    assert.equal(byClass(svg, 'tm-tape').length, 0, `${id}: no tapes`);
    assert.equal(byClass(svg, 'tm-pill').length, 0, `${id}: no labels`);
    assert.deepEqual(byClass(svg, 'tm-edge-len').map(textOf).sort(), ['44"', '44"', '60"', '60"']);
  }
});

test('number badges sit on their own piece and clear of the objective markers', () => {
  for (const id of IDS) {
    const L = cardLayout(id);
    // (the map's widths in the app: a portrait tablet, a desktop, a tablet held sideways, a phone, a phone held sideways)
    for (const widthPx of [776, 545, 450, 388, SIDEWAYS_W]) {
      const r = 9.5 / ((widthPx - 2 * padFor(widthPx)) / CARD.w);
      for (const f of L.footprints) {
        const [X, Y] = badgeSpot(f, L.objectives, r);
        assert.ok(inPoly(X, Y, f.poly), `${id} piece ${f.no}: its badge is on it`);
        for (const ob of L.objectives) assert.ok(Math.hypot(ob.x - X, ob.y - Y) >= r + MARKER_R, `${id} piece ${f.no}: badge clear of ${ob.id}`);
      }
    }
  }
});

test('the grid: 6" lines from the centre lines, stronger every 12", the centre lines dashed on their own (none under them)', () => {
  const svg = draw(cardLayout(SAMPLE), { widthPx: 545 });
  // [axis, value] of each line of a path ("M6 0V60": a vertical line at x = 6; "M0 6H44": a horizontal one at y = 6)
  const linesOf = (cls) => [...byClass(svg, cls)[0].attrs.d.matchAll(/M([-\d.]+) ([-\d.]+)([VH])/g)].map(m => (m[3] === 'V' ? `x${m[1]}` : `y${m[2]}`));
  const six = linesOf('tm-grid'), twelve = linesOf('tm-grid12'), centre = linesOf('tm-centre');
  assert.deepEqual(centre, [`x${CARD.w / 2}`, `y${CARD.h / 2}`], 'the centre lines: 22" across, 30" down');
  // (counted from the centre lines: the same from either end, as the 180° turn that maps every layout onto itself)
  assert.deepEqual(twelve, ['x10', 'x34', 'y6', 'y18', 'y42', 'y54']);
  assert.deepEqual(six, ['x4', 'x16', 'x28', 'x40', 'y12', 'y24', 'y36', 'y48'], 'every 6" line, but the 12" ones and the centre lines');
  for (const v of [...six, ...twelve]) {
    const a = v[0], x = Number(v.slice(1)), size = a === 'x' ? CARD.w : CARD.h;
    assert.ok([...six, ...twelve].includes(`${a}${size - x}`), `${v} has its 180° twin`);
  }
});

test('a point\'s number (1, 2) sits off the piece\'s tape lines and clear of its labels', () => {
  const problems = [];
  for (const id of IDS) {
    const L = cardLayout(id);
    for (const f of L.footprints.filter(x => x.anchors.length > 1)) {
      for (const widthPx of [545, 776]) {
        const svg = draw(L, { widthPx, selected: f.no });
        const pins = byClass(svg, 'tm-pin').map(p => p.kids[0]), pills = pillsOf(svg);
        if (pins.length !== 2) { problems.push(`${id} ${f.no} (${widthPx}px): ${pins.length} numbers`); continue; }
        for (const c of pins) {
          const Q = [+c.attrs.cx, +c.attrs.cy], r = +c.attrs.r;
          for (const a of f.anchors) {
            const [X, Y] = anchorPoint(a);
            const toX = a.x.edge === 'left' ? 0 : CARD.w, toY = a.y.edge === 'top' ? 0 : CARD.h;
            // (the x tape runs along y = Y from X to its edge; the y tape along x = X)
            const onX = Math.abs(Q[1] - Y) < r && Q[0] >= Math.min(X, toX) - r && Q[0] <= Math.max(X, toX) + r;
            const onY = Math.abs(Q[0] - X) < r && Q[1] >= Math.min(Y, toY) - r && Q[1] <= Math.max(Y, toY) + r;
            if (onX || onY) problems.push(`${id} ${f.no} (${widthPx}px): a number on the ${onX ? 'x' : 'y'} tape of the point at ${fmtLen(a.x.d, 'in')} / ${fmtLen(a.y.d, 'in')}`);
          }
          for (const p of pills) if (overlapArea(p.box, circleBox(c)) > 1e-6) problems.push(`${id} ${f.no} (${widthPx}px): ${p.text} on a number`);
        }
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('tapes run square from each anchor to its nearest table edge, as long as the anchor says', () => {
  for (const id of IDS) {
    const L = cardLayout(id);
    const list = tapes(L, { measure: 'all' });
    assert.equal(new Set(list.map(t => t.key)).size, list.length, `${id}: each tape once`);
    for (const t of list) {
      assert.ok(t.owners.length >= 1);
      if (t.axis === 'x') {
        assert.ok(Math.abs(t.from[1] - t.to[1]) < 1e-9, `${id}: an x tape is horizontal`);
        assert.equal(t.to[0], t.edge === 'left' ? 0 : CARD.w);
        assert.ok(Math.abs(Math.abs(t.to[0] - t.from[0]) - t.d) < 0.01, `${id}: ${t.key} length`);
        assert.ok(t.d <= CARD.w / 2 + 0.01, `${id}: the nearest long edge (left or right)`);
      } else {
        assert.ok(Math.abs(t.from[0] - t.to[0]) < 1e-9, `${id}: a y tape is vertical`);
        assert.equal(t.to[1], t.edge === 'top' ? 0 : CARD.h);
        assert.ok(Math.abs(Math.abs(t.to[1] - t.from[1]) - t.d) < 0.01, `${id}: ${t.key} length`);
        assert.ok(t.d <= CARD.h / 2 + 0.01, `${id}: the nearest short edge (top or bottom)`);
      }
    }
    // every anchor of every piece and objective is measured
    for (const f of L.footprints) {
      for (const a of f.anchors) {
        // (two pieces sharing a corner share its tapes: the same to 0.05", or - tapes() merges the same line to 0.05"
        // when it reads the same - a corner 0.05" from the other piece's, its distance printed the same)
        for (const axis of ['x', 'y']) assert.ok(list.some(t => t.owners.includes(`f${f.no}`) && t.axis === axis && t.edge === a[axis].edge && (Math.abs(t.d - a[axis].d) <= 0.05 || (Math.abs(t.d - a[axis].d) <= 0.1 && fmtLen(t.d, 'in') === fmtLen(a[axis].d, 'in')))), `${id} piece ${f.no} ${axis}`);
      }
    }
    for (const ob of L.objectives) assert.ok(list.some(t => t.owners.includes(`o:${ob.id}`)), `${id} ${ob.id}`);
    assert.ok(!tapes(L, { measure: 'all', objectives: false }).some(t => t.owners.some(o => o.startsWith('o:'))), 'objectives off: no objective tapes');
    assert.deepEqual(tapes(L, { measure: 'none', selected: L.footprints[0].no }), []);
  }
});

test('measurements: none by default, the selected piece\'s own, every piece\'s with Measurements on', () => {
  const L = cardLayout(SAMPLE);
  for (const f of L.footprints) {
    const svg = draw(L, { widthPx: 720, selected: f.no });
    const pills = pillsOf(svg), lines = byClass(svg, 'tm-tape');
    assert.equal(lines.length, 2 * f.anchors.length, `piece ${f.no}: two tapes per anchor`);
    assert.equal(pills.length, lines.length, `piece ${f.no}: a label per tape`);
    for (const p of pills) { assert.ok(p.owners.includes(`f${f.no}`), `piece ${f.no}: only its own labels`); assert.ok(p.sel); }
    for (const t of lines) assert.ok(hasClass(t, 'sel'));
    // the selected piece: its halo, its badge, its anchors (numbered 1 and 2 when there are two)
    assert.deepEqual(byClass(svg, 'tm-halo').length, 1);
    assert.deepEqual(byClass(svg, 'tm-fp').filter(g => hasClass(g, 'sel')).map(g => +g.attrs['data-no']), [f.no]);
    assert.deepEqual(byClass(svg, 'tm-badge').filter(g => hasClass(g, 'sel')).map(g => +g.attrs['data-no']), [f.no]);
    assert.equal(byClass(svg, 'tm-anchor').length, f.anchors.length);
    const anchorAt = byClass(svg, 'tm-anchor').map(c => [+c.attrs.cx, +c.attrs.cy]);
    f.anchors.forEach((a, i) => { const [X, Y] = anchorPoint(a); assert.ok(Math.hypot(anchorAt[i][0] - X, anchorAt[i][1] - Y) < 0.01, `piece ${f.no}: anchor ${i + 1} drawn at its point`); });
    const pins = byClass(svg, 'tm-pin');
    assert.deepEqual(pins.map(textOf), f.anchors.length > 1 ? ['1', '2'] : []);
    // Measurements off for good: nothing
    const none = draw(L, { widthPx: 720, selected: f.no, measure: 'none' });
    assert.equal(byClass(none, 'tm-tape').length + byClass(none, 'tm-pill').length, 0);
  }
  // Measurements on: every piece's and every objective's, the selected one's marked
  const sel = L.footprints[3].no;
  const svg = draw(L, { widthPx: 720, measure: 'all', selected: sel });
  assert.ok(hasClass(svg, 'measure-all'));
  const pills = pillsOf(svg);
  for (const f of L.footprints) assert.ok(pills.some(p => p.owners.includes(`f${f.no}`)), `piece ${f.no} measured`);
  for (const ob of L.objectives) assert.ok(pills.some(p => p.owners.includes(`o:${ob.id}`)), `${ob.id} measured`);
  for (const p of pills) assert.equal(p.sel, p.owners.includes(`f${sel}`), `only the selected piece's labels stand out (${p.owners})`);
  assert.equal(pills.length, tapes(L, { measure: 'all', selected: sel }).length);
  // objectives off: their markers and their tapes go
  const noObj = draw(L, { widthPx: 720, measure: 'all', objectives: false });
  assert.ok(!pillsOf(noObj).some(p => p.owners.some(o => o.startsWith('o:'))));
});

test('the labels carry the measurements of layout.mjs, in each unit (a turned piece, on the map and in its close-up)', () => {
  const L = cardLayout(SAMPLE);
  const f = L.footprints.find(x => !x.axisAligned && x.anchors.length === 2);
  assert.ok(f, 'the sample has a turned piece');
  const seen = new Set();
  for (const units of ['in', 'in8', 'cm']) {
    const want = expectedOf(L, f.no, units);
    const svg = draw(L, { widthPx: 720, selected: f.no, units });
    const pills = pillsOf(svg);
    assert.deepEqual(sortT(pills), sortT(want), `${units}: the map's labels`);
    for (const p of pills) {
      const a = f.anchors.find(x => x[p.axis].edge === p.edge && fmtLen(x[p.axis].d, units) === p.text);
      assert.ok(a && Math.abs(p.d - a[p.axis].d) < 0.01, `${units}: data-d ${p.d}`);
    }
    if (units === 'cm') for (const p of pills) assert.match(p.text, /cm$/);
    // the tape lines: from the anchor, square to the edge
    for (const g of byClass(svg, 'tm-tape')) {
      const d = g.kids[0].attrs.d.match(/^M([-\d.]+) ([-\d.]+)L([-\d.]+) ([-\d.]+)/).slice(1).map(Number);
      assert.ok(f.anchors.some(a => { const [X, Y] = anchorPoint(a); return Math.hypot(d[0] - X, d[1] - Y) < 0.01; }), 'a tape starts on an anchor');
      if (g.attrs['data-axis'] === 'x') assert.ok([0, CARD.w].includes(d[2]) && Math.abs(d[3] - d[1]) < 0.01);
      else assert.ok([0, CARD.h].includes(d[3]) && Math.abs(d[2] - d[0]) < 0.01);
    }
    pills.forEach(p => seen.add(p.text));
    // the close-up: the piece in view, the same numbers (a tape running off it says which way its edge is)
    const view = closeUpView(L, f.no, { aspect: 1.6 });
    for (const [x, y] of f.poly) assert.ok(x >= view.x - 1e-9 && x <= view.x + view.w + 1e-9 && y >= view.y - 1e-9 && y <= view.y + view.h + 1e-9, 'the piece is in its close-up');
    const cu = draw(L, { view, widthPx: 360, padPx: 14, selected: f.no, focus: true, units });
    assert.deepEqual(sortT(pillsOf(cu).map(p => ({ ...p, text: p.text.replace(/^[←↑↓] /, '').replace(/ →$/, '') }))), sortT(want), `${units}: the close-up's labels`);
    assert.equal(byClass(cu, 'tm-edge-len').length, 0, 'no edge lengths on a close-up');
    for (const g of byClass(cu, 'tm-fp')) assert.equal(hasClass(g, 'ctx'), +g.attrs['data-no'] !== f.no, 'the other pieces fade');
  }
  assert.ok(seen.size >= 8, `the units change the labels (${[...seen].join(', ')})`);
});

test('an objective selected: its area(s) ringed as selected, its own measurements (even with the layer off)', () => {
  const L = cardLayout(SAMPLE);
  for (const ob of L.objectives) {
    for (const objectives of [true, false]) {
      const svg = draw(L, { widthPx: 720, selected: ob.id, objectives });
      const objs = byClass(svg, 'tm-obj');
      assert.equal(objs.length, objectives ? L.objectives.length : 1);
      assert.deepEqual(objs.filter(g => hasClass(g, 'sel')).map(g => g.attrs['data-obj']), [ob.id]);
      assert.deepEqual(byClass(svg, 'tm-objarea').filter(r => hasClass(r, 'sel')).map(r => r.attrs['data-for']), ob.hostNos.map(() => ob.id));
      assert.deepEqual(sortT(pillsOf(svg)), sortT(expectedOf(L, ob.id, 'in')));
    }
    // its close-up shows its whole terrain area(s)
    const v = closeUpView(L, ob.id, { aspect: 1.6 });
    for (const no of ob.hostNos) for (const [x, y] of L.footprints.find(f => f.no === no).poly) assert.ok(x >= v.x - 1e-6 && x <= v.x + v.w + 1e-6 && y >= v.y - 1e-6 && y <= v.y + v.h + 1e-6, `${ob.id}: area ${no} in its close-up`);
  }
});

test('an objective on no terrain area (11e 14.01.01): the 40 mm marker with its 3" range', () => {
  const L = cardLayout(SAMPLE);
  const ob = { ...L.objectives[0], hostNos: [] };
  const M = { ...L, objectives: [ob, ...L.objectives.slice(1)] };
  const g = byClass(draw(M, { widthPx: 720 }), 'tm-obj').find(e => e.attrs['data-obj'] === ob.id);
  assert.ok(hasClass(g, 'marker') && !hasClass(g, 'terrain'));
  const range = byClass(g, 'tm-obj-range')[0], mark = byClass(g, 'tm-obj-mark')[0];
  assert.ok(Math.abs(+range.attrs.r - OBJECTIVE_RANGE) < 0.01, `3" control range from the marker (${range.attrs.r})`);
  assert.ok(Math.abs(+mark.attrs.r - MARKER_R) < 0.01 && Math.abs(+mark.attrs.cx - ob.x) < 0.01 && Math.abs(+mark.attrs.cy - ob.y) < 0.01);
});

test('insetPoly: a convex piece moved in on every side', () => {
  const rect = [[0, 0], [10, 0], [10, 6], [0, 6]];
  assert.deepEqual(insetPoly(rect, 1).map(p => p.map(v => Math.round(v * 1e6) / 1e6)), [[1, 1], [9, 1], [9, 5], [1, 5]]);
  // either winding
  assert.deepEqual(insetPoly([...rect].reverse(), 1).map(p => p.map(v => Math.round(v * 1e6) / 1e6)), [[1, 5], [9, 5], [9, 1], [1, 1]]);
  // a trapezoid: every side 0.5 in (distance from each new corner to the old sides)
  const trap = [[0, 0], [8, 0], [5, 11.5], [3, 11.5]];
  const t = insetPoly(trap, 0.5);
  const distTo = ([x, y], a, b) => Math.abs((b[0] - a[0]) * (a[1] - y) - (a[0] - x) * (b[1] - a[1])) / Math.hypot(b[0] - a[0], b[1] - a[1]);
  t.forEach((p, i) => {
    assert.ok(inPoly(p[0], p[1], trap));
    for (const [a, b] of [[trap[(i + 3) % 4], trap[i]], [trap[i], trap[(i + 1) % 4]]]) assert.ok(Math.abs(distTo(p, a, b) - 0.5) < 1e-9);
  });
  // too small for it: the piece itself
  assert.deepEqual(insetPoly(rect, 4), rect);
  assert.deepEqual(insetPoly(rect, 0), rect);
});

test('zones and objectives are layers that can be turned off', () => {
  for (const id of IDS) {
    const L = cardLayout(id);
    const on = draw(L, { widthPx: 600 });
    const zones = byClass(on, 'tm-zone');
    assert.equal(zones.length, L.zones.length, `${id}: zones`);
    assert.deepEqual(zones.map(z => z.attrs['data-player']).sort(), L.zones.map(z => String(z.player)).sort());
    // (coloured as the Event Companion's zones, by tint: layout.mjs; not by player)
    for (const z of zones) {
      const want = L.zones.find(q => String(q.player) === z.attrs['data-player']);
      assert.ok(hasClass(z, `z${want.tint}`) && z.attrs['data-tint'] === String(want.tint), `${id}: zone of player ${want.player} drawn as tint ${want.tint}`);
    }
    const objs = byClass(on, 'tm-obj');
    assert.equal(objs.length, L.objectives.length, `${id}: objectives`);
    for (const g of objs) {
      const ob = L.objectives.find(o => o.id === g.attrs['data-obj']);
      assert.ok(hasClass(g, `role-${ob.role}`));
      // 11e 14.01: every official objective is a terrain objective (its point in a terrain area, which IS the
      // objective): no 40 mm marker and no 3" range; its point is marked
      assert.ok(isTerrainObjective(ob) && hasClass(g, 'terrain'), `${id} ${ob.id}: a terrain objective`);
      assert.equal(byClass(g, 'tm-obj-range').length + byClass(g, 'tm-obj-mark').length, 0, `${id} ${ob.id}: no marker or 3" range`);
      const pt = byClass(g, 'tm-obj-pt')[0];
      assert.ok(Math.abs(+pt.attrs.cx - ob.x) < 0.01 && Math.abs(+pt.attrs.cy - ob.y) < 0.01, `${id} ${ob.id}: its point`);
    }
    // ...and its terrain area(s) carry the objective's ring, inside the area; no other area does
    for (const g of byClass(on, 'tm-fp')) {
      const no = Number(g.attrs['data-no']), f = L.footprints.find(x => x.no === no), host = L.objectives.find(o => o.hostNos.includes(no));
      const ring = byClass(g, 'tm-objarea');
      assert.equal(ring.length, host ? 1 : 0, `${id} area ${no}: ${host ? `ringed as ${host.id}` : 'no ring'}`);
      if (!host) continue;
      assert.ok(hasClass(ring[0], `role-${host.role}`) && ring[0].attrs['data-for'] === host.id);
      const P = ring[0].attrs.points.split(' ').map(q => q.split(',').map(Number));
      assert.ok(P.every(([x, y]) => inPoly(x, y, f.poly)), `${id} area ${no}: the ring is inside the area`);
    }
    const off = draw(L, { widthPx: 600, zones: false, objectives: false });
    assert.equal(byClass(off, 'tm-zones').length + byClass(off, 'tm-zone').length, 0, `${id}: zones off`);
    assert.equal(byClass(off, 'tm-obj').length + byClass(off, 'tm-objarea').length, 0, `${id}: objectives off`);
    assert.equal(byClass(off, 'tm-fp').length, L.footprints.length, 'the terrain stays');
    const noWalls = draw(L, { widthPx: 600, walls: false });
    assert.equal(byClass(noWalls, 'tm-wall').length, 0);
  }
});

test('placed pieces are marked done; a mini-map is a thumbnail', () => {
  const L = cardLayout(SAMPLE);
  const placed = [L.footprints[0].no, L.footprints[4].no];
  const svg = draw(L, { widthPx: 720, placed });
  assert.deepEqual(byClass(svg, 'tm-badge').filter(g => hasClass(g, 'done')).map(g => +g.attrs['data-no']).sort(byNo), [...placed].sort(byNo));
  assert.deepEqual(byClass(svg, 'tm-fp').filter(g => hasClass(g, 'done')).map(g => +g.attrs['data-no']).sort(byNo), [...placed].sort(byNo));
  for (const id of IDS) {
    const M = cardLayout(id);
    const mini = draw(M, { mini: true, widthPx: 300, selected: M.footprints[0].no, measure: 'all' });
    assert.ok(hasClass(mini, 'mini'));
    assert.ok(Math.abs(+mini.attrs.height - mapHeightPx(300, { mini: true })) < 0.02);
    for (const c of ['tm-badge', 'tm-tape', 'tm-pill', 'tm-edge-len', 'tm-gridlines', 'tm-pin', 'tm-anchor']) assert.equal(byClass(mini, c).length, 0, `${id}: no ${c} on a mini-map`);
    assert.equal(byClass(mini, 'tm-fp').length, M.footprints.length);
    assert.equal(byClass(mini, 'tm-zone').length, M.zones.length);
  }
});

test('close-ups: on the table, the piece and its anchors in view, the asked shape', () => {
  for (const id of IDS) {
    const L = cardLayout(id);
    for (const key of keysOf(L)) {
      const v = closeUpView(L, key, { aspect: 1.6 });
      assert.ok(v.x >= -0.75 - 1e-9 && v.y >= -0.75 - 1e-9 && v.x + v.w <= CARD.w + 0.75 + 1e-9 && v.y + v.h <= CARD.h + 0.75 + 1e-9, `${id} ${key}: on the table`);
      const pts = typeof key === 'number' ? L.footprints.find(f => f.no === key).anchors.map(anchorPoint) : [[L.objectives.find(o => o.id === key).x, L.objectives.find(o => o.id === key).y]];
      for (const [x, y] of pts) assert.ok(x >= v.x && x <= v.x + v.w && y >= v.y && y <= v.y + v.h, `${id} ${key}: anchor in view`);
      const clamped = v.w >= CARD.w + 1.5 - 1e-6 || v.h >= CARD.h + 1.5 - 1e-6;
      if (!clamped) assert.ok(Math.abs(v.w / v.h - 1.6) < 1e-6, `${id} ${key}: aspect ${v.w / v.h}`);
    }
    assert.equal(closeUpView(L, 999), null);
  }
});

// The selected piece's labels are what a person reads while placing it: on a tablet- or desktop-sized map they must
// not cover each other, a pin, a number or the table's edge lengths, nor sit on the other tape of the same piece (its
// numbers would read swapped); on a phone-sized map (upright, or held sideways: the smallest map, its labels largest against the
// table) and in a close-up they must at least not cover each other, and stay in the drawing.
test('the selected piece\'s labels read cleanly (every piece and objective of every layout)', () => {
  const problems = [];
  for (const id of IDS) {
    const L = cardLayout(id);
    for (const key of keysOf(L)) {
      const own = tapes(L, { measure: 'selected', selected: key });
      for (const [kind, widthPx, strict] of [['map', 545, true], ['map', 450, true], ['map', 388, false], ['map', SIDEWAYS_W, false], ['close-up', 360, true]]) {
        const view = kind === 'close-up' ? closeUpView(L, key, { aspect: 1.6 }) : null;
        const svg = draw(L, { widthPx, view, padPx: view ? 14 : padFor(widthPx), selected: key, focus: !!view });
        const pills = pillsOf(svg), vb = viewBoxOf(svg), where = `${id} ${key} (${kind}, ${widthPx}px)`;
        if (pills.length !== own.length) problems.push(`${where}: ${pills.length} labels for ${own.length} tapes`);
        // its own numbers, to the last digit (also where a tape is shared with a neighbour)
        const texts = sortT(pills.map(p => ({ ...p, text: p.text.replace(/^[←↑↓] /, '').replace(/ →$/, '') })));
        if (JSON.stringify(texts) !== JSON.stringify(sortT(expectedOf(L, key, 'in')))) problems.push(`${where}: labels ${texts} are not its own`);
        for (let i = 0; i < pills.length; i++) {
          const p = pills[i];
          if (!within(p.box, vb)) problems.push(`${where}: ${p.text} outside the drawing`);
          for (let j = i + 1; j < pills.length; j++) if (overlapArea(p.box, pills[j].box) > 1e-6) problems.push(`${where}: ${p.text} covers ${pills[j].text}`);
          if (!strict) continue;
          for (const pin of byClass(svg, 'tm-pin')) if (overlapArea(p.box, circleBox(pin.kids[0])) > 1e-6) problems.push(`${where}: ${p.text} covers pin ${textOf(pin)}`);
          for (const b of byClass(svg, 'tm-badge')) { const c = circleBox(b.kids[0]); if (overlapArea(p.box, c) > 0.15 * c.w * c.h) problems.push(`${where}: ${p.text} covers badge ${textOf(b)}`); }
          for (const e of edgeLensOf(svg)) if (coversEdgeLen(p.box, e)) problems.push(`${where}: ${p.text} covers the edge length ${e.text}`);
          if (kind === 'map') {
            for (const t of own) {
              if (t.axis === p.axis && t.edge === p.edge && Math.abs(t.d - p.d) < 0.01) continue;
              if (meets(t.from, t.to, p.box)) problems.push(`${where}: ${p.text} sits on the ${t.axis} tape ${fmtLen(t.d, 'in')}`);
            }
          }
        }
      }
    }
  }
  assert.deepEqual(problems, []);
});

// ---------------------------------------------------------------------------------------------------------------
// Every piece's measurements at once (Measurements on, the printed sheet): legible (reviews H1, G6, G4)

/** The faults of a drawing with every tape: labels on labels, on a number badge or a point's number, on the table's
 *  edge lengths (the 44" at the top and bottom, the 60" at the sides: which way up the map is), outside the drawing,
 *  or on another tape's line while not on their own (they would read as that tape's number). small: a phone's map,
 *  where the selected piece's labels - always drawn - may have no clear spot: one may then sit beside its own line on
 *  the piece's other line (both blue, both labelled), never on another piece's. */
function labelFaults(svg, where, { small = false } = {}) {
  const out = [];
  const pills = pillsOf(svg), vb = viewBoxOf(svg);
  const edgeLens = edgeLensOf(svg);
  // the lines drawn: [owners, axis, edge, d, A, B]
  const lines = byClass(svg, 'tm-tape').map(g => {
    const d = g.kids.find(k => k.tag === 'path').attrs.d, m = d.match(/^M([-\d.]+) ([-\d.]+)L([-\d.]+) ([-\d.]+)/);
    return { owners: g.attrs['data-owner'], axis: g.attrs['data-axis'], edge: g.attrs['data-edge'], d: Number(g.attrs['data-d']), A: [+m[1], +m[2]], B: [+m[3], +m[4]] };
  });
  const badges = byClass(svg, 'tm-badge').map(b => ({ no: textOf(b), c: circleBox(b.kids[0]) }));
  const pins = byClass(svg, 'tm-pin').map(p => circleBox(p.kids[0]));
  pills.forEach((p, i) => {
    if (!within(p.box, vb)) out.push(`${where}: ${p.text} outside the drawing`);
    for (let j = i + 1; j < pills.length; j++) if (overlapArea(p.box, pills[j].box) > 1e-6) out.push(`${where}: ${p.text} covers ${pills[j].text}`);
    // (mapview keeps a label off 8% of a number's square, a corner of it at most: 10% here, for the markup's rounding)
    for (const b of badges) if (overlapArea(p.box, b.c) > 0.1 * b.c.w * b.c.h) out.push(`${where}: ${p.text} covers number ${b.no}`);
    for (const c of pins) if (overlapArea(p.box, c) > 1e-6) out.push(`${where}: ${p.text} covers a point's number`);
    for (const e of edgeLens) if (coversEdgeLen(p.box, e)) out.push(`${where}: ${p.text} covers the edge length ${e.text}`);
    // (its own line; a piece whose two points are as far from the same edge has two lines that read the same: either)
    const own = lines.filter(l => l.owners === p.owners.join(' ') && l.axis === p.axis && l.edge === p.edge && Math.abs(l.d - p.d) < 1e-6);
    if (!own.length) { out.push(`${where}: ${p.text} has no line`); return; }
    if (own.some(l => meets(l.A, l.B, p.box))) return; // (on its own line: where two lines cross it still reads as its own)
    for (const l of lines) {
      if (own.includes(l) || !meets(l.A, l.B, p.box)) continue;
      if (small && p.sel && l.owners === p.owners.join(' ')) continue;
      out.push(`${where}: ${p.text} (${p.owners}) sits on ${l.owners}'s ${l.axis} line`);
    }
  });
  return out;
}

test('Measurements on, on a phone: no label covers another label, a number, the edge lengths or another tape\'s line (cull)', () => {
  const problems = [];
  let shown = 0, total = 0;
  for (const id of IDS) {
    const L = cardLayout(id);
    // (a phone held sideways, phones, a tablet held sideways, a desktop, a portrait tablet: the portrait map's widths)
    for (const widthPx of [SIDEWAYS_W, 366, 388, 430, 450, 545, 776]) {
      for (const selected of [L.footprints[0].no, L.objectives[0].id]) {
        const svg = draw(L, { widthPx, padPx: padFor(widthPx), measure: 'all', selected, cull: true });
        const where = `${id} ${selected} (${widthPx}px)`;
        problems.push(...labelFaults(svg, where, { small: widthPx < 452 }));
        const pills = pillsOf(svg), n = Number(svg.attrs['data-tapes']), hidden = Number(svg.attrs['data-hidden']);
        // every tape is drawn or counted as left out; the selected piece's own are always drawn
        if (pills.length + hidden !== n || n !== tapes(L, { measure: 'all', selected }).length) problems.push(`${where}: ${pills.length} drawn + ${hidden} left out != ${n} tapes`);
        if (byClass(svg, 'tm-tape').length !== pills.length) problems.push(`${where}: a line without its label, or a label without its line`);
        const mine = sortT(pills.filter(p => p.owners.includes(ownerOf(selected))).map(p => ({ ...p, text: p.text })));
        if (JSON.stringify(mine) !== JSON.stringify(sortT(expectedOf(L, selected, 'in')))) problems.push(`${where}: the selected piece's labels ${mine}`);
        if (widthPx === 366) { shown += pills.length; total += n; }
      }
    }
  }
  assert.deepEqual(problems, []);
  // most of them still fit on the smallest phone
  assert.ok(shown / total > 0.7, `${shown} of ${total} labels shown at 366 px`);
});

test('every measurement at print size (and a large screen): all drawn, none on another label, a number, an edge length or another line', () => {
  const problems = [];
  for (const id of IDS) {
    const L = cardLayout(id);
    // (the printed sheet draws it 800 px wide; a portrait tablet's map is about 776, a 1080p desktop's about 653)
    for (const widthPx of [800, 776, 653]) {
      const svg = draw(L, { widthPx, measure: 'all' });
      if (pillsOf(svg).length !== tapes(L, { measure: 'all' }).length || svg.attrs['data-hidden'] !== '0') problems.push(`${id} (${widthPx}px): not every tape drawn`);
      problems.push(...labelFaults(svg, `${id} (${widthPx}px)`));
    }
  }
  assert.deepEqual(problems, []);
});

test('a label shared by two pieces reads as each one\'s own number, in every unit', () => {
  const problems = [];
  for (const id of IDS) {
    const L = cardLayout(id);
    const own = new Map(); // owner -> its own tapes
    for (const f of L.footprints) own.set(`f${f.no}`, tapes(L, { measure: 'selected', selected: f.no }));
    for (const ob of L.objectives) own.set(`o:${ob.id}`, tapes(L, { measure: 'selected', selected: ob.id }));
    for (const units of ['in', 'in8', 'cm']) {
      for (const t of tapes(L, { measure: 'all', units })) {
        if (t.owners.length < 2) continue;
        const line = t.axis === 'x' ? t.from[1] : t.from[0];
        for (const o of t.owners) {
          const mine = own.get(o).find(u => u.axis === t.axis && u.edge === t.edge && Math.abs((u.axis === 'x' ? u.from[1] : u.from[0]) - line) <= 0.05);
          if (!mine || fmtLen(mine.d, units) !== fmtLen(t.d, units)) problems.push(`${id} ${units}: ${o}'s ${t.axis} ${fmtLen(mine?.d ?? NaN, units)} drawn as ${fmtLen(t.d, units)}`);
        }
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('paint order: the other labels, then the numbers over them, then the selected piece\'s labels and points on top', () => {
  const L = cardLayout(SAMPLE);
  const svg = draw(L, { widthPx: 720, measure: 'all', selected: samplePieceNo(L) });
  const order = svg.kids.map(k => k.attrs.class ?? k.tag);
  const at = (c) => order.indexOf(c);
  assert.ok(at('tm-tapes') >= 0 && at('tm-tapes') < at('tm-pills') && at('tm-pills') < at('tm-badges') && at('tm-badges') < at('tm-pills tm-pills-sel') && at('tm-pills tm-pills-sel') < at('tm-anchors'), order.join(' > '));
  assert.ok(pillsOf(byClass(svg, 'tm-pills-sel')[0]).every(p => p.sel) && byClass(svg, 'tm-pills')[0].kids.every(k => !hasClass(k, 'sel')));
  // the selected piece's lines are drawn last of the lines
  const tl = byClass(svg, 'tm-tapes')[0].kids;
  assert.ok(tl.findIndex(k => hasClass(k, 'sel')) > tl.findLastIndex(k => !hasClass(k, 'sel')));
});
function samplePieceNo(L) { return (L.footprints.find(f => !f.axisAligned && f.anchors.length === 2) ?? L.footprints[0]).no; }

test('a phone held upright numbers the points (1, 2) on the map too; a phone held sideways leaves them to the close-up', () => {
  // (a map about 388 px wide, 7.5 px to the inch; a point's number gives way only where the piece's labels would then
  // have no clean arrangement, and the card and the close-up number them anyway)
  let two = 0, numbered = 0;
  for (const id of IDS) {
    const L = cardLayout(id);
    for (const f of L.footprints.filter(x => x.anchors.length > 1)) {
      two++;
      const svg = mapSvg(L, { widthPx: 388, selected: f.no, cull: true });
      const n = (svg.match(/class="tm-pin"/g) ?? []).length;
      assert.ok(n === 0 || n === 2, `${id} #${f.no}: both points numbered or neither`);
      if (n === 2) numbered++;
      if (f.no === 1) assert.equal((mapSvg(L, { widthPx: SIDEWAYS_W, padPx: 18, selected: f.no, cull: true }).match(/class="tm-pin"/g) ?? []).length, 0, `${id}: sideways`);
    }
  }
  assert.ok(numbered >= 0.95 * two, `${numbered} of ${two} two-point pieces numbered on a phone`);
});

test('Measurements on a map under 6 px to the inch (a phone held sideways): only the selected piece\'s, the rest counted as left out', () => {
  for (const id of IDS.slice(0, 9)) {
    const L = cardLayout(id), f = L.footprints[1];
    const all = tapes(L, { measure: 'all' }).length, own = tapes(L, { measure: 'selected', selected: f.no }).length;
    const small = mapSvg(L, { widthPx: 209, padPx: 18, measure: 'all', selected: f.no, cull: true });
    assert.ok(small.includes('data-sparse="1"'), id);
    assert.equal((small.match(/<g class="tm-pill[ "]/g) ?? []).length, own, `${id}: the selected piece's labels only`);
    assert.ok(small.includes(`data-tapes="${all}" data-hidden="${all - own}"`), `${id}: the rest counted`);
    // (a phone held upright, 7.5 px to the inch, still draws every one that fits; the printed sheet every one)
    const phone = mapSvg(L, { widthPx: 388, measure: 'all', selected: f.no, cull: true });
    assert.ok(!phone.includes('data-sparse') && (phone.match(/<g class="tm-pill[ "]/g) ?? []).length > own, id);
    assert.ok(!mapSvg(L, { widthPx: 209, measure: 'all' }).includes('data-sparse'), `${id}: not culled, never sparse`);
  }
});
