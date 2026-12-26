// W12-3 parity-audit row 29: Pyromaniaks (Burna Boyz: TORRENT weapons re-roll
// Wound rolls of 1 against a target within 6"; re-roll every failed Wound roll
// when that target is also within range of an objective marker).
// Godot: RulesEngine.gd:10945 get_pyromaniaks_reroll_scope ("" without the
// ability / not Torrent / beyond 6"; "failed" near an objective; else "ones"),
// read in the ranged wound step and in the Fire Overwatch wound step.
// Web: src/attack/faction.ts:133, read at src/attack/ranged.ts:969 (ledger +
// WoundModifier bits) and src/attack/overwatch.ts:153 (inline re-rolls).
// No Burna Boyz on the o34 board: the ability is put on the Deff Dread, whose
// Skorcha is a TORRENT weapon (the check reads the ability name, as in Godot).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import { WoundModifier } from '../src/rules/modifiers.ts';
import { getPyromaniaksRerollScope } from '../src/attack/faction.ts';
import { resolveOverwatchAssignment } from '../src/attack/overwatch.ts';
import { GodotRng } from '../src/rng/index.ts';
import * as T from './support/ork-row-attack.ts';
import type { Dict } from './support/ork-row-attack.ts';

const PYRO = 'U_DEFF_DREAD_A';
const CG = 'U_CUSTODIAN_GUARD_C';
const NAME = 'Pyromaniaks';

type Spot = 'near_obj' | 'close' | 'far';
/** near_obj: target on obj_center, within 6"; close: within 6", 6" from every objective; far: 9" away. */
function board(ability: boolean, spot: Spot): Dict {
  const s = T.reload();
  if (ability) T.addAbility(s, PYRO, NAME);
  if (spot === 'near_obj') {
    T.placeUnit(s, PYRO, 22, 26);
    T.placeUnit(s, CG, 22, 30, 2.0);
  } else {
    T.placeUnit(s, PYRO, 20, spot === 'close' ? 20 : 15);
    T.placeUnit(s, CG, 20, 24, 2.0);
  }
  return s;
}

test('Pyromaniaks: re-roll scope (ability, TORRENT weapon, within 6", objective)', () => {
  const sc = (s: Dict, wid: string): string => getPyromaniaksRerollScope(T.env(s), T.u(s, PYRO), T.u(s, CG), wid, s, T.aenv(s).tables);
  const s = board(true, 'close');
  const skorcha = T.rangedWeapon(s, PYRO, 'skorcha');
  const bigShoota = T.rangedWeapon(s, PYRO, 'big_shoota');
  assert.ok(skorcha !== '' && bigShoota !== '', 'Deff Dread: Skorcha + Big Shoota');
  assert.equal(sc(board(false, 'close'), skorcha), '', 'no ability: none');
  assert.equal(sc(s, skorcha), 'ones', 'TORRENT within 6": re-roll 1s');
  assert.equal(sc(s, bigShoota), '', 'not TORRENT: none');
  assert.equal(sc(board(true, 'far'), skorcha), '', 'beyond 6": none');
  assert.equal(sc(board(true, 'near_obj'), skorcha), 'failed', 'within 6" and near an objective: re-roll all failed');
});

function woundBlocks(s: Dict, ctl: Dict, seed: number, fn: typeof T.auto): [Dict, Dict] {
  const wid = T.rangedWeapon(s, PYRO, 'skorcha');
  return [T.block(fn(cloneValue(s), PYRO, T.assign(s, PYRO, wid, CG), seed), 'to_wound'), T.block(fn(cloneValue(ctl), PYRO, T.assign(ctl, PYRO, wid, CG), seed), 'to_wound')];
}

test('Pyromaniaks: the ranged pipeline re-rolls Wound rolls of 1 (TORRENT, within 6")', () => {
  const s = board(true, 'close');
  const ctl = board(false, 'close');
  for (const [name, fn] of [['auto', T.auto], ['interactive', T.interactive]] as const) {
    let ones = 0;
    for (let seed = 1; seed <= 15; seed++) {
      const [a, b] = woundBlocks(s, ctl, seed, fn);
      assert.ok(Object.keys(a).length > 0, `${name} seed ${seed}: a wound block`);
      assert.ok(T.ledgerHas(a, NAME) && T.ledgerHas(a, 'reroll_ones'), `${name}: ledger names Pyromaniaks (re-roll 1s) ${JSON.stringify(a.modifier_ledger)}`);
      assert.ok((Number(a.wound_modifiers_applied) & WoundModifier.REROLL_ONES) !== 0, `${name}: REROLL_ONES bit (${a.wound_modifiers_applied})`);
      assert.ok(!T.ledgerHas(b, NAME) && (b.wound_rerolls ?? []).length === 0, `${name}: no ability -> no wound re-rolls`);
      const raw1 = (a.rolls_raw as number[]).filter((r) => r === 1).length;
      ones += raw1;
      assert.equal((a.wound_rerolls ?? []).length, raw1, `${name} seed ${seed}: exactly the 1s re-rolled ${JSON.stringify(a.wound_rerolls)} raw ${JSON.stringify(a.rolls_raw)}`);
    }
    assert.ok(ones > 0, `${name}: some seed rolled a 1`);
  }
});

