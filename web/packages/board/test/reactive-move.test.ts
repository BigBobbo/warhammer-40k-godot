// The board's reactive-move helpers (flows.ts reactiveMove / reactiveStageAction / reactiveStageCurrent /
// clampTranslation / reactiveOriginCentre; LiveSession.trialState().result) on the Godot fixture
// 40k/tests/saves/cus11e_c7_shoot, Custodes Mobile Hunter used from the unit_has_shot window
// (sp/cus11e_ab_mobile_hunter). The panel / drag / Confirm clicks are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import * as F from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import type { LiveSession } from '../src/session.ts';
import { engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';

function mobileHunter(): LiveSession {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c7_shoot.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  const entry = r.state as Dict;
  entry.meta.phase = 8;
  const s = liveSessionFromRecipe(engineTables() as never, { entry, testModeSeed: 7, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  const go = (a: Dict): void => {
    const r = s.dispatch(a);
    assert.ok(r.success, `${a.type}: ${r.error}`);
  };
  const declineAll = (keep = ''): void => {
    for (let i = 0; i < 8; i++) {
      const w = F.pendingWindow(s.state);
      if (!w || (keep && JSON.stringify(w).includes(keep))) return;
      go(F.declineWindowAction(w));
    }
  };
  go({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_PALLAS_A' });
  declineAll();
  go({ type: 'CLEAR_ALL_ASSIGNMENTS', player: 1 });
  go({ type: 'ASSIGN_TARGET', actor_unit_id: 'U_PALLAS_A', payload: { weapon_id: 'twin_iliastus_accelerator_fusil_ranged', target_unit_id: 'U_BOYZ_B', model_ids: ['m1'] } });
  go({ type: 'CONFIRM_TARGETS' });
  declineAll();
  go({ type: 'RESOLVE_SHOOTING' });
  declineAll();
  go({ type: 'ALLOCATE_SAVES', payload: {} });
  declineAll();
  go({ type: 'COMPLETE_SHOOTING_FOR_UNIT', actor_unit_id: 'U_PALLAS_A' });
  declineAll('cus11e_ab_mobile_hunter');
  assert.equal(F.reactiveMove(s.state), null, 'no reactive move before the card');
  const w = F.pendingWindow(s.state)!;
  assert.equal(w.windowId, 'unit_has_shot');
  go(F.useWindowAction(w, 'cus11e_ab_mobile_hunter', 'U_PALLAS_A'));
  return s;
}

test('reactiveMove: the Shooting follow-up in progress (Mobile Hunter on the Pallas)', () => {
  const s = mobileHunter();
  const rm = F.reactiveMove(s.state)!;
  assert.ok(rm);
  assert.equal(rm.phase, 8);
  assert.equal(rm.player, 1);
  assert.equal(rm.kind, 'normal');
  assert.equal(rm.unitId, 'U_PALLAS_A');
  assert.equal(rm.source, 'Mobile Hunter');
  assert.equal(rm.maxInches, 3);
  assert.deepEqual(Object.keys(rm.origin), ['U_PALLAS_A:0']);
  assert.deepEqual(F.reactiveOriginCentre(rm), rm.origin['U_PALLAS_A:0']);
  assert.deepEqual(F.reactiveGroupUnits(rm), ['U_PALLAS_A']);
  const c = F.clampTranslation(rm, { x: 300, y: 400 });
  assert.ok(Math.abs(Math.hypot(c.x, c.y) - 120) < 1e-9 && Math.abs(c.x / c.y - 0.75) < 1e-9, 'clamped to 3" along the drag');
  assert.deepEqual(F.clampTranslation(rm, { x: 40, y: 40 }), { x: 40, y: 40 });
});

test('trialState().result: the phase move info for a staged translation, and for the models where they are', () => {
  const s = mobileHunter();
  const rm = F.reactiveMove(s.state)!;
  const at = s.trialState([F.reactiveStageCurrent(s.state, rm)]);
  assert.ok(at.verdict.valid, at.verdict.reason);
  assert.equal(at.result?.ork11e_reactive_move?.moved_inches, 0);
  const t = s.trialState([F.reactiveStageAction(rm, { x: 40, y: 40 })]);
  const info = t.result?.ork11e_reactive_move as Dict;
  assert.equal(info.valid, true, JSON.stringify(info.violations));
  assert.ok(Math.abs(info.moved_inches - Math.SQRT2) < 1e-3);
  assert.equal(F.reactiveMove(s.state)!.translation.x, 0, 'a trial leaves the session alone');
  // staged + confirmed for real: the move is over
  assert.ok(s.dispatch(F.reactiveStageAction(rm, { x: 40, y: 40 })).success);
  assert.deepEqual(F.reactiveMove(s.state)!.translation, { x: 40, y: 40 });
  assert.ok(s.dispatch(F.reactiveMoveAction(rm, 'ORK11E_REACTIVE_MOVE_CONFIRM')).success);
  assert.equal(F.reactiveMove(s.state), null);
});
