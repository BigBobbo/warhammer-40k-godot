// The layouts the Event Companion v1.4 (9 Dec 2026) redrew, against their committed fixture
// (server/tools/data/terrain-11e-v14-layouts.json, written by scripts/40kdc/ec14/rebuild-v14-layouts.py from the cards'
// raster images; gen-calc-terrain.mjs applies it over the v1.2 layouts to build the calc's terrain-11e.mjs, @w40k/data/terrain-11e).
// Checks: the bundle IS the fixture; every card carries the standard kit (16 areas of 5 templates, the same 28 walls
// and features); every area is its template's exact shape; nothing overlaps; every feature stands on its area;
// objectives on their hosts, in the right zones; the deployment is the card's; and facts read off particular cards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../../../tools/e2e/harness.mjs';

const { LAYOUTS, DEPLOYMENTS } = await import('@w40k/data/terrain-11e');
const { SHAPES } = await import(new URL('../src/layout.mjs', import.meta.url).href);
const FIX = JSON.parse(readFileSync(join(REPO_ROOT, 'server', 'tools', 'data', 'terrain-11e-v14-layouts.json'), 'utf8'));
const V14 = FIX.layouts;
const IDS = Object.keys(V14);
const W = 44, H = 60;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const kindOf = (id) => id.replace(/-\d+$/, '');
const pieceClass = (id) => kindOf(id).replace(/-(left|right)$/, '');
const layout = (id) => LAYOUTS.find(l => l.id === id);
const byId = (L) => Object.fromEntries(L.pieces.map(p => [p.id, p]));
const area = (P) => Math.abs(P.reduce((t, a, i) => { const b = P[(i + 1) % P.length]; return t + a[0] * b[1] - a[1] * b[0]; }, 0)) / 2;
const centroid = (P) => {
  let a = 0, cx = 0, cy = 0;
  P.forEach((p, i) => { const q = P[(i + 1) % P.length], c = p[0] * q[1] - q[0] * p[1]; a += c; cx += (p[0] + q[0]) * c; cy += (p[1] + q[1]) * c; });
  return [cx / (3 * a), cy / (3 * a)];
};
const segPoint = (p, a, b) => {
  const d = [b[0] - a[0], b[1] - a[1]], L2 = d[0] ** 2 + d[1] ** 2;
  const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / L2)) : 0;
  return dist(p, [a[0] + t * d[0], a[1] + t * d[1]]);
};
const edges = (P) => P.map((a, i) => [a, P[(i + 1) % P.length]]);
const inPoly = ([x, y], P) => {
  let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, yi] = P[i], [xj, yj] = P[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
};
const outside = (v, P) => (inPoly(v, P) ? 0 : Math.min(...edges(P).map(([a, b]) => segPoint(v, a, b))));
/** How deep two convex polygons overlap (separating axes; 0 when apart or touching). */
const satDepth = (A, B) => {
  let d = Infinity;
  for (const P of [A, B]) for (const [a, b] of edges(P)) {
    const l = dist(a, b), n = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
    const span = (Q) => [Math.min(...Q.map(p => p[0] * n[0] + p[1] * n[1])), Math.max(...Q.map(p => p[0] * n[0] + p[1] * n[1]))];
    const [a0, a1] = span(A), [b0, b1] = span(B), o = Math.min(a1, b1) - Math.max(a0, b0);
    if (o <= 0) return 0;
    d = Math.min(d, o);
  }
  return d;
};
/** Side lengths, sorted: a rigid copy of a template has its template's. */
const sides = (P) => edges(P).map(([a, b]) => dist(a, b)).sort((a, b) => a - b);

const AREA_KIT = { large: 4, trapezoid: 2, medium: 4, 'long-line': 2, 'short-line': 4 };
const FEATURE_KIT = { barricade: 4, catwalk: 2, 'corner-ruin': 4, 'corner-ruin-balanced': 4, 'corner-short': 6, 'corner-tiny': 2, gantry: 2, generator: 2, pipe: 2 };

