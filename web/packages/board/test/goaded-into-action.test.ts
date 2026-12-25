// GOADED INTO ACTION (Da Big Hunt): the enemy_has_shot card for a BEAST SNAGGA unit the enemy shot, then a surge move of up
// to D6" in the Shooting phase's reactive-move follow-up (ORK11E_REACTIVE_MOVE_*, the board's #reactive-move panel).
// Godot save ork11e_orks_reactive (P1 Custodes active, P2 Orks). TEST SETUP: P2's list gains Da Big Hunt and the Beast
// Snagga Boyz are moved 10" north of Custodian Guard Gamma (no recorded board has them in its range). The panel clicks
// are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import * as F from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { availableActionsFor } from '../src/actions.ts';
import { engineTables } from './support/cf-g01.ts';

const GOADED_PLACE = { unit: 'U_BEAST_SNAGGA_BOYZ_A', dx: 880, dy: -1216 };

function goaded() {
  const raw = (): Dict => {
    const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_orks_reactive.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
    assert.ok(r.ok, r.error);
    r.state.meta.phase = 8;
    for (const m of r.state.units[GOADED_PLACE.unit].models) if (m.position) { m.position.x += GOADED_PLACE.dx; m.position.y += GOADED_PLACE.dy; }
    return r.state;
  };
  const rc = (e: Dict) => ({ entry: e, testModeSeed: 7, rngCounter: 0, windowCursor: 0, seats: 'human' as const, prologue: 'start' as const });
  const t0 = liveSessionFromRecipe(engineTables() as never, rc(raw()));
  const s = liveSessionFromRecipe(engineTables() as never, rc(F.addDetachments(t0.ctx, raw(), 2, ['Da Big Hunt'])));
  const decl = (): void => { for (let i = 0; i < 8; i++) { const w = F.pendingWindow(s.state); if (!w || JSON.stringify(w).includes('goaded')) return; assert.ok(s.dispatch(F.declineWindowAction(w)).success); } };
  decl();
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_CUSTODIAN_GUARD_C' }).success);
  decl();
  const as = F.shootingAssignActions(s.ctx, s.state, 'U_CUSTODIAN_GUARD_C', GOADED_PLACE.unit).map((a) => a.payload);
  assert.ok(as.length > 0, 'the Custodians can shoot the Beast Snagga Boyz');
  assert.ok(s.dispatch({ type: 'SHOOT', actor_unit_id: 'U_CUSTODIAN_GUARD_C', payload: { assignments: as } }).success);
  decl();
  for (let i = 0; i < 6 && !JSON.stringify(F.pendingWindow(s.state) ?? {}).includes('goaded'); i++) {
    const av = availableActionsFor(s.ctx, s.state).actions as Dict[];
    if (av.some((a) => a.type === 'APPLY_SAVES')) assert.ok(s.dispatch({ type: 'ALLOCATE_SAVES', player: 2, payload: {} }).success);
    else { const c = av.find((a) => a.type === 'COMPLETE_SHOOTING_FOR_UNIT'); assert.ok(c); assert.ok(s.dispatch(F.asDispatchable(c) ?? c).success); }
    decl();
  }
  return s;
}

test('GOADED INTO ACTION: the enemy_has_shot card for the shot BEAST SNAGGA unit; used, a surge move of up to D6" is the reactive move', () => {
  const s = goaded();
  const w = F.pendingWindow(s.state)!;
  assert.equal(w.windowId, 'enemy_has_shot');
  assert.equal(w.player, 2);
  assert.ok(JSON.stringify(w).includes('faction_ork_da_big_hunt_goaded_into_action'));
  assert.ok(s.dispatch(F.useWindowAction(w, 'faction_ork_da_big_hunt_goaded_into_action', GOADED_PLACE.unit)).success);
  const rm = F.reactiveMove(s.state)!;
  assert.ok(rm, 'the reactive move is up');
  assert.equal(rm.kind, 'surge');
  assert.equal(rm.unitId, GOADED_PLACE.unit);
  assert.equal(rm.player, 2);
  assert.ok(rm.maxInches >= 1 && rm.maxInches <= 6, `D6 = ${rm.maxInches}`);
});
