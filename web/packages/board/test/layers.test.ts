// One board S4: the calc's overlays as layer producers (src/layers.ts). The markup itself is gated
// against the calc in the browser (scripts/calc-layers-oracle.ts: element-for-element identical);
// here: the producers' contracts and engine models -> layer models.
/* eslint-disable @typescript-eslint/no-explicit-any -- the replay bundle is untyped JSON */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '@w40k/engine/state';
import { arriveLayer, boardView, calcShapeSvg, fmtIn, heatLayer, measureLayer, seeLayer, sightLinesLayer, sightShadeLayer, photoLayer, MAP_OVER_PHOTO, cellRects, dangerLayer, startOutlineLayer, trailsLayer, CALC_COLORS, detectRingLayer, firstActionInPhase, layerModels, PX_PER_INCH, rangeRingsLayer, renderBoardSvg, screenLayer, stateAtAction } from '../src/index.ts';
import type { BundleLike } from '../src/index.ts';

const FIXTURE = new URL('../../engine/test/fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url);
const B = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(FIXTURE)))) as BundleLike & { [k: string]: any };

test('layer producers: inches, under the units, calc markup (rounding, base reach, ids)', () => {
  const ms = [{ x: 10.004, y: 20, fp: { r: 0.63 } }, { x: 11, y: 20.126, fp: { rx: 1.2, ry: 0.7 } }];
  const ring = rangeRingsLayer({ kind: 'move', radius: 6, models: ms, color: CALC_COLORS.A });
  assert.deepEqual([ring.id, ring.slot, ring.units], ['ring-move', 'under-units', 'in']);
  assert.equal(ring.svg, '<g opacity="0.16" data-ring="move" data-r="6" data-from="here"><circle cx="10" cy="20" r="6.63" fill="#2a78d6"/><circle cx="11" cy="20.13" r="7.2" fill="#2a78d6"/></g>');
  assert.match(detectRingLayer({ radius: 12, models: ms, enemyColor: CALC_COLORS.B }).svg as string, /^<g data-ring="detect" data-r="12" fill="#d95926" fill-opacity="0.05"/);
  const scr = screenLayer({ side: 'A', models: ms, color: CALC_COLORS.A }).svg as string;
  assert.match(scr, /^<g id="screen-layer" data-screen="A" data-r="8" data-n="2" pointer-events="none">/);
  assert.equal((scr.match(/<circle/g) ?? []).length, 4, 'tint + dashed edge, one circle per model each');
  const arr = arriveLayer({ side: 'B', color: CALC_COLORS.B, zones: { band: 6, round: 2, zoneClosed: true, blocked: [{ x: 5, y: 5, r: 8.5 }] }, zone: [[0, 0], [44, 0], [44, 12]], deepStrike: false }).svg as string;
  assert.ok(arr.includes('<polygon points="0,0 44,0 44,12"/>'), 'closed deployment zone cut out');
  assert.ok(!arr.includes('data-arr="deep-strike"'), 'no Deep Strike unit: no tint');
  assert.ok(arr.includes('<rect x="38" y="0" width="6" height="60"/>'), 'right edge band on the 44x60 board');
});

