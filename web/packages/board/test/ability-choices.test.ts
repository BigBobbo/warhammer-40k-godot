// ShootingController._prompt_ability_choices (Z2 sweep row 25, 11e): assigning a [DEVASTATING WOUNDS] weapon asks the
// attacker's choices — flows.abilityChoicesFor / withAbilityChoices — and the ASSIGN_TARGET carries them into the
// phase's pending assignment (devastating_wounds_choice 'mortals' | 'normal', lethal_hits_choice 'auto' | 'roll'),
// which the attack sequence reads (RulesEngine: 24.10 / 24.23). cus11e_c5_active: the Telemon's arachnus storm cannon.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { liveSessionFromRecipe } from '../src/setup.ts';
import * as F from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const W = 'arachnus_storm_cannon_ranged';
function telemon() {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c5_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 8;
  // TEST SETUP: the Telemon 8" from the Nobz (the fixture leaves the storm cannon out of range of every enemy)
  const nob = (r.state.units.U_NOBZ_A.models as Dict[])[0].position as Dict;
  (r.state.units.U_TELEMON_A.models as Dict[])[0].position = { x: Number(nob.x), y: Number(nob.y) - 8 * 40 };
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  const decl = (): void => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; s.dispatch(F.declineWindowAction(w)); } };
  decl();
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_TELEMON_A' }).success);
  decl();
  const target = F.shootingTargets(s.ctx, s.state, 'U_TELEMON_A').find((t) => F.weaponAssign(s.ctx, s.state, 'U_TELEMON_A', W, t, { weapon: W, target: t }).action !== null)!;
  assert.ok(target, 'an enemy the storm cannon can reach');
  return { s, action: F.weaponAssign(s.ctx, s.state, 'U_TELEMON_A', W, target, { weapon: W, target }).action! };
}

test('abilityChoicesFor: a [DEVASTATING WOUNDS] weapon asks (no LETHAL HITS here); a weapon without it does not', () => {
  const { s } = telemon();
  assert.deepEqual(F.abilityChoicesFor(s.state, W), { lethal: false });
  const other = Object.keys(s.state.units).flatMap((u) => ((s.state.units[u].meta?.weapons ?? []) as Dict[]).map((w) => String(w.name ?? ''))).length;
  assert.ok(other > 0);
  assert.equal(F.abilityChoicesFor(s.state, 'big_shoota'), null, 'no Devastating Wounds: assigned straight away');
});

test('withAbilityChoices: Confirm with DEVASTATING WOUNDS off -> the pending assignment carries devastating_wounds_choice "normal"', () => {
  const { s, action } = telemon();
  const a = F.withAbilityChoices(action, false, null);
  assert.equal((a.payload as Dict).devastating_wounds_choice, 'normal');
  assert.equal(Object.prototype.hasOwnProperty.call(a.payload, 'lethal_hits_choice'), false, 'no LETHAL HITS: no lethal choice');
  assert.ok(s.dispatch(a).success);
  const pend = (s.state.phase_state.shooting.pending_assignments as Dict[]).find((p) => p.weapon_id === W)!;
  assert.equal(pend.devastating_wounds_choice, 'normal');
});

test('withAbilityChoices: the LETHAL HITS answer (auto / roll) when the weapon has both', () => {
  const a = F.withAbilityChoices({ type: 'ASSIGN_TARGET', payload: { weapon_id: 'x' } }, true, true);
  assert.deepEqual(a.payload, { weapon_id: 'x', devastating_wounds_choice: 'mortals', lethal_hits_choice: 'auto' });
  assert.equal((F.withAbilityChoices(a, true, false).payload as Dict).lethal_hits_choice, 'roll');
});
