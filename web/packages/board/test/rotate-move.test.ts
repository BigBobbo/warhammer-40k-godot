// MovementController Q/E rotation (Godot parity, AI2 tutorial gap 4): ±15° (ROTATE_STEP) on a pivotable base
// (_model_can_pivot); the turn travels in STAGE_MODEL_MOVE.rotation (flows.ts unitMoveActions `turn` /
// rotateInPlaceActions). Godot's MovementController writes the turn into the model before it stages, and its
// _validate_stage_model_move checks the STORED base (GODOT DEFECT Y3-STAGE-ROT: the AI's payload rotation is ignored).
// The web board writes nothing before the STAGE, so the engine checks the turned base only in the FIXED profile (new
// games): there a turned base the engine refuses shows as invalid in the board's preview (the drag's trial). In the
// Godot-faithful profile (Godot recordings, goldens) the stored base is checked.
// SETUP STUB: cf_g01's movers are on round bases; the test gives one Custodian Guard model an oval base.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rulesProfileChange } from '@w40k/engine/engine';
import { boardView, liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { B, engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';
const U = 'U_CUSTODIAN_GUARD_C';

/**
 * cf_g01 R1 P1 MOVEMENT with U's first model on a 70x40mm oval (long axis along y: rotation 90°) and its second model
 * 73px to its right (round 40mm base), both moved (setup) to the first clear spot of the board where the oval stages
 * in place — the engine's own trial picks it; the rest of the squad stands in line beside them. Turned back to 0° the oval's 55px half-length reaches the team-mate.
 */
function rig(fixed = true) {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'movement'), {
    seats: 'human',
    editEntry: fixed ? (e: Dict) => { for (const c of rulesProfileChange()) (e.meta as Dict).rules_profile = c.value; } : undefined,
  });
  const ms = (s.state.units[U].models as Dict[]).filter((m) => m.alive !== false);
  const [m1, m2, ...rest] = ms;
  m1.base_type = 'oval';
  m1.base_dimensions = { length: 70, width: 40 };
  m1.rotation = Math.PI / 2;
  const key = `${U}/${String(m1.id)}`;
  const only = new Set([key]);
  for (let y = 900; y < 1700; y += 40)
    for (let x = 200; x < 1500; x += 40) {
      m1.position = { x, y };
      m2.position = { x: x + 73, y };
      rest.forEach((m, i) => { m.position = { x: x + 73 + 66 * (i + 1), y }; }); // the squad stays one group (03.03)
      if (s.trial(F.unitMoveActions(s.state, U, 0, 0, 'BEGIN_NORMAL_MOVE', only, false)).valid) return { s, m1, key, only, gap: 73 };
    }
  throw new Error('no clear spot for the oval');
}

test('modelCanPivot (_model_can_pivot): non-round bases, and round bases over 32mm on a flying stem', () => {
  assert.equal(F.modelCanPivot({ base_type: 'circular', base_mm: 32 }), false);
  assert.equal(F.modelCanPivot({ base_type: 'circular', base_mm: 60 }), false);
  assert.equal(F.modelCanPivot({ base_type: 'circular', base_mm: 60, flying_stem: true }), true);
  assert.equal(F.modelCanPivot({ base_type: 'oval', base_dimensions: { length: 70, width: 40 } }), true);
  assert.equal(F.modelCanPivot({ base_type: 'rectangular', base_dimensions: { length: 100, width: 60 } }), true);
  assert.equal(F.ROTATE_STEP, Math.PI / 12);
});

