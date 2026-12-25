// The map-only entry (@w40k/board/svg-map, C1's one-board S4 ask): renderMapSvg draws the same map elements as
// renderBoardSvg (one code path, mapSvgParts), and its module graph has no engine code (the calc's bundle cost).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '@w40k/engine/state';
import { boardView, renderBoardSvg } from '../src/index.ts';
import { renderMapSvg } from '../src/svg-map.ts';
import type { BoardLayer } from '../src/svg-map.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles)
type Dict = { [k: string]: any };
const game = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url))))) as Dict;

const mapPart = (svg: string): string => svg.slice(svg.indexOf('<rect class="battlefield"'), svg.indexOf('<g class="units">'));

test('renderMapSvg draws the map elements renderBoardSvg draws (no units, no labels)', () => {
  const v = boardView(game.final_snapshot);
  const layers: BoardLayer[] = [{ id: 'under', slot: 'under-map', svg: '<rect width="1" height="1"/>' }, { id: 'obj', slot: 'under-objectives', svg: '<circle r="2"/>' }];
  const opts = { layers, objectiveLabels: false, theme: { grid: false, mapGroupId: 'm' } };
  const board = renderBoardSvg(v, opts);
  const map = renderMapSvg(v, opts);
  assert.ok(mapPart(board).length > 1000);
  assert.equal(mapPart(map), mapPart(board));
  assert.match(map, /<g class="units"><\/g>/);
  assert.doesNotMatch(map, /class="unit /);
});

test('renderMapSvg does not clip to its own viewport (a host nests it; the battlefield edge stroke reaches past the edge)', () => {
  const map = renderMapSvg(boardView(game.final_snapshot), { width: 44 });
  assert.match(map, /^<svg [^>]*\boverflow="visible"[^>]*class="w40k-board w40k-map">/);
});

test('@w40k/board/svg-map has no engine code in its module graph (value imports: markup.ts only, which imports nothing)', () => {
  const valueImports = (f: string): string[] =>
    [...readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8').matchAll(/^import\s+(?!type\b)[^;]*?from\s+'([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(valueImports('svg-map.ts'), ['./markup.ts']);
  assert.deepEqual(valueImports('markup.ts'), []);
});
