// W12-3 parity-audit row 32: Beastly Rage (Beastboss on Squigosaur: after
// making a Charge move, this model's melee weapons have [DEVASTATING WOUNDS]
// until the end of the turn). Godot: RulesEngine.gd:10028
// has_beastly_rage_active (flags.charged_this_turn and the ability), read at
// RulesEngine.gd:14287 in _resolve_melee_assignment_hits (melee only).
// Web: src/attack/faction.ts:75 hasBeastlyRageActive, read at
// src/attack/melee.ts:296 (resolveMeleeAssignmentHits, shared by the auto,
// interactive and staged melee paths).
// No Beastboss on the o34 board: the ability is put on the Warboss (its Kustom
// Choppa has no printed [DEVASTATING WOUNDS]).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import { hasBeastlyRageActive } from '../src/attack/faction.ts';
import { resolveMeleeHits } from '../src/attack/melee.ts';
import { SeedSource } from '../src/rng/index.ts';
import * as T from './support/ork-row-attack.ts';
import type { Dict } from './support/ork-row-attack.ts';

const BOSS = 'U_WARBOSS_A';
const CG = 'U_CUSTODIAN_GUARD_C';
const BR = 'Beastly Rage';

function board(ability: boolean, charged: boolean): Dict {
  const s = T.reload();
  T.setTurn(s, 2, 1, T.PHASE_FIGHT);
  if (ability) T.addAbility(s, BOSS, BR);
  T.flags(s, BOSS).charged_this_turn = charged;
  T.placeUnit(s, BOSS, 20, 22.8);
  T.placeUnit(s, CG, 20, 24, 2.0);
  return s;
}

test('Beastly Rage: active only with the ability AND a charge this turn', () => {
  assert.equal(hasBeastlyRageActive(T.u(board(true, true), BOSS)), true, 'ability + charged');
  assert.equal(hasBeastlyRageActive(T.u(board(true, false), BOSS)), false, 'ability, no charge');
  assert.equal(hasBeastlyRageActive(T.u(board(false, true), BOSS)), false, 'charged, no ability');
});

test('Beastly Rage: the melee pipeline gives the melee weapon [DEVASTATING WOUNDS] after a charge', () => {
  const on = board(true, true);
  const w = T.meleeWeapon(on, BOSS);
  assert.ok(w !== '', 'the Warboss has a melee weapon');
  let devCrits = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const a = T.melee(cloneValue(on), BOSS, CG, w, seed);
    const wa = T.block(a, 'wound_roll_melee');
    assert.equal(wa.devastating_wounds_weapon, true, `seed ${seed}: [DEVASTATING WOUNDS] with Beastly Rage after a charge`);
    if (Number(wa.critical_wounds) > 0) {
      devCrits += 1;
      assert.ok(Object.keys(T.block(a, 'devastating_wounds_11e')).length > 0, `seed ${seed}: the critical wounds resolve as devastating wounds ${JSON.stringify((a.dice ?? []).map((d: Dict) => d.context))}`);
    }
    for (const [why, s] of [['not charged', board(true, false)], ['no ability', board(false, true)]] as const) {
      const b = T.melee(cloneValue(s), BOSS, CG, w, seed);
      const wb = T.block(b, 'wound_roll_melee');
      assert.equal(wb.devastating_wounds_weapon, false, `seed ${seed}, ${why}: no [DEVASTATING WOUNDS]`);
      assert.equal(Object.keys(T.block(b, 'devastating_wounds_11e')).length, 0, `seed ${seed}, ${why}: no devastating-wounds step`);
    }
  }
  assert.ok(devCrits > 0, 'some seed rolled a critical wound');
});

test('Beastly Rage: the staged melee hit context carries it; declining the conversion (24.10) still turns it off', () => {
  const on = board(true, true);
  const w = T.meleeWeapon(on, BOSS);
  const act = (extra: Dict = {}): Dict => ({ type: 'FIGHT', actor_unit_id: BOSS, payload: { assignments: [{ attacker: BOSS, target: CG, weapon: w, ...extra }] } });
  const hc = (s: Dict, a: Dict): Dict => (resolveMeleeHits(T.aenv(s), a, cloneValue(s), new SeedSource({ testModeSeed: 3 }).newRng()).hit_context ?? {}) as Dict;
  assert.equal(hc(on, act()).weapon_has_devastating_wounds, true, 'staged: weapon_has_devastating_wounds');
  assert.equal(hc(board(true, false), act()).weapon_has_devastating_wounds, false, 'staged, not charged: no');
  assert.equal(hc(on, act({ devastating_wounds_choice: 'normal' })).weapon_has_devastating_wounds, false, "staged, the attacker chose 'normal': no");
});
