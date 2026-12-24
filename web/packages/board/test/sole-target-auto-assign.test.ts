// ShootingController._refresh_weapon_tree's sole-target auto-assign (Z2 sweep row 13): with exactly one eligible
// target every usable weapon is aimed at it (only bearers that reach it, auto_assigned: no deferred
// unit_selected_to_shoot window, LV-2; engine-valid only, F4). flows.soleTargetAutoAssigns. cus11e_c5_active.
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

function session() {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c5_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 8;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  const decl = (): void => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; s.dispatch(F.declineWindowAction(w)); } };
  decl();
  return { s, decl };
}

test('one eligible target: every usable weapon aimed at it, auto_assigned; then nothing left to do', () => {
  const { s, decl } = session();
  const U = 'U_SHIELD_CAPTAIN_A';
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: U }).success);
  decl();
  const targets = F.shootingTargets(s.ctx, s.state, U);
  assert.equal(targets.length, 1);
  const acts = F.soleTargetAutoAssigns(s.ctx, s.state, U);
  assert.ok(acts.length >= 1);
  const usable = weaponRows(s.ctx, s.state, U).filter((r) => !r.disabled).map((r) => r.weapon_id);
  for (const a of acts) {
    const p = a.payload as Dict;
    assert.equal(a.type, 'ASSIGN_TARGET');
    assert.equal(p.target_unit_id, targets[0]);
    assert.equal(p.auto_assigned, true);
    assert.ok(usable.includes(String(p.weapon_id)));
    assert.ok((p.model_ids as string[]).length > 0);
  }
  assert.ok(s.dispatchAll(acts).valid);
  assert.equal(F.pendingWindow(s.state), null, 'auto_assigned: no unit_selected_to_shoot window opened');
  assert.deepEqual(F.soleTargetAutoAssigns(s.ctx, s.state, U), [], 'every weapon aimed: nothing more');
});

test('two or more eligible targets: no auto-assign', () => {
  const { s, decl } = session();
  const U = 'U_PROSECUTORS_A';
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: U }).success);
  decl();
  assert.ok(F.shootingTargets(s.ctx, s.state, U).length >= 2);
  assert.deepEqual(F.soleTargetAutoAssigns(s.ctx, s.state, U), []);
});
