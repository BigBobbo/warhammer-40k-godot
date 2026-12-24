// Board parity #13 (cosmetic): TokenVisual T15 silhouettes (#4) and the BoardVisual grass surface (#29).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SILHOUETTE_BODIES, SILHOUETTE_CATEGORIES, contrastTextColor, silhouetteCategoryForKeywords } from '../src/silhouettes.ts';
import { renderBoardSvg } from '../src/svg.ts';
import { resolveAnchor, stateAtAction } from '../src/index.ts';
import { B } from './support/cf-g01.ts';

const squash = (s: string): string => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ').replace(/> </g, '><').trim();

test('the embedded glyphs are the Godot SVGs (white fill as currentColor)', () => {
  for (const c of SILHOUETTE_CATEGORIES) {
    const src = readFileSync(new URL(`../../../../40k/assets/icons/unit_silhouettes/${c}.svg`, import.meta.url), 'utf8');
    const inner = squash(/<svg[^>]*>([\s\S]*)<\/svg>/.exec(src)![1]).replace(/fill="#fff"/g, 'fill="currentColor"');
    assert.equal(SILHOUETTE_BODIES[c], inner, c);
  }
});

test('silhouette_category_for_keywords: body type first, then CHARACTER', () => {
  assert.equal(silhouetteCategoryForKeywords(['INFANTRY']), 'infantry');
  assert.equal(silhouetteCategoryForKeywords(['VEHICLE', 'FLY']), 'tank');
  assert.equal(silhouetteCategoryForKeywords(['VEHICLE', 'WALKER']), 'walker');
  assert.equal(silhouetteCategoryForKeywords(['MOUNTED', 'CHARACTER']), 'mounted');
  assert.equal(silhouetteCategoryForKeywords(['MONSTER', 'CHARACTER']), 'beast');
  assert.equal(silhouetteCategoryForKeywords(['INFANTRY', 'CHARACTER']), 'character');
  assert.equal(silhouetteCategoryForKeywords(['VEHICLE', 'AIRCRAFT']), 'aircraft');
  assert.equal(contrastTextColor('#d9483d'), 'rgb(242,242,242)');
  assert.equal(contrastTextColor('#f0e68c'), 'rgb(13,13,13)');
});

test('every live token carries its unit-type glyph, defined once per board; off with silhouettes: false', () => {
  const st = stateAtAction(B, resolveAnchor(B, 'first-turn')) as { units: { [k: string]: unknown } };
  const svg = renderBoardSvg(st);
  const live = (Object.values(st.units) as Array<{ models: Array<{ alive?: boolean; position?: unknown }> }>).reduce((k, u) => k + u.models.filter((m) => m.alive !== false && m.position).length, 0);
  assert.equal((svg.match(/<use class="silhouette"/g) ?? []).length, live);
  for (const c of new Set([...svg.matchAll(/data-silhouette="(\w+)"/g)].map((x) => x[1]))) assert.equal(svg.split(`<symbol id="w40k-sil-${c}"`).length - 1, 1, c);
  assert.ok(svg.includes('data-silhouette="tank"') && svg.includes('data-silhouette="infantry"'));
  assert.ok(!renderBoardSvg(st, { silhouettes: false }).includes('silhouette'));
});

test('parity #29: the grass surface is Godot\'s texture, tiled 20 x 20, with its grid colour and frame; flat by default', async () => {
  const { GRASS_BASECOLOR_PNG } = await import('../src/board-surface.ts');
  const png = readFileSync(new URL('../../../../40k/textures/grass/Grass_08_basecolor.png', import.meta.url));
  assert.equal(GRASS_BASECOLOR_PNG, png.toString('base64'));
  const st = stateAtAction(B, resolveAnchor(B, 'first-turn'));
  const g = renderBoardSvg(st, { surface: 'grass' });
  assert.ok(/<pattern id="w40k-grass" patternUnits="userSpaceOnUse" width="88" height="120">/.test(g), 'tile = 1760 / 20 x 2400 / 20');
  assert.ok(g.includes('fill="url(#w40k-grass)"') && g.includes('stroke="rgb(51,115,51)" stroke-opacity="0.2"') && g.includes('class="board-frame"'));
  const flat = renderBoardSvg(st);
  assert.ok(flat.includes('fill="#c9c2a6"') && !flat.includes('w40k-grass') && !flat.includes('board-frame'));
});

