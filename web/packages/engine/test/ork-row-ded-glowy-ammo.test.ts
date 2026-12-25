// W12-3 parity-audit row 33: Ded Glowy Ammo (Aura) (Kaptin Badrukk: while an
// enemy INFANTRY unit is within 6" of this model, subtract 1 from that unit's
// Toughness). Godot: RulesEngine.gd:6314 get_ded_glowy_ammo_toughness_penalty
// (enemy INFANTRY target; an alive, not-embarked source of the other player
// with the ability directly or on an alive attached character, the range then
// measured from the bodyguard; <= 6" edge-to-edge; 1 at most), applied to the
// toughness in the ranged, melee and Fire Overwatch wound steps.
// Web: src/attack/faction.ts:142, read at src/attack/ranged.ts:869,
// src/attack/melee.ts:276 and src/attack/overwatch.ts:130.
// No Kaptin Badrukk on the o34 board: the aura is put on the Nobz (and, for the
// attached-character clause, on the Warboss led into Boyz B). The target is
// Custodian Guard C (INFANTRY, T7): S6 wounds T7 on a 5+ and T6 on a 4+.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import { getDedGlowyAmmoToughnessPenalty } from '../src/attack/faction.ts';
import { resolveOverwatchAssignment } from '../src/attack/overwatch.ts';
import { GodotRng } from '../src/rng/index.ts';
import * as T from './support/ork-row-attack.ts';
import type { Dict } from './support/ork-row-attack.ts';

const SRC = 'U_NOBZ_A';
const CG = 'U_CUSTODIAN_GUARD_C';
const JET = 'U_DAKKAJET_A';
const BOSS = 'U_WARBOSS_A';
const AURA = 'Ded Glowy Ammo (Aura)';

/** The Nobz ~3" from the Guard (`near`) or ~11" away; the Dakkajet 12" from the Guard. */
function board(ability: boolean, near = true): Dict {
  const s = T.reload();
  if (ability) T.addAbility(s, SRC, AURA);
  T.placeUnit(s, SRC, 20, near ? 20 : 12);
  T.placeUnit(s, CG, 20, 24, 2.0);
  T.placeUnit(s, JET, 34, 12);
  return s;
}
const pen = (s: Dict): number => getDedGlowyAmmoToughnessPenalty(T.env(s), T.u(s, CG), s);

test('Ded Glowy Ammo (Aura): who suffers -1 Toughness', () => {
  assert.equal(pen(board(true)), 1, 'enemy INFANTRY within 6" of the aura: -1');
  assert.equal(pen(board(false)), 0, 'no aura: 0');
  assert.equal(pen(board(true, false)), 0, 'beyond 6": 0');
  const notInf = board(true);
  T.u(notInf, CG).meta.keywords = (T.u(notInf, CG).meta.keywords as string[]).filter((k) => k !== 'INFANTRY');
  assert.equal(pen(notInf), 0, 'not INFANTRY: 0');
  const friendly = board(true);
  T.u(friendly, CG).owner = 1;
  assert.equal(pen(friendly), 0, 'a friendly unit: 0 (the aura hits enemies)');
  const dead = board(true);
  for (const m of T.u(dead, SRC).models) m.alive = false;
  assert.equal(pen(dead), 0, 'the source destroyed: 0');
  const embarked = board(true);
  T.u(embarked, SRC).embarked_in = 'U_TRUKK_A';
  assert.equal(pen(embarked), 0, 'the source embarked: 0');
  const nullEmb = board(true);
  T.u(nullEmb, SRC).embarked_in = null;
  assert.equal(pen(nullEmb), 1, 'embarked_in null (T-029a saves): still a source');
  const twice = board(true);
  T.addAbility(twice, 'U_BOYZ_B', AURA);
  T.placeUnit(twice, 'U_BOYZ_B', 20, 28, 1.2);
  assert.equal(pen(twice), 1, 'two sources do not stack');
});