test('layerModels: engine models (board px) in inches with the base reach; rings drawn on the engine board scale to board px', () => {
  const state = stateAtAction(B, firstActionInPhase(B, 7)); // the first MOVEMENT action: every unit deployed
  const v = boardView(state);
  const u = v.units.find((x) => x.models.length > 1)!;
  const lm = layerModels(v, u.id);
  assert.equal(lm.length, u.models.filter((m) => m.alive).length);
  assert.ok(Math.abs(lm[0].x * PX_PER_INCH - u.models[0].x) < 1e-9);
  const b = u.models[0].base;
  if (b.type === 'circular') assert.equal(lm[0].fp.r, b.r / PX_PER_INCH);
  assert.equal(layerModels(v, u.owner).length, v.units.filter((x) => x.owner === u.owner).flatMap((x) => x.models).filter((m) => m.alive).length, 'a player number: every unit of that player');
  const svg = renderBoardSvg(state, { layers: [rangeRingsLayer({ kind: 'move', radius: 6, models: lm, color: CALC_COLORS.A }), screenLayer({ side: 'A', models: layerModels(v, 1), color: CALC_COLORS.A })] });
  assert.ok(svg.includes(`<g class="layer" data-layer="ring-move" pointer-events="none" transform="scale(${PX_PER_INCH})">`));
  assert.ok(svg.includes('<g class="layer" data-layer="screen" pointer-events="none"'));
  assert.ok(svg.indexOf('data-layer="ring-move"') < svg.indexOf('class="units"'), 'under the units');
});

test('dangerLayer / cellRects: runs down a column, Advance hatching only when it adds squares, charge circles possible-then-likely per model', () => {
  const cells = new Array(3 * 4).fill(0);
  for (const k of [0, 1, 2, 5, 9, 10]) cells[k] = 1; // column 0 rows 0-2; column 1 row 1; column 2 rows 1-2
  const g = { cols: 3, rows: 4, step: 1, cells };
  assert.equal(cellRects(g), '<rect x="0" y="0" width="1" height="3"/><rect x="1" y="1" width="1" height="1"/><rect x="2" y="1" width="1" height="2"/>');
  const none = { cols: 3, rows: 4, step: 1, cells: new Array(12).fill(0) };
  const svg = dangerLayer({ side: 'B', color: CALC_COLORS.B, shoot: g, shootAdvance: none, charges: [{ models: [{ x: 5, y: 5, fp: { r: 0.5 } }], likely: 11, possible: 13 }, { models: [{ x: 9, y: 9, fp: { r: 0.5 } }], likely: null, possible: null }] }).svg as string;
  assert.ok(svg.includes('<g data-dz="shoot" data-cells="6" data-total="12" fill="url(#dz-hatch)" opacity="0.55">'));
  assert.ok(!svg.includes('data-dz="shoot-advance"'), 'no squares added after an Advance: no Advance hatching');
  assert.ok(svg.includes('<g data-dz="charge-possible" fill="#c0392b" opacity="0.12"><circle cx="5" cy="5" r="13.5"/></g><g data-dz="charge-likely" fill="#c0392b" opacity="0.2"><circle cx="5" cy="5" r="11.5"/></g>'));
});

test('trailsLayer / startOutlineLayer: move label (inches, Adv past the Move, red past the limit), charge leg with the roll it needs, dashed start bases', () => {
  const base = { tk: 'A:u1', side: 'A', from: { x: 10, y: 10 }, to: { x: 10, y: 14 }, dist: 4, move: 6, how: null, limit: 6, over: false, advBy: null, charge: null };
  const plain = trailsLayer({ trails: [base] }).svg as string;
  assert.ok(plain.startsWith('<g id="board-trails" pointer-events="none"'));
  assert.ok(plain.includes('<g data-trail="A:u1" data-dist="4.00" data-over="0" data-how="">') && plain.includes('>4.0"</text>') && plain.includes('stroke="#2a78d6"'));
  const adv = trailsLayer({ trails: [{ ...base, dist: 8.4, how: 'adv' as const, limit: 12, advBy: 3 }] }).svg as string;
  assert.ok(adv.includes('>Adv 6"+3"</text>') && adv.includes('stroke="#d35400"'));
  const over = trailsLayer({ trails: [{ ...base, dist: 7, over: true }] }).svg as string;
  assert.ok(over.includes('>7.0" > 6"</text>') && over.includes('stroke="#c0392b"'));
  const ch = trailsLayer({ trails: [{ ...base, dist: 0, charge: { from: { x: 10, y: 10 }, to: { x: 10, y: 17 }, dist: 7, need: 7, over: false } }] }).svg as string;
  assert.ok(ch.includes('data-charge-trail="A:u1" data-dist="7.00" data-need="7"') && ch.includes('>⚔ 7.0" 7+</text>') && !ch.includes('data-trail="A:u1"'), 'charged from where it stood: the charge leg only');
  assert.equal(trailsLayer({ trails: [] }).svg, '');
  assert.equal(calcShapeSvg({ shape: 'oval', rx: 1, ry: 0.5 }, 1, 2, 'none', '#000', 0.1, 90), '<g transform="rotate(90 1 2)"><ellipse cx="1" cy="2" rx="1" ry="0.5" fill="none" stroke="#000" stroke-width="0.1"/></g>');
  const start = startOutlineLayer({ unit: 'A:u1', at: { x: 10, y: 10 }, models: [{ dx: 0, dy: 0, fp: { shape: 'round', r: 0.63 } }], color: CALC_COLORS.A }).svg as string;
  assert.equal(start, '<g data-start="A:u1" transform="translate(10,10)" opacity="0.8" pointer-events="none"><circle cx="0" cy="0" r="0.63" fill="none" stroke="#2a78d6" stroke-width="0.14" stroke-dasharray="0.45 0.3"/></g>');
});

