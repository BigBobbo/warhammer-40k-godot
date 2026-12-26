// GODOT DEFECT Y4-20, the board side. Fixed: while the defender's reactive stratagem window is open the engine accepts
// only USE/DECLINE_REACTIVE_STRATAGEM, so the board waits on it (flows.reactiveWindowWait -> interact's #reactive-wait
// notice, no attacker controls). Faithful (Godot): no wait. cus11e_c7_enemy_shoot: P1's Flash Gitz shoot the Coronus,
// P2 is offered IN AURAMITE CLAD.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { liveSessionFromRecipe } from '../src/setup.ts';
import * as F from '../src/flows.ts';
import { availableActionsFor } from '../src/actions.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

function windowOpen(fixed: boolean) {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c7_enemy_shoot.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 8;
  r.state.meta.rules_profile = { fixed: fixed ? ['Y4-20'] : [] };
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'none' });
  const decl = (): void => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; s.dispatch(F.declineWindowAction(w)); } };
  decl();
  for (const a of [
    { type: 'SELECT_SHOOTER', actor_unit_id: 'U_FLASH_GITZ_A', player: 1 },
    { type: 'ASSIGN_TARGET', actor_unit_id: 'U_FLASH_GITZ_A', player: 1, payload: { weapon_id: 'snazzgun___dakka_ranged', target_unit_id: 'U_CORONUS_A' } },
    { type: 'CONFIRM_TARGETS', actor_unit_id: 'U_FLASH_GITZ_A', player: 1 },
  ]) { const d = s.dispatch(a); assert.ok(d.success, `${a.type}: ${String(d.error ?? '')}`); decl(); }
  assert.equal(s.state.phase_state?.shooting?.awaiting_reactive_stratagem, true, 'P2\'s reactive window is open');
  return s;
}

test('Y4-20 fixed: the board waits on the defender (reactiveWindowWait), the attacker is offered nothing but the defender\'s answer', () => {
  const s = windowOpen(true);
  assert.deepEqual(F.reactiveWindowWait(s.ctx, s.state), { defender: 2, shooterId: 'U_FLASH_GITZ_A' });
  const offered = (availableActionsFor(s.ctx, s.state).actions as Dict[]).map((a) => String(a.type));
  assert.ok(!offered.some((t) => ['RESOLVE_SHOOTING', 'RESOLVE_WEAPON_SEQUENCE', 'SELECT_SHOOTER', 'END_SHOOTING', 'SKIP_UNIT'].includes(t)), JSON.stringify(offered));
  assert.ok(s.dispatch({ type: 'DECLINE_REACTIVE_STRATAGEM', player: 2 }).success);
  assert.equal(F.reactiveWindowWait(s.ctx, s.state), null, 'answered: no wait');
});

test('Y4-20 faithful: no wait (Godot lets the attacker carry on)', () => {
  const s = windowOpen(false);
  assert.equal(F.reactiveWindowWait(s.ctx, s.state), null);
});