test('the v1.4 fixture: one entry per redrawn card, each a layout of the bundle on its own page', () => {
  // v1.4 lists 26 layouts as updated ("LAYOUTS UPDATED", p7); every one is a redrawn raster card
  assert.equal(IDS.length, 26, `${IDS.length} redrawn layouts`);
  assert.deepEqual(IDS.map(id => V14[id].page).sort((a, b) => a - b), [10, 11, 12, 14, 15, 16, 17, 19, 20, 23, 26, 27, 31, 32, 33, 35, 39, 40, 41, 42, 43, 44, 45, 47, 51, 53]);
  assert.match(JSON.stringify(FIX.source), /v1\.4|1\.4/);
  const pages = IDS.map(id => V14[id].page);
  assert.equal(new Set(pages).size, pages.length, 'one card per page');
  for (const id of IDS) {
    const F = V14[id];
    assert.ok(layout(id), `${id} in the bundle`);
    assert.ok(F.page >= 9 && F.page <= 53, `${id}: page ${F.page}`);
    assert.ok(/ vs /.test(F.card) && /[ABC]$/.test(F.card), `${id}: ${F.card}`);
    // the card's letter is the layout's: _1 = A, _2 = B, _3 = C
    assert.equal(F.card.slice(-1), 'ABC'[Number(id.slice(-1)) - 1], `${id}: ${F.card}`);
  }
  // all 10 of Take and Hold's redrawn cards
  assert.deepEqual(IDS.filter(id => id.startsWith('take_and_hold')).sort(), ['take_and_hold_mirror_2', 'take_and_hold_mirror_3',
    'take_and_hold_vs_disruption_1', 'take_and_hold_vs_disruption_2', 'take_and_hold_vs_disruption_3',
    'take_and_hold_vs_priority_assets_3', 'take_and_hold_vs_purge_the_foe_1', 'take_and_hold_vs_purge_the_foe_3',
    'take_and_hold_vs_reconnaissance_2', 'take_and_hold_vs_reconnaissance_3']);
});

test('terrain-11e.mjs is the v1.4 fixture: every piece, objective and the deployment', () => {
  for (const id of IDS) {
    const L = layout(id), F = V14[id];
    assert.deepEqual(L.pieces, F.pieces, `${id}: pieces`);
    assert.deepEqual(L.objectives, F.objectives.map(({ icon, ...o }) => o), `${id}: objectives`);
    assert.equal(L.deployment, F.deployment, `${id}: deployment`);
    assert.ok(DEPLOYMENTS[L.deployment], `${id}: ${L.deployment} is a deployment`);
  }
});

test('every redrawn card carries the standard kit: 16 areas of the five templates and the same 28 walls and features', () => {
  for (const id of IDS) {
    const L = layout(id), areas = {}, feats = {};
    for (const p of L.pieces) {
      if (p.cls === 'area') areas[kindOf(p.id).replace(/^area-/, '')] = (areas[kindOf(p.id).replace(/^area-/, '')] ?? 0) + 1;
      else feats[pieceClass(p.id)] = (feats[pieceClass(p.id)] ?? 0) + 1;
    }
    assert.deepEqual(areas, AREA_KIT, `${id}: areas ${JSON.stringify(areas)}`);
    assert.deepEqual(feats, FEATURE_KIT, `${id}: features ${JSON.stringify(feats)}`);
    assert.equal(new Set(L.pieces.map(p => p.id)).size, L.pieces.length, `${id}: unique ids`);
  }
});

test('every area and feature is its template\'s exact shape (a rigid copy, to 0.03")', () => {
  for (const id of IDS) for (const p of layout(id).pieces) {
    const shape = SHAPES[kindOf(p.id).replace(/^area-/, '')];
    assert.ok(shape, `${id} ${p.id}: a known template`);
    const got = sides(p.poly), want = sides(shape.poly);
    assert.equal(got.length, want.length, `${id} ${p.id}: corners`);
    got.forEach((s, i) => assert.ok(Math.abs(s - want[i]) <= 0.03, `${id} ${p.id}: side ${s.toFixed(3)}" vs ${want[i]}"`));
    assert.ok(Math.abs(area(p.poly) - area(shape.poly)) <= 0.02 * area(shape.poly), `${id} ${p.id}: area`);
  }
});

