// MovementController's SUPER-HEAVY WALKER MOBILE gamble (ISS-073, 24.35) and Turbo Boostas (Speedwaaagh!) toggles:
// flows.canShwMobileGamble / canTurboBoost pick the units, and the ticks ride BEGIN_* as shw_mobile_gamble /
// turbo_boost (BoardUI #withSkies). Fixtures: 40k/tests/saves/shw_walker_11e (U_STOMPA_TEST, a P1 SUPER-HEAVY
// WALKER) and ork11e_orks_active (P1 Orks with Warbikers, Deffkoptas, Trukk, Wazbom-free). Speedwaaagh! is a
// removed 10e detachment no 11e list can take, so the turbo test sets factions[1].detachment by hand, as Godot's
// own test does (test_ork_detachments_sweep.gd _set_detachment). The panel clicks are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import * as F from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { availableActionsFor } from '../src/actions.ts';
import { engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';

function movement(name: string, edit: (e: Dict) => void = () => {}) {
  const r = loadSave(readFileSync(new URL(`../../../../40k/tests/saves/${name}.w40ksave`, import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  const entry = r.state as Dict;
  entry.meta.phase = 7;
  edit(entry);
  return liveSessionFromRecipe(engineTables() as never, { entry, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
}

const acts = (s: ReturnType<typeof movement>, u: string): string[] => availableActionsFor(s.ctx, s.state).actions.filter((a: Dict) => (a.actor_unit_id ?? '') === u || a.actor_unit_id === undefined).map((a: Dict) => String(a.type));

test('SHW MOBILE gamble: only the SUPER-HEAVY WALKER; the tick rides BEGIN_NORMAL_MOVE; the D6 is rolled at move end', () => {
  const s = movement('shw_walker_11e');
  assert.equal(F.canShwMobileGamble(s.state, 'U_STOMPA_TEST'), true);
  assert.equal(F.canShwMobileGamble(s.state, 'U_TELEMON_HEAVY_DREADNOUGHT_I'), false, 'a WALKER that is not SUPER-HEAVY');
  assert.equal(F.canShwMobileGamble(s.state, 'U_CUSTODIAN_GUARD_B'), false);
  assert.ok(acts(s, 'U_STOMPA_TEST').includes('BEGIN_NORMAL_MOVE'));
  const r = s.dispatch({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_STOMPA_TEST', payload: { shw_mobile_gamble: true } });
  assert.ok(r.success, r.error);
  assert.equal(F.activeMove(s.state, 'U_STOMPA_TEST')?.shw_mobile, true, 'the move grants MOBILE');
  const end = availableActionsFor(s.ctx, s.state).actions.find((a: Dict) => /CONFIRM_UNIT_MOVE|END_NORMAL_MOVE/.test(String(a.type)) && a.actor_unit_id === 'U_STOMPA_TEST') as Dict;
  assert.ok(end, acts(s, 'U_STOMPA_TEST').join(','));
  const er = s.dispatch(end) as Dict;
  assert.ok(er.success, er.error);
  const roll = ((er.result?.dice ?? []) as Dict[]).find((d) => d.context === 'shw_mobile_gamble');
  assert.ok(roll && roll.rolls.length === 1, 'the MOBILE gamble D6 is rolled at move end');
  assert.equal(!!s.state.units.U_STOMPA_TEST.flags.battle_shocked, roll.rolls[0] === 1, 'a 1 battle-shocks the unit');
});

test('SHW: without the tick the move is not MOBILE', () => {
  const s = movement('shw_walker_11e');
  assert.ok(s.dispatch({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_STOMPA_TEST', payload: {} }).success);
  assert.equal(!!F.activeMove(s.state, 'U_STOMPA_TEST')?.shw_mobile, false);
});

test('Turbo Boostas: SPEED FREEKS / TRUKK of a Speedwaaagh! player, not AIRCRAFT; BEGIN_ADVANCE {turbo_boost} = flat 24" with no roll', () => {
  const plain = movement('ork11e_orks_active');
  assert.equal(F.canTurboBoost(plain.state, 'U_WARBIKERS_A'), false, 'War Horde: no turbo');
  const s = movement('ork11e_orks_active', (e) => { e.factions['1'].detachment = 'Speedwaaagh!'; });
  assert.equal(F.canTurboBoost(s.state, 'U_WARBIKERS_A'), true);
  assert.equal(F.canTurboBoost(s.state, 'U_TRUKK_A'), true);
  assert.equal(F.canTurboBoost(s.state, 'U_RUKKATRUKK_SQUIGBUGGIES_A'), true);
  const boyz = Object.keys(s.state.units).find((id) => /BOYZ/.test(id) && s.state.units[id].owner === 1);
  if (boyz) assert.equal(F.canTurboBoost(s.state, boyz), false, 'not SPEED FREEKS');
  assert.ok(acts(s, 'U_WARBIKERS_A').includes('BEGIN_ADVANCE'), acts(s, 'U_WARBIKERS_A').join(','));
  const r = s.dispatch({ type: 'BEGIN_ADVANCE', actor_unit_id: 'U_WARBIKERS_A', payload: { turbo_boost: true } });
  assert.ok(r.success, r.error);
  const md = F.activeMove(s.state, 'U_WARBIKERS_A')!;
  assert.equal(md.turbo_boost, true);
  assert.equal(Number(md.move_cap_inches ?? s.state.units.U_WARBIKERS_A.flags.move_cap_inches), 24, 'flat 24"');
});
