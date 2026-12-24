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