test('on the table, nothing overlaps, every feature on the terrain (a catwalk\'s designed overhang aside)', () => {
  for (const id of IDS) {
    const L = layout(id), P = byId(L), areas = L.pieces.filter(p => p.cls === 'area');
    for (const p of L.pieces) for (const [x, y] of p.poly) assert.ok(x >= -0.01 && x <= W + 0.01 && y >= -0.01 && y <= H + 0.01, `${id} ${p.id}: on the table`);
    for (let i = 0; i < areas.length; i++) for (let j = i + 1; j < areas.length; j++) {
      const d = satDepth(areas[i].poly, areas[j].poly);
      assert.ok(d <= 0.05, `${id}: ${areas[i].id} and ${areas[j].id} overlap ${d.toFixed(2)}"`);
    }
    for (const f of L.pieces.filter(p => p.cls !== 'area')) {
      assert.equal(P[f.parent]?.cls, 'area', `${id} ${f.id}: parented to an area`);
      // on the terrain: a wall may span two areas the card draws joined (p10's AB ruins across its centre trapezoids)
      const off = Math.max(...f.poly.map(v => Math.min(...areas.map(a => outside(v, a.poly)))));
      const max = kindOf(f.id) === 'catwalk' ? 0.65 : 0.05;
      assert.ok(off <= max, `${id} ${f.id}: a corner ${off.toFixed(2)}" off the terrain areas (allowed ${max})`);
      // and mostly on its own area (its centre)
      assert.ok(outside(centroid(f.poly), P[f.parent].poly) <= 1.0 || kindOf(f.id).startsWith('corner-ruin'), `${id} ${f.id}: on ${f.parent}`);
    }
  }
});

test('objectives: home, expansion and centre, each on the area(s) the card\'s icon marks, homes in their zones', () => {
  for (const id of IDS) {
    const L = layout(id), F = V14[id], P = byId(L);
    const roles = {};
    for (const o of L.objectives) roles[o.role] = (roles[o.role] ?? 0) + 1;
    assert.equal(roles.home, 2, `${id}: home`);
    // (p51, PRIORITY ASSETS vs PRIORITY ASSETS A: the v1.4 card draws three central icons and no expansion one)
    if (id === 'priority_assets_vs_priority_assets_1') assert.deepEqual([roles.expansion, roles.central], [undefined, 3], id);
    else {
      assert.equal(roles.expansion, 2, `${id}: expansion`);
      assert.ok(roles.central === 1 || roles.central === 2, `${id}: central ${roles.central}`);
    }
    assert.deepEqual(L.objectives.filter(o => o.role === 'home').map(o => o.zone).sort(), ['player1', 'player2'], `${id}: one home each`);
    for (const o of F.objectives) {
      assert.ok(o.host.length >= 1, `${id} ${o.id}: hosted`);
      for (const h of o.host) assert.equal(P[h]?.cls, 'area', `${id} ${o.id}: hosted by an area`);
      // the card's icon stands on (or at the edge of) one of its hosts, and the objective near the icon
      assert.ok(Math.min(...o.host.map(h => outside(o.icon, P[h].poly))) <= 0.5, `${id} ${o.id}: icon ${o.icon} on ${o.host}`);
      assert.ok(dist([o.x, o.y], o.icon) <= 3.0, `${id} ${o.id}: ${[o.x, o.y]} vs its icon ${o.icon}`);
    }
  }
});