test('Pyromaniaks: no re-roll beyond 6"', () => {
  const s = board(true, 'far');
  for (const [name, fn] of [['auto', T.auto], ['interactive', T.interactive]] as const) {
    for (let seed = 1; seed <= 5; seed++) {
      const [a] = woundBlocks(s, s, seed, fn);
      assert.ok(!T.ledgerHas(a, NAME) && (a.wound_rerolls ?? []).length === 0, `${name}: beyond 6" -> none`);
    }
  }
});

test('Pyromaniaks: the ranged pipeline re-rolls every failed Wound roll near an objective', () => {
  const s = board(true, 'near_obj');
  const ctl = board(false, 'near_obj');
  for (const [name, fn] of [['auto', T.auto], ['interactive', T.interactive]] as const) {
    let non1 = 0;
    for (let seed = 1; seed <= 15; seed++) {
      const [a, b] = woundBlocks(s, ctl, seed, fn);
      assert.ok(T.ledgerHas(a, NAME) && T.ledgerHas(a, 'reroll_failed'), `${name}: ledger names the full re-roll ${JSON.stringify(a.modifier_ledger)}`);
      assert.ok((Number(a.wound_modifiers_applied) & WoundModifier.REROLL_FAILED) !== 0, `${name}: REROLL_FAILED bit`);
      assert.ok(!T.ledgerHas(b, NAME), `${name}: no ability -> none`);
      const need = Number.parseInt(String(a.threshold), 10);
      const failed = (a.rolls_raw as number[]).filter((r) => r < need).length;
      assert.equal((a.wound_rerolls ?? []).length, failed, `${name} seed ${seed}: every failed wound re-rolled (need ${need}) ${JSON.stringify(a.wound_rerolls)} raw ${JSON.stringify(a.rolls_raw)}`);
      non1 += (a.wound_rerolls as Dict[]).filter((r) => Number(r.original) !== 1).length;
    }
    assert.ok(non1 > 0, `${name}: a failed wound other than a 1 was re-rolled`);
  }
});

test('Pyromaniaks: Fire Overwatch re-rolls the Wound rolls inline (ones within 6", failed near an objective)', () => {
  for (const [spot, scope] of [['close', 'ones'], ['near_obj', 'failed']] as const) {
    const s = board(true, spot);
    const ctl = board(false, spot);
    const wid = T.rangedWeapon(s, PYRO, 'skorcha');
    const a0 = { weapon_id: wid, model_ids: ['m1'], modifiers: {} };
    let gained = 0;
    let checked = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const a = resolveOverwatchAssignment(T.aenv(s), a0, PYRO, CG, cloneValue(s), new GodotRng(BigInt(seed)));
      const b = resolveOverwatchAssignment(T.aenv(ctl), a0, PYRO, CG, cloneValue(ctl), new GodotRng(BigInt(seed)));
      const wa = T.block(a, 'to_wound');
      const wb = T.block(b, 'to_wound');
      if (Object.keys(wa).length === 0) continue;
      // The wound dice are rolled as one batch before any re-roll: identical raw dice.
      assert.deepEqual(wa.rolls_raw, wb.rolls_raw, `seed ${seed}: same wound dice`);
      const need = Number.parseInt(String(wa.threshold), 10);
      const raw = wa.rolls_raw as number[];
      const rerollable = scope === 'ones' ? raw.filter((r) => r === 1).length : raw.filter((r) => r < need).length;
      if (rerollable === 0) continue;
      checked += 1;
      const d = Number(a.wounds) - Number(b.wounds);
      assert.ok(d >= 0 && d <= rerollable, `${spot} seed ${seed}: re-rolls only add wounds, at most one per re-rollable die (${a.wounds} vs ${b.wounds}, ${rerollable})`);
      gained += d;
    }
    assert.ok(checked > 0, `${spot}: some Overwatch wound roll was re-rollable`);
    assert.ok(gained > 0, `${spot}: Pyromaniaks re-rolls turned failed Overwatch wound rolls into wounds (${gained} over ${checked} seeds)`);
  }
});