test('parity #33: the terrain walls are drawn over the pieces in TerrainVisual\'s colours and widths', async () => {
  const { loadSave } = await import('@w40k/engine/state');
  const { nodeGzipCodec } = await import('@w40k/engine/state/node');
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/audit_383_battleshock_shoot.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as { ok: boolean; error?: string; state: { board: { terrain_features: Array<{ walls?: Array<{ type?: string; start: { x: number; y: number } }> }> } } };
  assert.ok(r.ok, r.error);
  const walls = r.state.board.terrain_features.flatMap((t) => t.walls ?? []);
  assert.ok(walls.length > 0, 'the save has walls');
  const svg = renderBoardSvg(r.state as never);
  const lines = [...svg.matchAll(/<line class="wall" [^>]*data-wall="(\w+)" x1="([\d.-]+)" y1="([\d.-]+)"[^>]*stroke="([^"]+)" stroke-opacity="([\d.]+)" stroke-width="(\d+)"/g)];
  assert.equal(lines.length, walls.length);
  const want: { [k: string]: string } = { solid: 'rgb(64,64,56) 1 6', window: 'rgb(102,128,153) 0.8 4', door: 'rgb(115,89,51) 0.9 5' };
  for (const [i, l] of lines.entries()) {
    assert.equal(l[1], walls[i].type ?? 'solid');
    assert.equal(`${l[4]} ${l[5]} ${l[6]}`, want[l[1]]);
    assert.equal(Number(l[2]), walls[i].start.x);
  }
  assert.ok(svg.indexOf('class="walls"') > svg.lastIndexOf('class="terrain-piece"'), 'over the terrain fills');
});

test('parity #34: the scatter props are Godot\'s, draw for draw (TerrainVisual._scatter_props), from the tilepack PNGs', async () => {
  const { TILEPACK, scatterProps, terrainDecorationsSvg } = await import('../src/terrain-scatter.ts');
  for (const [name, t] of Object.entries(TILEPACK)) assert.equal(t.png, readFileSync(new URL(`../../../../40k/assets/tilepack/${name}.png`, import.meta.url)).toString('base64'), name);
  // Godot 4.4.1 headless, the same loop for "ruins_1" at (720, 200), 240 x 160 (no polygon): texture index, x, y, rotation, scale
  const GODOT = [[3, 734.703, 160.775, 2.8313, 0.6298], [3, 658.023, 158.278, 3.8588, 0.5494], [3, 733.826, 194.033, 1.5697, 0.5204], [3, 747.669, 163.017, 3.9787, 0.503]];
  const pool = ['crateWood', 'crateMetal', 'sandbagBrown', 'sandbagBeige'];
  const ours = scatterProps({ id: 'ruins_1', type: 'ruins', position: { x: 720, y: 200 }, size: { x: 240, y: 160 }, polygon: [] }, pool, 4).map((s) => {
    const m = /data-prop="(\w+)".*translate\(([\d.]+) ([\d.]+)\) rotate\(([\d.-]+)\) scale\(([\d.]+)\)/.exec(s)!;
    return [pool.indexOf(m[1]), Number(m[2]), Number(m[3]), (Number(m[4]) * Math.PI) / 180, Number(m[5])];
  });
  for (const [i, g] of GODOT.entries()) {
    assert.equal(ours[i][0], g[0], `prop ${i} texture`);
    for (const k of [1, 2]) assert.ok(Math.abs(ours[i][k] - g[k]) < 0.01, `prop ${i} position ${ours[i][k]} vs ${g[k]}`);
    assert.ok(Math.abs(ours[i][3] - g[3]) < 0.002 && Math.abs(ours[i][4] - g[4]) < 0.006, `prop ${i} rotation / scale`);
  }
  // a ruins piece gets clampi(area / 6, 3, 8) props, inside its polygon; scatter off by default in renderBoardSvg
  const sq = [{ x: 600, y: 120 }, { x: 840, y: 120 }, { x: 840, y: 280 }, { x: 600, y: 280 }];
  const svg = terrainDecorationsSvg({ id: 'ruins_1', type: 'ruins', position: { x: 720, y: 200 }, size: { x: 240, y: 160 }, polygon: sq });
  assert.equal((svg.match(/class="scatter-prop"/g) ?? []).length, 4);
  const st = stateAtAction(B, resolveAnchor(B, 'first-turn'));
  assert.ok(!renderBoardSvg(st).includes('terrain-scatter') && renderBoardSvg(st, { scatter: true }).includes('class="terrain-scatter"'));
});

test('parity #31: the gothic border (Main._setup_board_border) comes with the grass frame', async () => {
  const { gothicBorderSvg } = await import('../src/board-surface.ts');
  const g = gothicBorderSvg(1760, 2400);
  assert.equal((g.match(/<line /g) ?? []).length, 4 + 4 * 4 + 4, '4 edges, 4 corners x (2 brackets + 2 inner lines), 4 midpoint ticks');
  assert.ok(g.includes('x1="0" y1="0" x2="40" y2="0" stroke="rgb(212,150,96)" stroke-opacity="0.6" stroke-width="3"'), 'the top-left bracket');
  assert.ok(g.includes('x1="880" y1="0" x2="880" y2="12"'), 'the top midpoint tick');
  const st = stateAtAction(B, resolveAnchor(B, 'first-turn'));
  assert.ok(renderBoardSvg(st, { surface: 'grass' }).includes('class="gothic-border"') && !renderBoardSvg(st).includes('gothic-border'));
});