test('measureLayer / seeLayer / heatLayer: corner nearest an edge per area (labels 2.2" apart), quarter inches, seen squares, heat tint to the maximum', () => {
  assert.deepEqual([fmtIn(3), fmtIn(3.26), fmtIn(7.5), fmtIn(0.74)], ['3"', '3¼"', '7½"', '0¾"'], 'as the calc prints them (0¾" under an inch)');
  const m = measureLayer({ pieces: [{ id: 'a1', cls: 'area', poly: [[10, 10], [14, 10], [14, 14], [10, 14]] }, { id: 'w1', cls: 'wall', poly: [[1, 1], [2, 2]] }, { id: 'f1', parent: 'a1', poly: [[11, 11]] }], objectives: [{ id: 'o1', x: 22, y: 30 }] }).svg as string;
  assert.ok(m.includes('<g data-measure="a1">') && m.includes('↔10" ↕10"'), 'the area corner nearest an edge: (10, 10)');
  assert.ok(!m.includes('data-measure="w1"') && !m.includes('data-measure="f1"'), 'walls and pieces on an area are not measured');
  assert.ok(m.includes('<g data-measure-obj="o1">') && m.includes('↔22" ↕30"'));
  const cells = new Array(12).fill(0);
  cells[0] = cells[1] = 1;
  assert.equal(seeLayer({ cells: { cols: 3, rows: 4, step: 1, cells }, color: CALC_COLORS.A }).svg, '<g id="see-layer" data-seen="2" fill="#2a78d6" fill-opacity="0.22" pointer-events="none"><rect x="0" y="0" width="1" height="2"/></g>');
  const h = heatLayer({ side: 'B', cells: [{ x: 1, y: 2, s: 2 }, { x: 3, y: 4, s: 0.5 }], max: 2, at: { x: 1.5, y: 2.5 } }).svg as string;
  assert.ok(h.startsWith('<g id="heat-layer" data-from="B" data-max="2.00" pointer-events="none" fill="#c0392b"><rect x="1" y="2" width="1" height="1" fill-opacity="0.650"/><rect x="3" y="4" width="1" height="1" fill-opacity="0.200"/></g>'));
  assert.ok(h.endsWith('<circle id="heat-at" cx="1.5" cy="2.5" r="0.6" fill="none" stroke="#111" stroke-width="0.2" pointer-events="none"/>'));
  assert.equal(heatLayer({ side: 'B', cells: [], max: 0 }).svg, '');
});