test('facts read off the v1.4 cards', () => {
  // p11, TAKE AND HOLD vs TAKE AND HOLD C: the card letters its ruin art (AB, CD balanced; EF, GH long corners): the
  // kit choice keeps 4 of each, and one centre icon on two touching mediums is one objective hosted by both
  const m3 = layout('take_and_hold_mirror_3'), P11 = byId(m3);
  assert.equal(V14.take_and_hold_mirror_3.page, 11);
  const c11 = m3.objectives.filter(o => o.role === 'central');
  assert.equal(c11.length, 1);
  assert.equal(c11[0].host.length, 2);
  for (const h of c11[0].host) assert.equal(kindOf(h), 'area-medium');
  assert.ok(dist([c11[0].x, c11[0].y], [22, 30]) < 0.05, 'p11 centre objective at the centre');
  assert.ok(Object.values(P11).filter(p => pieceClass(p.id) === 'corner-ruin-balanced').every(p => ['area-trapezoid', 'area-large'].includes(kindOf(p.parent))));
  // p12 and p14, TAKE AND HOLD vs PURGE THE FOE A and C: two centre icons, two centre objectives (twins)
  for (const id of ['take_and_hold_vs_purge_the_foe_1', 'take_and_hold_vs_purge_the_foe_3']) {
    const c = layout(id).objectives.filter(o => o.role === 'central');
    assert.deepEqual(c.map(o => o.id).sort(), ['obj_center_1', 'obj_center_2'], id);
    assert.ok(dist([W - c[0].x, H - c[0].y], [c[1].x, c[1].y]) < 0.02, `${id}: the two centres are twins`);
  }
  // every redrawn card is drawn with its own deployment: the card's red and blue zones lie inside that deployment's
  // (recall is lower: terrain art covers parts of the zones)
  for (const id of IDS) {
    const f = V14[id].deployment_fit;
    assert.ok(f.red_precision >= 0.98 && f.blue_precision >= 0.98 && f.red_recall >= 0.7 && f.blue_recall >= 0.7, `${id}: ${V14[id].deployment} ${JSON.stringify(f)}`);
  }
  // the v1.4 cards change deployments: p10 is now Search and Destroy (v1.2: Dawn of War), p17 Sweeping Engagement
  // (v1.2: Hammer and Anvil)
  assert.equal(layout('take_and_hold_mirror_2').deployment, 'search_and_destroy');
  assert.equal(layout('take_and_hold_vs_disruption_3').deployment, 'sweeping_engagement');
  // p11: the card prints 21" and 18" from the left edge to its two centre mediums, 1" from point-symmetric; the
  // twins stay symmetric (the layout model needs it), the difference split and reported
  const nm = V14.take_and_hold_mirror_3.provenance['area-medium-11'].labels_not_met;
  assert.ok(nm && nm[0].labels.includes('21" x from left') && nm[0].labels.includes('18" x from left'), JSON.stringify(nm));
  // p43 and p44: each centre icon is drawn across two touching mediums: hosted by both
  for (const id of ['disruption_vs_priority_assets_2', 'disruption_vs_priority_assets_3']) {
    for (const o of layout(id).objectives.filter(o => o.role === 'central')) assert.equal(o.host.length, 2, `${id} ${o.id}`);
  }
  // p51: three central objectives, the middle one on the centre of the table, the others twins
  const c51 = layout('priority_assets_vs_priority_assets_1').objectives.filter(o => o.role === 'central');
  assert.equal(c51.length, 3);
  assert.ok(c51.some(o => dist([o.x, o.y], [22, 30]) < 0.05), 'p51 centre');
});

test('the printed dimensions win: every labelled corner is at the distance printed on the card (to 0.1")', () => {
  // printed_labels: the numbers read off each card (glyph templates from p16), each tied to the guide line drawn from a
  // table edge and the dot it ends at; the tool moves each twin pair so its labelled corners meet them
  let n = 0;
  for (const id of IDS) {
    const F = V14[id], areas = F.pieces.filter(p => p.cls === 'area');
    assert.ok(F.printed_labels.length >= 8, `${id}: ${F.printed_labels.length} printed labels read`);
    for (const m of F.printed_labels) {
      // what the card draws bears the number out
      assert.ok(Math.abs(m.drawn - m.value) <= 0.6, `${id} ${m.label}: drawn ${m.drawn}`);
      const ax = m.axis === 'x' ? 0 : 1, span = ax ? H : W;
      const target = ['left', 'top'].includes(m.edge) ? m.value : span - m.value;
      let best = null;
      for (const a of areas) for (const v of a.poly) { const d = dist(v, m.dot); if (!best || d < best.d) best = { d, v, a }; }
      if (!best || best.d > 0.8) continue;    // a dot on a zone edge or the centre line, not a terrain corner
      if (F.provenance[best.a.id]?.labels_not_met) continue;
      n++;
      assert.ok(Math.abs(best.v[ax] - target) <= 0.1, `${id} ${best.a.id}: ${m.label} from the ${m.edge} wants ${target}, corner at ${best.v[ax]}`);
    }
  }
  assert.ok(n >= 10 * IDS.length, `${n} labelled corners checked`);
});
