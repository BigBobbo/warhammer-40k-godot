// The vision map (Godot Shift+L, VisionMapOverlay v2) as state (src/vision-map.ts) on the Godot save ork11e_ab_fight_end
// (44 terrain features): the ray-cast sweep for one unit gives a genuine seen / hidden mix, its rendered fans agree with
// the exact per-point judge (run_self_check part B: 0 mismatches), the unit list follows VisionMapPanel, and a unit with
// nothing on the board reports why. The real Shift+L / list clicks are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { STATE_HIDDEN, STATE_UNKNOWN, STATE_VISIBLE, VisionMap, visionMapUnits } from '../src/vision-map.ts';
import type { Dict } from '../src/flows.ts';

const S = (loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_ab_fight_end.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict).state as Dict;

test('vision map: unit list (owner, name), the sweep shades a seen / hidden mix, fans agree with the exact judge', () => {
  const rows = visionMapUnits(S);
  assert.ok(rows.length >= 2);
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].owner < rows[i].owner || (rows[i - 1].owner === rows[i].owner && rows[i - 1].name <= rows[i].name), 'sorted by owner, then name');
  const t0 = Date.now();
  const vm = new VisionMap(S, rows[0].uid);
  const ms = Date.now() - t0;
  assert.equal(vm.reason, '');
  assert.ok(vm.observerCount >= 1 && vm.totalRays > 100, `${vm.observerCount} observers, ${vm.totalRays} rays (${ms} ms)`);
  const r = vm.seenRatio();
  assert.ok(r > 0.02 && r < 0.98, `a genuine mix: ${Math.round(r * 100)}% of the board in sight`);
  const c = vm.selfCheck(200);
  assert.equal(c.mismatches, 0, JSON.stringify(c));
  assert.ok(c.checked > 150, JSON.stringify(c));
  assert.equal(vm.pointStateAt({ x: -5, y: 10 }), STATE_UNKNOWN, 'off the board: unknown');
  const own = S.units[rows[0].uid].models.find((m: Dict) => m.alive !== false).position;
  assert.equal(vm.pointStateAt({ x: own.x + 1, y: own.y }), STATE_VISIBLE, 'a model sees its own spot');
  assert.ok([STATE_VISIBLE, STATE_HIDDEN].includes(vm.pointStateAt({ x: 880, y: 1200 })));
  assert.match(vm.svg(), /^<g class="vision-map"[^>]*opacity="0.36"/);
  const none = new VisionMap(S, 'NO_SUCH_UNIT');
  assert.equal(none.reason, 'Unit not found');
  assert.equal(none.svg(), '');
});