test('the drag preview (trial of the drop) is the engine verdict AT the turned rotation: a turned oval that would overlap its team-mate is invalid', () => {
  const { s, key, only, gap } = rig();
  assert.ok(gap > 63 && gap < 86, `the team-mate is ${gap}px away: clear of the oval's 31.5px half-width (+31.5px), not of its 55px half-length`);
  assert.deepEqual(F.pivotableKeys(s.state, U), [key]);
  const drop = (turn: number) => F.unitMoveActions(s.state, U, 0, 0, 'BEGIN_NORMAL_MOVE', only, false, new Map([[key, turn]]));
  const stage = drop(0).find((a) => a.type === 'STAGE_MODEL_MOVE')!;
  assert.ok(Math.abs(Number(stage.payload.rotation) - Math.PI / 2) < 1e-9, 'no turn: the model keeps its rotation');
  assert.equal(s.trial(drop(0)).valid, true, 'unturned: valid');
  const turned = drop(Math.PI / 2);
  assert.ok(Math.abs(Number(turned.find((a) => a.type === 'STAGE_MODEL_MOVE')!.payload.rotation) - Math.PI) < 1e-9, 'turned 90°');
  const v = s.trial(turned);
  assert.equal(v.valid, false, 'turned 90°: the long axis reaches the team-mate');
  assert.match(v.reason, /Cannot end move on top of another model/);
  // one Q/E step (15°) still fits
  assert.equal(s.trial(drop(-F.ROTATE_STEP)).valid, true, '15° turn: valid');
});

test('Godot-faithful profile (GODOT DEFECT Y3-STAGE-ROT): the STAGE is checked at the stored base, so the same turned drop passes', () => {
  const { s, key, only } = rig(false);
  assert.equal(((s.state.meta as Dict).rules_profile?.fixed ?? []).includes('Y3-STAGE-ROT'), false, 'faithful: no fixes');
  const turned = F.unitMoveActions(s.state, U, 0, 0, 'BEGIN_NORMAL_MOVE', only, false, new Map([[key, Math.PI / 2]]));
  assert.equal(s.trial(turned).valid, true, 'faithful: checked at the stored 90° base (clear of the team-mate)');
});

test('rotate in place (pad_rotate_model_in_place): STAGE_MODEL_MOVE at the same spot, rotation ± 15°; the staged turn is drawn and written by End This Unit\'s Move', () => {
  const { s, m1, key } = rig();
  assert.ok(s.dispatch({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: U }).success);
  const acts = F.rotateInPlaceActions(s.state, U, [key], -F.ROTATE_STEP);
  assert.equal(acts.length, 1);
  assert.deepEqual(acts[0].payload.dest, [Number(m1.position.x), Number(m1.position.y)]);
  const v = s.dispatchAll(acts);
  assert.ok(v.valid, v.reason);
  const drawn = boardView(s.state).units.find((u) => u.id === U)!.models.find((m) => m.modelId === String(m1.id))!;
  assert.ok(drawn.staged === true && Math.abs(drawn.rotationDeg - 75) < 1e-6, `drawn at 75° (${drawn.rotationDeg})`);
  // a further 90° in place is refused by the engine (the oval would cover the team-mate)
  assert.equal(s.trial(F.rotateInPlaceActions(s.state, U, [key], Math.PI / 2)).valid, false);
  const r = s.dispatch({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: U, payload: {} });
  assert.ok(r.success, r.error);
  const m = (s.state.units[U].models as Dict[]).find((x) => String(x.id) === String(m1.id))!;
  assert.ok(Math.abs(Number(m.rotation) - (Math.PI / 2 - F.ROTATE_STEP)) < 1e-9, `CONFIRM wrote the turn (${m.rotation})`);
});

test('pivot cost (_check_and_apply_pivot_cost): owed once per move when the unit has a pivot value', () => {
  assert.deepEqual(F.pivotCostAction({ pivot_value: 2 }, U), { type: 'APPLY_PIVOT_COST', actor_unit_id: U });
  assert.equal(F.pivotCostAction({ pivot_value: 2, pivot_cost_applied: true }, U), null);
  assert.equal(F.pivotCostAction({ pivot_value: 0 }, U), null);
  assert.equal(F.pivotCostAction(null, U), null);
});
