// ShootingController._update_ui_state (Z2 sweep row 21): the Confirm button warns about unaimed guns —
// "Confirm (N weapons, M unassigned)" / "Confirm (N weapons)" / "Confirm Targets". ork11e_ab_shoot: the Tankbustas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { weaponRows } from '@w40k/engine/preview/shooting';
import { liveSessionFromRecipe } from '../src/setup.ts';
import * as F from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const U = 'U_TANKBUSTAS_A';
function tankbustas() {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_ab_shoot.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 8;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  const decl = (): void => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; s.dispatch(F.declineWindowAction(w)); } };
  decl();
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: U }).success);
  decl();
  return s;
}

test('nothing assigned: "Confirm Targets"', () => {
  const s = tankbustas();
  assert.equal(F.confirmTargetsLabel(s.ctx, s.state, U), 'Confirm Targets');
});

test('one weapon of several aimed: "Confirm (1 weapons, M unassigned)"; every weapon aimed: "Confirm (N weapons)"', () => {
  const s = tankbustas();
  const W = 'busta_rokkit_launcha___hunter_ranged';
  const o = F.weaponAssign(s.ctx, s.state, U, W, 'U_TELEMON_HEAVY_DREADNOUGHT_I', { weapon: W, target: 'T' });
  assert.ok(s.dispatch(o.action!).success);
  const usable = weaponRows(s.ctx, s.state, U).filter((r) => !r.disabled).length;
  assert.ok(usable >= 2, `usable weapons: ${usable}`);
  assert.match(F.confirmTargetsLabel(s.ctx, s.state, U), /^Confirm \(1 weapons, [1-9]\d* unassigned\)$/);
  // aim every other usable weapon at a target it can reach (as the quick-assign does), the hunter rokkits at the Contemptor
  for (const t of F.shootingTargets(s.ctx, s.state, U)) {
    const acts = F.shootingAssignActions(s.ctx, s.state, U, t);
    if (acts.length) assert.ok(s.dispatchAll(acts).valid);
  }
  const p = F.weaponAssign(s.ctx, s.state, U, W, 'U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H', { weapon: W, target: 'C' }).picker;
  if (p) assert.ok(s.dispatchAll(F.splitPickerActions(p, p.max)).valid);
  const n = new Set((s.state.phase_state.shooting.pending_assignments as Dict[]).map((a) => String(a.weapon_id))).size;
  assert.equal(F.confirmTargetsLabel(s.ctx, s.state, U), `Confirm (${n} weapons)`);
});

test('Apply to All (row 14): the last target for every weapon not aimed yet; the count is _count_unassigned_weapons', () => {
  const s = tankbustas();
  const W = 'busta_rokkit_launcha___hunter_ranged';
  const T = 'U_TELEMON_HEAVY_DREADNOUGHT_I';
  assert.ok(s.dispatch(F.weaponAssign(s.ctx, s.state, U, W, T, { weapon: W, target: T }).action!).success);
  const n = F.applyToAllCount(s.ctx, s.state, U);
  assert.ok(n >= 1, `remaining: ${n}`);
  const acts = F.applyToAllActions(s.ctx, s.state, U, T)!;
  assert.ok(acts.length >= 1 && acts.length <= n, `${acts.length} of ${n}`);
  assert.ok(acts.every((a) => a.type === 'ASSIGN_TARGET' && (a.payload as Dict).target_unit_id === T && (a.payload as Dict).weapon_id !== W), 'only the weapons not aimed yet, at the last target');
  assert.ok(s.dispatchAll(acts).valid);
  const aimed = new Set((s.state.phase_state.shooting.pending_assignments as Dict[]).map((a) => String(a.weapon_id)));
  assert.equal(aimed.size, 1 + acts.length);
  assert.equal(F.applyToAllActions(s.ctx, s.state, U, 'U_NOT_A_TARGET'), null, 'no longer eligible: nothing');
});
