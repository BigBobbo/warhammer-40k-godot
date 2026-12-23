// MovementController multi-select helpers (flows.ts: allGroupKeys / modelsInBox; move-preview.ts: groupDragPreview)
// on cf_g01's first live MOVEMENT. The BoardUI gestures (box / Ctrl-click / group drag / partial drop) are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { groupDragPreview, PX_PER_INCH } from '../src/move-preview.ts';
import { B, engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';
const U = 'U_CUSTODIAN_GUARD_C';

const session = () => liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'movement'), { seats: 'human' });

test('allGroupKeys: every alive model of the unit (and its attached characters), as `${unit}/${model}`', () => {
  const s = session();
  const alive = (s.state.units[U].models as Dict[]).filter((m) => m.alive !== false);
  assert.deepEqual(F.allGroupKeys(s.state, U), alive.map((m) => `${U}/${m.id}`));
  const led = Object.keys(s.state.units).find((id) => F.attachedCharacters(s.state, id).length > 0);
  if (led) {
    const keys = F.allGroupKeys(s.state, led);
    for (const c of F.attachedCharacters(s.state, led)) assert.ok(keys.some((k) => k.startsWith(`${c}/`)), `attached ${c} in ${led}'s group`);
  }
});

test('modelsInBox: the models whose centre is inside the box, either corner order', () => {
  const s = session();
  const ms = (s.state.units[U].models as Dict[]).filter((m) => m.alive !== false).sort((a, b) => a.position.x - b.position.x);
  const [a, b] = ms;
  const lo = { x: a.position.x - 5, y: a.position.y - 5 };
  const hi = { x: b.position.x + 5, y: b.position.y + 5 };
  assert.deepEqual(F.modelsInBox(s.state, U, lo, hi).sort(), [`${U}/${a.id}`, `${U}/${b.id}`].sort());
  assert.deepEqual(F.modelsInBox(s.state, U, hi, lo).sort(), [`${U}/${a.id}`, `${U}/${b.id}`].sort());
  assert.deepEqual(F.modelsInBox(s.state, U, { x: -100, y: -100 }, { x: -50, y: -50 }), []);
});

test('groupDragPreview: held to the tightest member (cap - the most spent), Max Used / Min Left', () => {
  const s = session();
  const keys = F.allGroupKeys(s.state, U);
  const t = s.trialState!([{ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: U }]);
  assert.ok(t.verdict.valid, t.verdict.reason);
  const short = groupDragPreview(t.state, U, keys, 0, -2 * PX_PER_INCH);
  assert.equal(short.clamped, false);
  assert.equal(short.capInches, 6);
  assert.ok(Math.abs(short.maxUsedInches - 2) < 1e-9 && Math.abs(short.minLeftInches! - 4) < 1e-9, JSON.stringify(short));
  const far = groupDragPreview(t.state, U, keys, 0, -10 * PX_PER_INCH);
  assert.equal(far.clamped, true);
  assert.ok(Math.abs(far.dy + 6 * PX_PER_INCH) < 1e-6 && Math.abs(far.minLeftInches!) < 1e-9, JSON.stringify(far));
  // one member already moved 1": the formation's budget is 5"
  const moved = s.trialState!(F.unitMoveActions(s.state, U, 0, -PX_PER_INCH, 'BEGIN_NORMAL_MOVE', new Set([keys[0]])));
  assert.ok(moved.verdict.valid, moved.verdict.reason);
  const tight = groupDragPreview(moved.state, U, keys, 0, -10 * PX_PER_INCH);
  assert.ok(tight.clamped && Math.abs(tight.dy + 5 * PX_PER_INCH) < 0.01, `5" left for the formation: ${JSON.stringify(tight)}`);
  assert.equal(groupDragPreview(moved.state, U, keys, 0, -10 * PX_PER_INCH, false).clamped, false, 'clamp off');
});
