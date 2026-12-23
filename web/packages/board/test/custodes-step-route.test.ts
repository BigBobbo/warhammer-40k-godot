// FightController._cus11e_route_step_unit (FightController.gd:2798, :2974) on the board: choosing a unit to pile in
// first sends CUS11E_SELECT_PILE_IN_UNIT (ui-kit custodesStepRoute) when its owner has a unit_selected_to_pile_in card,
// so LIGHTNING WRATH (Dread Host) can be used. Fixture: 40k/tests/saves/cus11e_c7_fight at the FIGHT start (P1
// Custodes, Guardians of the Throne). TEST SETUP: the army list gains Dread Host (flows.addDetachments, as the ui-kit
// test's withDetachments) — the recorded army has no such card, and then nothing is routed (asserted). The board
// clicks (BoardUI.routeStepUnit on select / drag) are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { custodesStepRoute, windowRequest } from '@w40k/ui-kit';
import * as F from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { availableActionsFor } from '../src/actions.ts';
import { engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';

function fight(detachments: string[] = []) {
  const load = (): Dict => {
    const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c7_fight.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
    assert.ok(r.ok, r.error);
    r.state.meta.phase = 10;
    return r.state;
  };
  const recipe = (entry: Dict) => ({ entry, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human' as const, prologue: 'start' as const });
  let s = liveSessionFromRecipe(engineTables() as never, recipe(load()));
  if (detachments.length) s = liveSessionFromRecipe(engineTables() as never, recipe(F.addDetachments(s.ctx, load(), 1, detachments)));
  // the FIGHT start's phase_start window (Moment Shackle ...): declined, not under test
  for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; assert.ok(s.dispatch(F.declineWindowAction(w)).success); }
  return s;
}

test('pile-in route: the recorded army (no unit_selected_to_pile_in card) routes nothing — the move starts at once', () => {
  const s = fight();
  assert.ok(availableActionsFor(s.ctx, s.state).actions.some((a: Dict) => a.type === 'PILE_IN' && (a.unit_id ?? a.actor_unit_id) === 'U_TRAJANN_A'));
  assert.equal(custodesStepRoute(s.ctx as never, s.state as never, 'pile_in', 'U_TRAJANN_A'), null);
});

test('pile-in route with Dread Host: CUS11E_SELECT_PILE_IN_UNIT opens the LIGHTNING WRATH window; answered, the unit piles in; asked once', () => {
  const s = fight(['Dread Host']);
  const route = custodesStepRoute(s.ctx as never, s.state as never, 'pile_in', 'U_TRAJANN_A') as Dict;
  assert.deepEqual(route, { type: 'CUS11E_SELECT_PILE_IN_UNIT', unit_id: 'U_TRAJANN_A', player: 1 });
  assert.ok(s.validate(route).valid);
  const r = s.dispatch(route);
  assert.ok(r.success, r.error);
  const w = windowRequest(s.state as never)!;
  assert.ok(w && /Unit Selected To Pile In/.test(w.title), w?.title);
  const lw = w.options.find((o) => /lightning_wrath/.test(String(o.action.stratagem_id ?? '')));
  assert.ok(lw, w.options.map((o) => o.action.stratagem_id).join(','));
  assert.equal(s.state.phase_state.fight._cus11e_step_asked['pile_in:U_TRAJANN_A'], true);
  const cp0 = Number(s.state.players['1'].cp);
  const u = s.dispatch(lw!.action as Dict);
  assert.ok(u.success, u.error);
  assert.ok(Number(s.state.players['1'].cp) < cp0, 'LIGHTNING WRATH paid');
  assert.equal(F.pendingWindow(s.state), null);
  assert.ok(availableActionsFor(s.ctx, s.state).actions.some((a: Dict) => a.type === 'PILE_IN' && (a.unit_id ?? a.actor_unit_id) === 'U_TRAJANN_A'), 'the unit can now pile in');
  // a second route is not a second window (the board does not send it: _cus11e_step_asked)
  const again = s.dispatch(route);
  assert.ok(again.success);
  assert.equal(F.pendingWindow(s.state), null);
});
