// C1's planner hooks on the renderer: a host's raw attributes on g.unit / g.model (PlannerHooks.unitAttrs / modelAttrs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderBoardSvg } from '../src/index.ts';
import type { Dict } from '../src/flows.ts';

const st: Dict = {
  meta: { phase: 7, battle_round: 1, active_player: 1 },
  board: { size: { width: 44, height: 60 } },
  units: { P1: { owner: 1, status: 2, meta: { name: 'Boyz', keywords: [] }, models: [0, 1].map((i) => ({ id: `m${i + 1}`, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, position: { x: 400 + i * 60, y: 400 } })) } },
};

test('unitAttrs / modelAttrs: the host attributes on the unit group and each model (by index); none by default', () => {
  const plain = renderBoardSvg(st);
  assert.ok(!plain.includes('data-tok'));
  const svg = renderBoardSvg(st, { unitAttrs: (id) => `data-tok="A:${id}"`, modelAttrs: (id, i) => `data-tok-model="${id}:${i}"` });
  assert.match(svg, /<g class="unit"[^>]*data-unit="P1"[^>]*data-tok="A:P1">/);
  assert.deepEqual([...svg.matchAll(/data-model="(m\d)"[^>]*data-tok-model="P1:(\d)"/g)].map((m) => `${m[1]}=${m[2]}`), ['m1=0', 'm2=1']);
});