test('Ded Glowy Ammo (Aura): an attached character carries it, measured from its bodyguard', () => {
  const s = T.reload();
  assert.deepEqual(T.u(s, 'U_BOYZ_B').attachment_data.attached_characters, [BOSS], 'fixture: the Warboss leads Boyz B');
  T.addAbility(s, BOSS, AURA);
  T.placeUnit(s, 'U_BOYZ_B', 20, 20, 1.2);
  T.placeUnit(s, BOSS, 40, 40); // the character's own model far away: only the bodyguard's range counts
  T.placeUnit(s, CG, 20, 24, 2.0);
  assert.equal(pen(s), 1, 'the bodyguard (Boyz B) within 6": -1');
  for (const m of T.u(s, BOSS).models) m.alive = false;
  assert.equal(pen(s), 0, 'the attached character destroyed: no aura');
});

test('Ded Glowy Ammo (Aura): the ranged wound roll uses T-1 (auto + interactive)', () => {
  const on = board(true);
  const off = board(false);
  const wid = T.rangedWeapon(on, JET);
  assert.equal(Number(T.profile(on, wid).strength), 6, 'Dakkajet weapon S6');
  for (const [name, fn] of [['auto', T.auto], ['interactive', T.interactive]] as const) {
    let seen = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const a = T.block(fn(cloneValue(on), JET, T.assign(on, JET, wid, CG), seed), 'to_wound');
      const b = T.block(fn(cloneValue(off), JET, T.assign(off, JET, wid, CG), seed), 'to_wound');
      if (Object.keys(a).length === 0) continue;
      seen += 1;
      assert.equal(String(a.threshold), '4+', `${name}: S6 vs T7-1 wounds on a 4+`);
      assert.equal(String(b.threshold), '5+', `${name}: control S6 vs T7 on a 5+`);
    }
    assert.ok(seen > 0, `${name}: a wound roll happened`);
  }
});

test('Ded Glowy Ammo (Aura): the melee wound roll uses T-1', () => {
  const on = board(true);
  const off = board(false);
  for (const s of [on, off]) {
    T.setTurn(s, 2, 1, T.PHASE_FIGHT);
    T.placeUnit(s, BOSS, 20, 22.8);
  }
  const w = T.meleeWeapon(on, BOSS);
  const a = T.block(T.melee(cloneValue(on), BOSS, CG, w, 3), 'wound_roll_melee');
  const b = T.block(T.melee(cloneValue(off), BOSS, CG, w, 3), 'wound_roll_melee');
  assert.equal(Number(a.toughness), 6, `melee: toughness 7 - 1 ${JSON.stringify(a).slice(0, 200)}`);
  assert.equal(Number(b.toughness), 7, 'melee control: toughness 7');
});

test('Ded Glowy Ammo (Aura): the Fire Overwatch wound roll uses T-1', () => {
  const on = board(true);
  const off = board(false);
  const wid = T.rangedWeapon(on, JET);
  const asg = { weapon_id: wid, model_ids: ['m1'], modifiers: {} };
  let seen = 0;
  for (let seed = 1; seed <= 200 && seen < 3; seed++) {
    const a = T.block(resolveOverwatchAssignment(T.aenv(on), asg, JET, CG, cloneValue(on), new GodotRng(BigInt(seed))), 'to_wound');
    const b = T.block(resolveOverwatchAssignment(T.aenv(off), asg, JET, CG, cloneValue(off), new GodotRng(BigInt(seed))), 'to_wound');
    if (Object.keys(a).length === 0) continue;
    seen += 1;
    assert.equal(String(a.threshold), '4+', 'Overwatch: S6 vs T7-1 on a 4+');
    assert.equal(String(b.threshold), '5+', 'Overwatch control: 5+');
  }
  assert.ok(seen > 0, 'an Overwatch hit reached the wound roll');
});
