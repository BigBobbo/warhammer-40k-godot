// W12-3 parity-audit row 28: Dat's Our Loot! (Lootas: re-roll Hit rolls of 1;
// re-roll all failed Hit rolls when the target is within range of an objective
// marker). Godot: RulesEngine.gd:10043 has_dats_our_loot / get_dats_our_loot_reroll_scope
// ("failed" near an objective, else "ones"), applied in the ranged hit step.
// Web: src/attack/faction.ts:100 getDatsOurLootRerollScope, read at
// src/attack/ranged.ts:494 (both the auto-resolve and the staged interactive copy).
// No fixture Lootas exist on the o34 board, so the ability is put on the Flash
// Gitz (the check reads the datasheet ability name only, as in Godot).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import { HitModifier } from '../src/rules/modifiers.ts';
import { getDatsOurLootRerollScope } from '../src/attack/faction.ts';
import * as T from './support/ork-row-attack.ts';
import type { Dict } from './support/ork-row-attack.ts';

const LOOTAS = 'U_FLASH_GITZ_A';
const CG = 'U_CUSTODIAN_GUARD_C';
const DOL = "Dat's Our Loot!";

/** `near`: the target sits on obj_center (22", 30"); else 6" away from every objective. */
function board(ability: boolean, near: boolean): Dict {
  const s = T.reload();
  if (ability) T.addAbility(s, LOOTAS, DOL);
  if (near) {
    T.placeUnit(s, LOOTAS, 22, 22, 1.4);
    T.placeUnit(s, CG, 22, 30, 2.0);
  } else {
    T.placeUnit(s, LOOTAS, 20, 16, 1.4);
    T.placeUnit(s, CG, 20, 24, 2.0);
  }
  return s;
}

test("Dat's Our Loot!: re-roll scope (none / ones / failed near an objective)", () => {
  const scope = (s: Dict): string => getDatsOurLootRerollScope(T.env(s), T.u(s, LOOTAS), T.u(s, CG), s);
  assert.equal(scope(board(false, true)), '', 'no ability: none');
  assert.equal(scope(board(true, false)), 'ones', 'target away from objectives: re-roll 1s');
  assert.equal(scope(board(true, true)), 'failed', 'target within range of an objective: re-roll all failed');
});

test("Dat's Our Loot!: the ranged pipeline re-rolls Hit rolls of 1 (target away from objectives)", () => {
  const s = board(true, false);
  const ctl = board(false, false);
  const wid = T.rangedWeapon(s, LOOTAS);
  for (const [name, fn] of [['auto', T.auto], ['interactive', T.interactive]] as const) {
    let ones = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const a = T.block(fn(cloneValue(s), LOOTAS, T.assign(s, LOOTAS, wid, CG), seed), 'to_hit');
      const b = T.block(fn(cloneValue(ctl), LOOTAS, T.assign(ctl, LOOTAS, wid, CG), seed), 'to_hit');
      assert.ok(T.ledgerHas(a, DOL) && T.ledgerHas(a, 'reroll_ones'), `${name} seed ${seed}: ledger names Dat's Our Loot! (re-roll 1s) ${JSON.stringify(a.modifier_ledger)}`);
      assert.ok((Number(a.modifiers_applied) & HitModifier.REROLL_ONES) !== 0, `${name}: REROLL_ONES bit`);
      assert.ok(!T.ledgerHas(b, DOL) && (b.rerolls ?? []).length === 0, `${name}: no ability -> no re-rolls`);
      const raw1 = (a.rolls_raw as number[]).filter((r) => r === 1).length;
      ones += raw1;
      assert.equal((a.rerolls ?? []).length, raw1, `${name} seed ${seed}: exactly the 1s re-rolled ${JSON.stringify(a.rerolls)} raw ${JSON.stringify(a.rolls_raw)}`);
      assert.ok((a.rerolls as Dict[]).every((r) => Number(r.original) === 1), `${name}: only 1s`);
    }
    assert.ok(ones > 0, `${name}: some seed rolled a 1`);
  }
});

test("Dat's Our Loot!: the ranged pipeline re-rolls every failed Hit roll when the target is near an objective", () => {
  const s = board(true, true);
  const ctl = board(false, true);
  const wid = T.rangedWeapon(s, LOOTAS);
  for (const [name, fn] of [['auto', T.auto], ['interactive', T.interactive]] as const) {
    let non1 = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const a = T.block(fn(cloneValue(s), LOOTAS, T.assign(s, LOOTAS, wid, CG), seed), 'to_hit');
      const b = T.block(fn(cloneValue(ctl), LOOTAS, T.assign(ctl, LOOTAS, wid, CG), seed), 'to_hit');
      assert.ok(T.ledgerHas(a, DOL) && T.ledgerHas(a, 'reroll_failed') && T.ledgerHas(a, 'objective marker'), `${name}: ledger names the full re-roll ${JSON.stringify(a.modifier_ledger)}`);
      assert.ok((Number(a.modifiers_applied) & HitModifier.REROLL_FAILED) !== 0, `${name}: REROLL_FAILED bit`);
      assert.ok(!T.ledgerHas(b, DOL), `${name}: no ability -> none`);
      const need = Number.parseInt(String(a.threshold), 10);
      const failed = (a.rolls_raw as number[]).filter((r) => r < need).length;
      assert.equal((a.rerolls ?? []).length, failed, `${name} seed ${seed}: every failed hit re-rolled (need ${need}) ${JSON.stringify(a.rerolls)} raw ${JSON.stringify(a.rolls_raw)}`);
      non1 += (a.rerolls as Dict[]).filter((r) => Number(r.original) !== 1).length;
    }
    assert.ok(non1 > 0, `${name}: a failed roll other than a 1 was re-rolled`);
  }
});
