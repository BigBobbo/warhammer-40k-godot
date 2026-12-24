// renderBoardSvg themes (one board, decision D3: the Combat Calc draws its map through the shared renderer).
// - No theme (and `theme: {}`) is byte-identical to the output before themes existed: sha256 of 8 renders (two recorded
//   games, their first and last snapshots, default and grass + scatter), frozen at board d29b6df10 before the change.
// - A theme paints the battlefield, zones, terrain and objectives (host outlines / ring / marker, per objective),
//   drops the grid, groups the map; walls and the scatter props still draw under it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { parseGodotJson } from '@w40k/engine/state';
import { boardView, renderBoardSvg } from '../src/index.ts';
import type { BoardTheme } from '../src/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles)
type Dict = { [k: string]: any };
const load = (f: string): Dict => parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL(`../../engine/test/fixtures/replay/${f}`, import.meta.url))))) as Dict;
const FILES: { [k: string]: string } = { cf: 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', g03: 'g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz' };
const OPTS: { [k: string]: object } = { default: {}, scatter: { scatter: true, surface: 'grass' } };
// [game, snapshot, options, sha256 before themes]
const BEFORE: Array<[string, string, string, string]> = [
  ['cf', 'initial', 'default', 'a6a92b2b052b0811057a96f0199dcab1e0b7c2ceeb9d7dcff5cc64e1c6385f3e'],
  ['cf', 'initial', 'scatter', '4d22c34e443763acc57d26932b948d3c09227e9885ce88b4462c1b966c4fb39d'],
  ['cf', 'final', 'default', '198b8900b79c827028a910219cd94c3df2d4f3aeebd17301fd14283b3994e3f7'],
  ['cf', 'final', 'scatter', 'aba55c89a05cfc75b645231fbc7d4920174d28fcace7941392520b6e2fa48ccf'],
  ['g03', 'initial', 'default', 'e85871e58d4f3fe20ab7b758ef2389f62352df8464f52499b222a7db0dbb9a2c'],
  ['g03', 'initial', 'scatter', '9a15dd99dcdebad40c4c3416b240b2f9951bc42619e72fd54dbeddb289be451c'],
  ['g03', 'final', 'default', 'eaf4ddcdef18ec2e17407ec60ea5d87e55cf773d0850585af62d403b8bff069c'],
  ['g03', 'final', 'scatter', '3412ae3f9f7ff3620feee608b9a611f9f140eb95261cec2a70c00f8290f55968'],
];
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

test('no theme / theme {}: byte-identical to the renderer before themes (8 renders, two games)', () => {
  const games: { [k: string]: Dict } = {};
  for (const [g, snap, o, want] of BEFORE) {
    games[g] ??= load(FILES[g]);
    const st = snap === 'initial' ? games[g].initial_snapshot : games[g].final_snapshot;
    assert.equal(sha(renderBoardSvg(st, OPTS[o])), want, `${g} ${snap} ${o}: unchanged`);
    assert.equal(sha(renderBoardSvg(st, { ...OPTS[o], theme: {} })), want, `${g} ${snap} ${o}: theme {} unchanged`);
  }
});

const CALC: BoardTheme = {
  battlefield: { fill: '#ebe6d8', stroke: '#8a8170', strokeWidth: 4.8 },
  grid: false,
  mapGroupId: 'board-map',
  zone: (z) => ({ fill: z.player === 1 ? '#2a78d6' : '#d95926', fillOpacity: 0.13, stroke: z.player === 1 ? '#2a78d6' : '#d95926', strokeOpacity: 0.55, strokeWidth: 3.2 }),
  terrain: (t) => ({ fill: t.pieceClass === 'area' ? '#bdb5a3' : '#4c8c5e', fillOpacity: t.pieceClass === 'area' ? 1 : 0.75, stroke: '#6b6152', strokeWidth: 2.4, attrs: `data-cat="${t.pieceClass === 'area' ? '' : t.category}"` }),
  objective: (_o, hosts) => ({
    hostOutline: hosts.length ? { fill: 'none', stroke: '#111', strokeWidth: 7.2, dash: '28 16' } : null,
    ring: hosts.length ? null : { fill: '#fff', stroke: '#111', strokeWidth: 3.2, r: 151.6 },
    marker: { fill: '#111', stroke: '#111', strokeWidth: 4.8, r: 31.6 },
  }),
};

function tinyState(): Dict {
  const sq = (x: number, y: number, s: number): number[][] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
  return {
    meta: { phase: 7, battle_round: 1, active_player: 1 },
    board: {
      size: { width: 44, height: 60 },
      deployment_zones: [{ player: 1, poly: [{ x: 0, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 12 }] }],
      terrain_features: [
        { id: 'area-1', type: 'ruins', piece_class: 'area', category: 'dense', height_category: 'tall', polygon: sq(400, 400, 200), walls: [{ start: { x: 400, y: 400 }, end: { x: 600, y: 400 }, type: 'solid' }] },
        { id: 'wall-1', type: 'ruins', piece_class: 'feature', category: 'light', height_category: 'low', polygon: sq(420, 420, 40), parent_area_id: 'area-1' },
      ],
      objectives: [
        { id: 'obj_a', position: { x: 500, y: 500 }, radius_mm: 40, zone: 'no_mans_land', source_pieces: ['area-1', 'wall-1'] },
        { id: 'obj_b', position: { x: 1000, y: 1600 }, radius_mm: 40, zone: 'no_mans_land' },
      ],
    },
    units: {},
  };
}

test('the view carries the piece class and the objective hosts when the state has them', () => {
  const v = boardView(tinyState());
  assert.deepEqual(v.terrain.map((t) => t.pieceClass), ['area', 'feature']);
  assert.deepEqual(v.objectives.map((o) => o.hosts), [['area-1', 'wall-1'], undefined]);
});

test('a theme paints the map: battlefield, no grid, map group, zones, terrain, host outline / ring / marker per objective', () => {
  const svg = renderBoardSvg(tinyState(), { theme: CALC, mapOpacity: 0.45, labels: false, hud: false, stateStyles: false, objectiveLabels: false });
  assert.match(svg, /<rect class="battlefield" x="0" y="0" width="1760" height="2400" fill="#ebe6d8" stroke="#8a8170" stroke-width="4.8"\/>/);
  assert.doesNotMatch(svg, /class="grid"/, 'no grid');
  assert.match(svg, /<g class="map" id="board-map" opacity="0.45">/);
  assert.match(svg, /<polygon class="zone" data-player="1" points="0,0 1760,0 1760,480" fill="#2a78d6" fill-opacity="0.13" stroke="#2a78d6" stroke-opacity="0.55" stroke-width="3.2"\/>/);
  assert.match(svg, /<polygon class="terrain-piece" data-terrain="area-1" data-type="ruins" points="400,400 600,400 600,600 400,600" fill="#bdb5a3" fill-opacity="1" stroke="#6b6152" stroke-width="2.4" data-cat=""\/>/);
  assert.match(svg, /data-terrain="wall-1"[^>]*fill="#4c8c5e" fill-opacity="0.75"[^>]*data-cat="light"\/>/);
  // obj_a is hosted by area-1 (an area; wall-1 is a feature): its outline, no ring, then its marker
  const a = svg.indexOf('class="objective-host" data-objective="obj_a" data-terrain="area-1"');
  const am = svg.indexOf('class="objective" data-objective="obj_a"');
  assert.ok(a > 0 && am > a, 'obj_a: host outline, then marker');
  assert.doesNotMatch(svg, /objective-host" data-objective="obj_a" data-terrain="wall-1"/, 'only area hosts are outlined');
  assert.doesNotMatch(svg, /objective-range" data-objective="obj_a"/, 'a hosted objective has no ring');
  assert.match(svg, /<polygon class="objective-host" data-objective="obj_a" data-terrain="area-1" points="400,400 600,400 600,600 400,600" fill="none" stroke="#111" stroke-width="7.2" stroke-dasharray="28 16"\/>/);
  assert.match(svg, /<circle class="objective" data-objective="obj_a" data-controller="0" cx="500" cy="500" r="31.6" fill="#111" stroke="#111" stroke-width="4.8"\/>/);
  // obj_b is in the open: its ring, then its marker
  const b = svg.indexOf('class="objective-range" data-objective="obj_b"');
  assert.ok(b > am && svg.indexOf('class="objective" data-objective="obj_b"') > b, 'per objective, in order');
  assert.match(svg, /<circle class="objective-range" data-objective="obj_b" cx="1000" cy="1600" r="151.6" fill="#fff" stroke="#111" stroke-width="3.2"\/>/);
  // the map group closes after the objectives, before the units
  assert.ok(svg.indexOf('</g>', svg.lastIndexOf('class="objective"')) < svg.indexOf('<g class="units">'));
});

test('under a theme the walls and the scatter props still draw; a partial theme leaves the rest as default', () => {
  const svg = renderBoardSvg(tinyState(), { theme: CALC, scatter: true });
  assert.match(svg, /<g class="walls"/, 'walls');
  assert.match(svg, /class="wall" data-terrain="area-1"/);
  const plain = renderBoardSvg(tinyState(), { scatter: true });
  const deco = (s: string): string => s.slice(s.indexOf('<g class="terrain">'), s.indexOf('<g class="walls"')).replace(/<polygon class="terrain-piece"[^>]*\/>/g, '');
  assert.equal(deco(svg), deco(plain), 'the same scatter props as without the theme');
  const partial = renderBoardSvg(tinyState(), { theme: { grid: false } });
  assert.equal(partial, renderBoardSvg(tinyState()).replace(/<g class="grid"[^]*?<\/g>\n/, ''), 'grid: false only drops the grid');
});
