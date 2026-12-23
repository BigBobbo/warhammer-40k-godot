// rules/visibility.ts: the model-pair LoS tables are keyed on the terrain CONTENT (worker-wide, lever 5).
// The risks of content keying, checked against a fresh computation: two terrains with the same model
// keys must never share answers; a terrain written through the appliers (terrainVersion) is
// re-resolved; clones and untracked boards with the same terrain answer as the tracked one.
// W40K_LOS_CHECK=1 recomputes every table hit and throws on a difference.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyChanges } from '../src/core/diff.ts';
import { trackState } from '../src/core/epoch.ts';
import { checkLineOfSight, createTargetingMemo } from '../src/rules/visibility.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const WALL = { id: 'wall', type: 'ruins', height_category: 'tall', traits: ['dense'], polygon: [{ x: 280, y: 0 }, { x: 320, y: 0 }, { x: 320, y: 400 }, { x: 280, y: 400 }], walls: [] };
// The same piece moved off the sight line (y 600-1000): the model keys stay the same, the answer changes.
const WALL_AWAY = { ...WALL, polygon: [{ x: 280, y: 600 }, { x: 320, y: 600 }, { x: 320, y: 1000 }, { x: 280, y: 1000 }] };
const model = (id: string, x: number): Dict => ({ id, alive: true, base_mm: 32, position: { x, y: 100 }, wounds: 1, current_wounds: 1 });
const board = (terrain: Dict[]): Dict => ({
  meta: { phase: 8 },
  units: { a: { id: 'a', owner: 1, models: [model('a1', 100)] }, t: { id: 't', owner: 2, models: [model('t1', 500)] } },
  board: { terrain_features: structuredClone(terrain) },
});
const los = (b: Dict): boolean => checkLineOfSight(b.units.a.models[0], b.units.t.models[0], b, { memo: createTargetingMemo() });

test('equal terrain content shares answers; different terrain with the same model keys never does', () => {
  const blocked = board([WALL]);
  trackState(blocked);
  const clone = board([WALL]);
  trackState(clone);
  const away = board([WALL_AWAY]);
  trackState(away);
  assert.equal(los(blocked), false, 'the wall blocks');
  assert.equal(los(clone), false, 'a clone (another array, same content) answers the same');
  assert.equal(los(away), true, 'the same model keys over another terrain: not the cached answer');
  assert.equal(los(board([WALL])), false, 'an untracked board with that terrain');
  assert.equal(los(board([WALL_AWAY])), true);
});

test('a terrain write through the appliers is re-resolved on a pipeline state', () => {
  const s = board([WALL]);
  trackState(s);
  assert.equal(los(s), false);
  applyChanges(s, [{ op: 'set', path: 'board.terrain_features.0.polygon', value: structuredClone(WALL_AWAY.polygon) }]);
  assert.equal(los(s), true, 'same array, new content (terrainVersion moved)');
  applyChanges(s, [{ op: 'set', path: 'board.terrain_features', value: [structuredClone(WALL)] }]);
  assert.equal(los(s), false, 'a new array with the first content: its answers again');
});

test('W40K_LOS_CHECK=1: every table hit is recomputed and agrees', () => {
  const here = fileURLToPath(new URL('../src/rules/visibility.ts', import.meta.url));
  const epoch = fileURLToPath(new URL('../src/core/epoch.ts', import.meta.url));
  const script = `
    import { checkLineOfSight, createTargetingMemo } from ${JSON.stringify(here)};
    import { trackState } from ${JSON.stringify(epoch)};
    const WALL = ${JSON.stringify(WALL)};
    const model = (id, x) => ({ id, alive: true, base_mm: 32, position: { x, y: 100 }, wounds: 1, current_wounds: 1 });
    const board = () => ({ meta: { phase: 8 }, units: { a: { id: 'a', owner: 1, models: [model('a1', 100)] }, t: { id: 't', owner: 2, models: [model('t1', 500)] } }, board: { terrain_features: [structuredClone(WALL)] } });
    const out = [];
    for (let i = 0; i < 3; i++) { const b = board(); if (i < 2) trackState(b); out.push(checkLineOfSight(b.units.a.models[0], b.units.t.models[0], b, { memo: createTargetingMemo() })); }
    console.log(JSON.stringify(out));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, W40K_LOS_CHECK: '1' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').at(-1)!), [false, false, false]);
});

test('more terrain contents than the worker keeps (LRU): every answer stays exact, also for an evicted content', () => {
  // Six walls at different heights (6 contents > the 4 kept); a wall on the sight line (y 0-400) blocks.
  const walls = [0, 600, 1200, 1800, 2400, 0].map((y0, i) => ({ ...WALL, id: `w${i}`, polygon: [{ x: 280, y: y0 }, { x: 320, y: y0 }, { x: 320, y: y0 + 400 }, { x: 280, y: y0 + 400 }] }));
  for (let round = 0; round < 2; round++) {
    for (const w of walls) {
      const b = board([w]);
      trackState(b);
      assert.equal(los(b), w.polygon[0].y !== 0, `${w.id} round ${round}`);
    }
  }
});