test('sightLinesLayer: a solid line (sees all of it), a dashed line along the clear line found (part), a grey ring (none), the picked model ringed', () => {
  const svg = sightLinesLayer({
    tk: 'A:u1', i: 0, from: { x: 10, y: 10, fp: { r: 0.63 } }, color: CALC_COLORS.A,
    targets: [
      { x: 20, y: 10, fp: { r: 0.63 }, sees: { any: true, full: true } },
      { x: 20, y: 20, fp: { r: 0.63 }, sees: { any: true, full: false, line: [[10.5, 10.5], [19.5, 19.5]] } },
      { x: 30, y: 30, fp: { r: 1 }, sees: { any: false } },
    ],
  }).svg as string;
  assert.ok(svg.startsWith('<g id="sight-layer" data-tk="A:u1" data-i="0" data-seen="2" data-total="3" pointer-events="none">'));
  assert.ok(svg.includes('<line data-sight="full" x1="10" y1="10" x2="20" y2="10" stroke="#2a78d6" stroke-width="0.1" stroke-opacity="0.75"/>'));
  assert.ok(svg.includes('<line data-sight="part" x1="10.5" y1="10.5" x2="19.5" y2="19.5" stroke="#2a78d6" stroke-width="0.1" stroke-opacity="0.75" stroke-dasharray="0.4 0.3"/>'));
  assert.ok(svg.includes('<circle data-sight="none" cx="30" cy="30" r="1.25" fill="none" stroke="#6b6b6b"'));
  assert.ok(svg.endsWith('<circle cx="10" cy="10" r="1.08" fill="none" stroke="#2a78d6" stroke-width="0.22"/><circle cx="10" cy="10" r="1.48" fill="none" stroke="#fff" stroke-width="0.12"/></g>'));
});

test('sightShadeLayer: without a canvas a rect per run (1/8" squares), the seen count, fine flag and step on the group', () => {
  const cells = new Array(2 * 4).fill(0);
  cells[1] = cells[2] = cells[4] = 1; // column 0 rows 1-2, column 1 row 0
  const svg = sightShadeLayer({ cells: { cols: 2, rows: 4, step: 0.125, cells }, color: CALC_COLORS.B, fine: true }).svg as string;
  assert.equal(svg, '<g id="sight-shade" data-seen="3" data-fine="1" data-step="0.125" pointer-events="none"><rect x="0" y="0.13" width="0.125" height="0.25" fill="#d95926" fill-opacity="0.22"/><rect x="0.13" y="0" width="0.125" height="0.13" fill="#d95926" fill-opacity="0.22"/></g>');
});

test('photoLayer + mapOpacity: the photo over the whole battlefield under the map, the map faded over it; without them the board is byte-identical', () => {
  const state = stateAtAction(B, firstActionInPhase(B, 7));
  const plain = renderBoardSvg(state);
  assert.equal(renderBoardSvg(state, { mapOpacity: 1 }), plain, 'opacity 1: unchanged');
  const svg = renderBoardSvg(state, { layers: [photoLayer({ url: 'data:image/png;base64,AAA', mode: 'both' })], mapOpacity: MAP_OVER_PHOTO.both });
  assert.ok(svg.includes('<g class="layer" data-layer="photo" pointer-events="none" transform="scale(40)"><image id="board-photo" href="data:image/png;base64,AAA" x="0" y="0" width="44" height="60" preserveAspectRatio="none"/></g>'));
  const at = (k: string): number => svg.indexOf(k);
  assert.ok(at('class="battlefield"') < at('data-layer="photo"') && at('data-layer="photo"') < at('<g class="map" opacity="0.45">') && at('<g class="map" opacity="0.45">') < at('class="zones"'), 'battlefield < photo < faded map (grid, zones, terrain, objectives)');
  assert.ok(at('class="objectives"') < svg.indexOf('</g>', at('class="objectives"') + 1) && at('class="units"') > at('<g class="map"'), 'the units are not faded');
  assert.equal(photoLayer({ url: 'x', mode: 'map' }).svg, '', "mode 'map': no photo");
});
