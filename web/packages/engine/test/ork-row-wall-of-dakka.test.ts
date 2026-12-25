// W12-3 parity-audit row 31: Wall of Dakka (Bonebreaka: +1 to Hit when the
// target is within half the weapon's range). Godot: RulesEngine.gd:10914
// get_wall_of_dakka_hit_bonus (weapon_profile.range / 2.0, then
// is_target_within_range_inches), applied in the ranged hit step.
// Web: src/attack/faction.ts:121 getWallOfDakkaHitBonus, read at
// src/attack/ranged.ts:461 (HitModifier.PLUS_ONE + ledger "Wall of Dakka").
// No Bonebreaka on the o34 board: the ability is put on the Nobz (Kustom
// Shoota, 18" -> half range 9"); the check reads the ability name, as in Godot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import { HitModifier } from '../src/rules/modifiers.ts';
import { getWallOfDakkaHitBonus } from '../src/attack/faction.ts';
import * as T from './support/ork-row-attack.ts';
import type { Dict } from './support/ork-row-attack.ts';

const NOBZ = 'U_NOBZ_A';
const CG = 'U_CUSTODIAN_GUARD_C';
const WOD = 'Wall of Dakka';

/** `close`: ~5" apart (inside 9"); else ~13" apart (outside half range, inside 18"). */
function board(ability: boolean, close: boolean): Dict {
  const s = T.reload();
  if (ability) T.addAbility(s, NOBZ, WOD);
  T.placeUnit(s, NOBZ, 20, close ? 18 : 10);
  T.placeUnit(s, CG, 20, 24, 2.0);
  return s;
}

test('Wall of Dakka: +1 only within half the weapon range', () => {
  const s = board(true, true);
  const wid = T.rangedWeapon(s, NOBZ);
  const prof = T.profile(s, wid);
  assert.equal(Number(prof.range), 18, `the Nobz weapon (${wid}) is 18"`);
  const bonus = (b: Dict, p: Dict): number => getWallOfDakkaHitBonus(T.u(b, NOBZ), T.u(b, CG), p);
  assert.equal(bonus(s, prof), 1, 'within 9": +1');
  assert.equal(bonus(board(true, false), prof), 0, '~13" (beyond half range): none');
  assert.equal(bonus(board(true, false), { ...prof, range: 36 }), 1, 'the same 13" is inside half of a 36" weapon');
  assert.equal(bonus(board(false, true), prof), 0, 'no ability: none');
});

test('Wall of Dakka: the ranged pipeline adds +1 to Hit within half range (auto + interactive)', () => {
  const near = board(true, true);
  const far = board(true, false);
  const ctl = board(false, true);
  const wid = T.rangedWeapon(near, NOBZ);
  for (const [name, fn] of [['auto', T.auto], ['interactive', T.interactive]] as const) {
    let gained = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const a = T.block(fn(cloneValue(near), NOBZ, T.assign(near, NOBZ, wid, CG), seed), 'to_hit');
      const b = T.block(fn(cloneValue(far), NOBZ, T.assign(far, NOBZ, wid, CG), seed), 'to_hit');
      const c = T.block(fn(cloneValue(ctl), NOBZ, T.assign(ctl, NOBZ, wid, CG), seed), 'to_hit');
      assert.ok(T.ledgerHas(a, WOD) && T.ledgerHas(a, 'half range'), `${name}: ledger names Wall of Dakka ${JSON.stringify(a.modifier_ledger)}`);
      assert.ok((Number(a.modifiers_applied) & HitModifier.PLUS_ONE) !== 0, `${name}: PLUS_ONE bit`);
      assert.deepEqual(a.rolls_modified, (a.rolls_raw as number[]).map((r) => r + 1), `${name}: every hit roll +1`);
      assert.ok(!T.ledgerHas(b, WOD) && (Number(b.modifiers_applied) & HitModifier.PLUS_ONE) === 0, `${name}: beyond half range -> none`);
      assert.ok(!T.ledgerHas(c, WOD) && (Number(c.modifiers_applied) & HitModifier.PLUS_ONE) === 0, `${name}: no ability -> none`);
      assert.deepEqual(a.rolls_raw, c.rolls_raw, `${name}: same dice as the control`);
      gained += Number(a.successes) - Number(c.successes);
      assert.ok(Number(a.successes) >= Number(c.successes), `${name}: never fewer hits`);
    }
    assert.ok(gained > 0, `${name}: the +1 turned misses into hits (${gained})`);
  }
});
