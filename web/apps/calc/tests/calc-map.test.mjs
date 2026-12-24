// One-board S4 gate for the Board's map (src/calcmap.mjs): the map drawn by @w40k/board renderMapSvg under the calc's
// theme = the calc's own previous markup (calcMapSvgReference), element by element, for every layout, both deployment
// zone assignments and every table-photo mode: the same elements in the same order, geometry and stroke sizes x 40
// (board px in the nested <svg>), the same paint. And the map's BoardView = the engine's view of the same layout
// (enginegeo.mjs calcMapView, the S3 gate's), so the calc, the game and the what-if draw one table.
// Run: node --test web/apps/calc/tests/calc-map.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { LAYOUTS } = await import('@w40k/data/terrain-11e');
const M = await import('../src/calcmap.mjs');
const G = await import('../src/enginegeo.mjs');
const { BOARD_COLORS: C, featureFill } = await import('../src/boardview.mjs');

const PAINT = new Set(['fill', 'fill-opacity', 'stroke', 'stroke-opacity', 'data-cat', 'href', 'preserveAspectRatio', 'id', 'opacity']);
const SCALED = new Set(['x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'stroke-width']);

/** The drawn elements (rect, image, polygon, circle) and the #board-map group, in document order, with their attributes. */
function elements(svg) {
  const out = [];
  for (const m of svg.matchAll(/<(rect|image|polygon|circle|g)\b([^>]*?)\/?>/g)) {
    const attrs = Object.fromEntries([...m[2].matchAll(/([\w:-]+)="([^"]*)"/g)].map(a => [a[1], a[2]]));
    if (m[1] === 'g' && attrs.id !== 'board-map') continue;
    out.push({ tag: m[1], attrs });
  }
  return out;
}
const near = (a, b) => Math.abs(a - b) <= 0.011;

/** Compare one reference element (inches) with the shared one (board px; the photo is in a scale(40) layer: inches). */
function same(ref, got, where) {
  assert.equal(got.tag, ref.tag, `${where}: element`);
  const inches = ref.tag === 'image';
  for (const [k, v] of Object.entries(ref.attrs)) {
    const g = got.attrs[k];
    assert.ok(g !== undefined, `${where}: ${ref.tag} ${k} missing (${JSON.stringify(got.attrs)})`);
    if (k === 'points') {
      const a = v.split(' ').map(p => p.split(',').map(Number)), b = g.split(' ').map(p => p.split(',').map(Number));
      assert.equal(b.length, a.length, `${where}: point count`);
      a.forEach((p, i) => assert.ok(near(b[i][0], p[0] * 40) && near(b[i][1], p[1] * 40), `${where}: point ${i} ${p} vs ${b[i]}`));
    } else if (k === 'stroke-dasharray') {
      assert.deepEqual(g.split(' ').map(Number), v.split(' ').map(x => Number(x) * 40), `${where}: dash`);
    } else if (SCALED.has(k) && !inches) {
      assert.ok(near(Number(g), Number(v) * 40), `${where}: ${k} ${v} x 40 vs ${g}`);
    } else if (SCALED.has(k) || PAINT.has(k)) {
      assert.ok(g === v || (Number.isFinite(Number(v)) && Number(g) === Number(v)), `${where}: ${k} ${v} vs ${g}`);
    }
  }
}

test('S4 gate: the Board map through the shared renderer = the calc\'s own markup, every layout, zone and photo mode', () => {
  let n = 0;
  for (const l of LAYOUTS) {
    for (const zoneA of [1, 2]) {
      for (const photo of [null, { href: 'blob:photo-1', mode: 'both' }, { href: 'blob:photo-1', mode: 'photo' }, { href: 'blob:photo-1', mode: 'map' }]) {
        const o = { C, featureFill, zoneA, photo };
        const ref = elements(M.calcMapSvgReference(l, o)), got = elements(M.calcMapSvg(l, o));
        const where = `${l.id} zoneA ${zoneA} photo ${photo?.mode ?? 'none'}`;
        assert.equal(got.length, ref.length, `${where}: ${got.length} elements vs ${ref.length} (${got.map(e => e.tag).join(',').slice(0, 200)})`);
        ref.forEach((e, i) => same(e, got[i], `${where} #${i}`));
        n += ref.length;
      }
    }
  }
  assert.ok(n > 45 * 8 * 50, `elements compared: ${n}`);
});

test('the shared map is a 44 x 60 nested <svg> in board px, with the map group and no units', () => {
  const svg = M.calcMapSvg(LAYOUTS[0], { C, featureFill, zoneA: 1 });
  assert.match(svg, /^<svg [^>]*viewBox="0 0 1760 2400"[^>]*width="44" height="60"/);
  assert.match(svg, /<g class="map" id="board-map" opacity="1">/);
  assert.doesNotMatch(svg, /class="model|data-unit=/, 'no units');
  assert.doesNotMatch(svg, /class="grid"/, 'no grid (the calc has none)');
});

test('the map\'s BoardView (built from terrain-11e) = the engine\'s view of the layout (enginegeo calcMapView)', () => {
  for (const l of LAYOUTS) {
    const a = M.calcMapBoardView(l), b = G.calcMapView(l.id);
    const pts = (ps) => ps.map(p => [Math.round(p.x * 100), Math.round(p.y * 100)]);
    assert.deepEqual(a.zones.map(z => [z.player, pts(z.points)]).sort(), b.zones.map(z => [z.player, pts(z.points)]).sort(), `${l.id}: zones`);
    assert.deepEqual(a.terrain.map(t => [t.id, t.pieceClass, t.category, t.heightCategory, pts(t.points)]), b.terrain.map(t => [t.id, t.pieceClass, t.category, t.heightCategory, pts(t.points)]), `${l.id}: terrain`);
    assert.deepEqual(a.objectives.map(o => [o.id, Math.round(o.x * 100), Math.round(o.y * 100), o.zone, o.hosts]), b.objectives.map(o => [o.id, Math.round(o.x * 100), Math.round(o.y * 100), o.zone, o.hosts]), `${l.id}: objectives`);
  }
});
