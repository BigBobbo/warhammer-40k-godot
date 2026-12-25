// MovementController's staged move (Godot parity, AI2 tutorial gap 1): the board's drop STAGES the models
// (BEGIN_* + STAGE_MODEL_MOVE, flows.ts unitMoveActions(..., confirm=false)); the view draws them at their staged
// destination (view.ts stagedPositions) while the unit's positions are unchanged; a second drag continues from there;
// "End This Unit's Move" (CONFIRM_UNIT_MOVE) writes them. pendingUnconfirmedMove(s) = what the board auto-confirms on a
// unit switch / End Movement (MovementController._auto_confirm_pending_move / _auto_confirm_all_pending_moves).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableActionsFor, boardView, liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { PX_PER_INCH } from '../src/move-preview.ts';
import { stagedPositions } from '../src/view.ts';
import { B, engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';
const U = 'U_CUSTODIAN_GUARD_C';

const session = () => liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'movement'), { seats: 'human' });
const alive = (s: Dict, u: string): Dict[] => (s.units[u].models as Dict[]).filter((m) => m.alive !== false);

test('a drop stages only: no CONFIRM_UNIT_MOVE; the default (one-step callers) still confirms', () => {
  const s = session();
  const staged = F.unitMoveActions(s.state, U, 0, -PX_PER_INCH, 'BEGIN_NORMAL_MOVE', null, false);
  assert.equal(staged[0].type, 'BEGIN_NORMAL_MOVE');
  assert.ok(staged.slice(1).every((a) => a.type === 'STAGE_MODEL_MOVE'), JSON.stringify(staged.map((a) => a.type)));
  assert.equal(F.unitMoveActions(s.state, U, 0, -PX_PER_INCH, 'BEGIN_NORMAL_MOVE').at(-1)!.type, 'CONFIRM_UNIT_MOVE');
});

test('staged: the unit is pending, its models drawn at the drop, positions unchanged; a second drag continues from there; End This Unit\'s Move writes them', () => {
  const s = session();
  const before = alive(s.state, U).map((m) => ({ id: String(m.id), x: Number(m.position.x), y: Number(m.position.y) }));
  assert.equal(F.pendingUnconfirmedMove(s.state, U), false);
  const v1 = s.dispatchAll(F.unitMoveActions(s.state, U, 0, -PX_PER_INCH, 'BEGIN_NORMAL_MOVE', null, false));
  assert.ok(v1.valid, v1.reason);
  assert.equal(F.pendingUnconfirmedMove(s.state, U), true);
  assert.deepEqual(F.pendingUnconfirmedMoves(s.state), [U]);
  // the unit's positions are not written yet
  assert.deepEqual(alive(s.state, U).map((m) => ({ id: String(m.id), x: Number(m.position.x), y: Number(m.position.y) })), before);
  // the view draws each model at its staged destination
  const sp = stagedPositions(s.state);
  const view = boardView(s.state).units.find((u) => u.id === U)!;
  for (const b of before) {
    const st = sp.get(`${U}:${b.id}`)!;
    assert.ok(st && Math.abs(st.x - b.x) < 1e-6 && Math.abs(st.y - (b.y - PX_PER_INCH)) < 1e-6, `${b.id} staged 1" up`);
    const mv = view.models.find((m) => m.modelId === b.id)!;
    assert.ok(mv.staged === true && Math.abs(mv.y - st.y) < 1e-6, `${b.id} drawn at the staged spot`);
  }
  // a second drag (no BEGIN: the move is under way) continues from the staged spots: 1" + 1" = 2" up
  const again = F.unitMoveActions(s.state, U, 0, -PX_PER_INCH, null, null, false);
  assert.ok(again.every((a) => a.type === 'STAGE_MODEL_MOVE'));
  const v2 = s.dispatchAll(again);
  assert.ok(v2.valid, v2.reason);
  // End This Unit's Move
  const r = s.dispatch({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: U, payload: {} });
  assert.ok(r.success, r.error);
  assert.equal(F.pendingUnconfirmedMove(s.state, U), false);
  assert.equal(stagedPositions(s.state).size, 0);
  for (const b of before) {
    const m = alive(s.state, U).find((x) => String(x.id) === b.id)!;
    assert.ok(Math.abs(Number(m.position.y) - (b.y - 2 * PX_PER_INCH)) < 1e-6, `${b.id} moved 2" up`);
  }
});

test('Reset Unit (RESET_UNIT_MOVE) drops the staged spots: nothing pending, the models drawn where they were', () => {
  const s = session();
  assert.ok(s.dispatchAll(F.unitMoveActions(s.state, U, 0, -2 * PX_PER_INCH, 'BEGIN_NORMAL_MOVE', null, false)).valid);
  const r = s.dispatch({ type: 'RESET_UNIT_MOVE', actor_unit_id: U, payload: {} });
  assert.ok(r.success, r.error);
  assert.equal(stagedPositions(s.state).size, 0);
  assert.equal(F.pendingUnconfirmedMove(s.state, U), false);
});

test('End Movement stays offered over staged moves (Main\'s button; the board auto-confirms them), not over a move begun with nothing staged', () => {
  const s = session();
  const ends = (): boolean => availableActionsFor(s.ctx as never, s.state).actions.some((a: Dict) => a.type === 'END_MOVEMENT');
  assert.equal(ends(), true, 'no move open: offered by the engine');
  assert.ok(s.dispatch({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: U }).success);
  assert.equal(ends(), false, 'begun, nothing staged: hidden (the engine would refuse it)');
  assert.ok(s.dispatchAll(F.unitMoveActions(s.state, U, 0, -PX_PER_INCH, null, null, false)).valid);
  assert.equal(ends(), true, 'staged: offered (End Movement confirms the staged move first)');
});

test('SHIFT corners (MovementController._stage_drag_path): the path is staged leg by leg and the engine sums it (1" up + 1" across = 2" used, not 1.4")', () => {
  const s = session();
  const acts = F.unitPathActions(s.state, U, [{ dx: 0, dy: -PX_PER_INCH }, { dx: PX_PER_INCH, dy: -PX_PER_INCH }], 'BEGIN_NORMAL_MOVE');
  assert.equal(acts[0].type, 'BEGIN_NORMAL_MOVE');
  const n = alive(s.state, U).length;
  assert.equal(acts.filter((a) => a.type === 'STAGE_MODEL_MOVE').length, 2 * n, 'one STAGE per model per leg');
  const v = s.dispatchAll(acts);
  assert.ok(v.valid, v.reason);
  const sm = (s.state.phase_state.movement.active_moves[U].staged_moves as Dict[])[0];
  assert.ok(Math.abs(Number(sm.total_distance) - 2) < 0.01, `path-summed distance ${sm.total_distance}`);
});

test('Ctrl snap (MovementController._snap_to_grid): 0.5" grid', () => {
  assert.deepEqual(F.snapHalfInch({ x: 29, y: 51 }), { x: 20, y: 60 });
  assert.deepEqual(F.snapHalfInch({ x: 31, y: -9 }), { x: 40, y: -0 });
});
