// GODOT DEFECT D-TGT-1 / D-TGT-2 / D-TGT-3 (RulesEngine targeting), faithful and fixed (meta.rules_profile.fixed).
// Data: ork11e_orks_active (Orks P1 vs Custodes P2), terrain cleared and units placed by hand (TEST SETUP).
//   D-TGT-1: explain_target_ineligibility measures every weapon from every model of the unit (not only its bearers),
//            skips the Hunter filter and the [CLOSE-QUARTERS] relaxation: it can say "" for a target the list refuses.
//            Fixed: the explanation mirrors get_eligible_targets ("" exactly when the target is listed).
//   D-TGT-2: the Pistol / Big Guns Never Tire gates read flags.in_engagement. Fixed (03.04 engaged = within engagement
//            range, docs/rules/40k_11th_edition_core_rules.txt:542-552; 10.06, txt:1522-1524): the live geometry.
//   D-TGT-3: the 10e "non-MONSTER/VEHICLE target engaged with a friendly unit cannot be shot" gate, applied even to
//            the enemy the shooter is itself engaged with. Fixed (10.06 "Models in your unit can target enemy units
//            your unit is engaged with", txt:1530-1531): not for the shooter's own close-quarters target; for an
//            unengaged shooter the gate stays (it is 04.02's "Unengaged", txt:638-642; 17.03 M/V excepted).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScenarioRun } from './support/scenarios/harness.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { explainTargetIneligibility, getEligibleTargets } from '../src/rules/targeting.ts';
import { validateShoot } from '../src/validate/shoot.ts';
import { generateWeaponId } from '../src/data/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Godot-shaped JSON state
type Dict = { [k: string]: any };
const IN = 40;

/** The fixture with no terrain, every unit parked far off in its own corner strip, the game playing `fixed`. */
function setup(fixed: string[] = []): { st: Dict; T: Dict } {
  const r = new ScenarioRun({ id: 'w13-tgt', fixture: 'ork11e_orks_active', rng_seed: 1, steps: [] } as never) as unknown as { ctx: Dict; state: Dict };
  const st = r.state;
  if (st.board) for (const k of Object.keys(st.board)) if (/terrain/i.test(k) && Array.isArray(st.board[k])) st.board[k] = [];
  let n = 0;
  for (const u of Object.values<Dict>(st.units)) {
    const x0 = u.owner === 1 ? 1 * IN : 43 * IN;
    for (const m of u.models ?? []) if (m.position) m.position = { x: x0, y: (2 + (n++ % 50)) * IN + 0.5 * IN };
    if (u.flags) u.flags.in_engagement = false;
  }
  if (fixed.length > 0) st.meta.rules_profile = { fixed };
  return { st, T: shootingFor(r.ctx as never, st as never, null).targeting as Dict };
}
/** Put unit `uid`'s alive models in a row along x at height y (inches), `gap` inches apart, starting at x0. */
function place(st: Dict, uid: string, x0: number, y: number, gap = 1.5): void {
  let i = 0;
  for (const m of st.units[uid].models) if (m.alive !== false && m.position) m.position = { x: (x0 + gap * i++) * IN, y: y * IN };
}
const TARGET = 'U_CUSTODIAN_GUARD_C';
/** The Kustom Shoota's bearer: the Warboss attached to the Boyz ("U_WARBOSS_A:m1" in the unit's weapon map). */
function kustomBearer(st: Dict, T: Dict): Dict {
  const uw = T.getUnitWeapons('U_BOYZ_B', st) as Dict;
  const key = Object.keys(uw).find((k) => uw[k].includes(generateWeaponId('Kustom Shoota', 'Ranged')))!;
  const [uid, mid] = key.includes(':') ? key.split(':') : ['U_BOYZ_B', key];
  return st.units[uid].models.find((m: Dict) => String(m.id) === mid);
}

/** The Boyz engaged with the target (flag and geometry): their Sluggas are [CLOSE-QUARTERS] (24.27: as [PISTOL]). */
function engagedBoyz(fixed: string[]): { st: Dict; T: Dict } {
  const s = setup(fixed);
  place(s.st, TARGET, 18, 20);
  place(s.st, 'U_BOYZ_B', 14, 21.9); // base edges ~0.6" apart: within engagement range
  kustomBearer(s.st, s.T).position = { x: 30 * IN, y: 21.9 * IN };
  s.st.units.U_BOYZ_B.flags.in_engagement = true;
  s.st.units[TARGET].flags.in_engagement = true;
  return s;
}

test('faithful (Godot, D-TGT-1): the list lets the engaged Boyz shoot their [CLOSE-QUARTERS] Sluggas, the explanation says they cannot', () => {
  const { st, T } = engagedBoyz([]);
  assert.equal(TARGET in getEligibleTargets('U_BOYZ_B', st, T as never), true, 'the list: Sluggas at the unit they are engaged with');
  assert.equal(explainTargetIneligibility('U_BOYZ_B', TARGET, st, T as never).code, 'engagement_range', 'the explanation: "only Pistols can shoot"');
});

// fixed: D-TGT-1. The explanation is the list's: "" exactly when the target is listed.
test('fixed: D-TGT-1 (the explanation mirrors the list: "" iff listed, over every pair of a spread-out board)', () => {
  const { st, T } = engagedBoyz(['D-TGT-1']);
  assert.equal(TARGET in getEligibleTargets('U_BOYZ_B', st, T as never), true);
  assert.equal(explainTargetIneligibility('U_BOYZ_B', TARGET, st, T as never).code, '');
  // a spread-out board: some pairs in reach, some not
  const p1 = Object.keys(st.units).filter((id) => st.units[id].owner === 1 && !st.units[id].attached_to && !st.units[id].embarked_in);
  const p2 = Object.keys(st.units).filter((id) => st.units[id].owner === 2 && !st.units[id].attached_to && !st.units[id].embarked_in);
  p1.forEach((id, i) => place(st, id, 2 + (i % 4) * 10, 30 + Math.floor(i / 4) * 4, 0.9));
  p2.forEach((id, i) => place(st, id, 4 + (i % 4) * 10, 12 + Math.floor(i / 4) * 3, 0.9));
  for (const u of Object.values<Dict>(st.units)) if (u.flags) u.flags.in_engagement = false;
  let listed = 0;
  let refused = 0;
  for (const aid of p1) {
    const list = getEligibleTargets(aid, st, T as never);
    for (const tid of Object.keys(st.units)) {
      if (st.units[tid].owner !== 2) continue;
      const code = explainTargetIneligibility(aid, tid, st, T as never).code;
      assert.equal(code === '', tid in list, `${aid} -> ${tid}: explain "${code}" vs listed ${tid in list}`);
      if (tid in list) listed++;
      else refused++;
    }
  }
  assert.ok(listed > 0 && refused > 0, `both kinds of pair occur (${listed} listed, ${refused} refused)`);
});

test('faithful (Godot, D-TGT-2): a stale in_engagement flag on an unengaged unit leaves it only Pistols against engaged targets', () => {
  const { st, T } = setup();
  place(st, TARGET, 18, 20);
  place(st, 'U_BOYZ_B', 14, 28); // 8": in Slugga range, nowhere near engagement range
  st.units.U_BOYZ_B.flags.in_engagement = true;
  assert.equal(TARGET in getEligibleTargets('U_BOYZ_B', st, T as never), false);
});

// fixed: D-TGT-2. 03.04 (txt:542-552): engaged is a matter of engagement range, not of a flag.
test('fixed: D-TGT-2 (the shooter\'s engagement is read from the board: the stale flag does not stop it)', () => {
  const { st, T } = setup(['D-TGT-2']);
  place(st, TARGET, 18, 20);
  place(st, 'U_BOYZ_B', 14, 28);
  st.units.U_BOYZ_B.flags.in_engagement = true;
  assert.equal(TARGET in getEligibleTargets('U_BOYZ_B', st, T as never), true);
  assert.equal(explainTargetIneligibility('U_BOYZ_B', TARGET, st, T as never).code, '');
});

/** The target engaged with another Ork unit (the Tankbustas, base to base), the Boyz 8" off. */
function engagedTarget(fixed: string[]): { st: Dict; T: Dict } {
  const s = setup(fixed);
  place(s.st, TARGET, 18, 20, 2);
  place(s.st, 'U_TANKBUSTAS_A', 18, 21.6);
  place(s.st, 'U_BOYZ_B', 14, 29);
  return s;
}
/** Close quarters: the Boyz base to base with the target too (above it), the Tankbustas below; all three engaged. */
function cqTarget(fixed: string[]): { st: Dict; T: Dict } {
  const s = engagedTarget(fixed);
  place(s.st, 'U_BOYZ_B', 17, 18.4);
  for (const u of ['U_BOYZ_B', 'U_TANKBUSTAS_A', TARGET]) s.st.units[u].flags.in_engagement = true;
  return s;
}
const slugga = generateWeaponId('Slugga', 'Ranged');
const shootSluggas = (st: Dict, T: Dict): string[] => {
  const ids = st.units.U_BOYZ_B.models.filter((m: Dict) => (T.getUnitWeapons('U_BOYZ_B', st)[m.id] ?? []).includes(slugga)).map((m: Dict) => String(m.id));
  return validateShoot({ type: 'SHOOT', actor_unit_id: 'U_BOYZ_B', payload: { assignments: [{ weapon_id: slugga, target_unit_id: TARGET, model_ids: ids }] } }, st, T as never).errors;
};

test("faithful (Godot, D-TGT-3): the Boyz' own close-quarters target, also engaged with the Tankbustas, is refused (list, explanation, validation)", () => {
  const { st, T } = cqTarget([]);
  assert.equal(TARGET in getEligibleTargets('U_BOYZ_B', st, T as never), false);
  assert.equal(explainTargetIneligibility('U_BOYZ_B', TARGET, st, T as never).code, 'friendly_engagement');
  assert.ok(shootSluggas(st, T).some((e) => /engagement range of a friendly unit/.test(e)));
});

// fixed: D-TGT-3. 10.06 (txt:1530-1531): an engaged unit can target the enemy units it is engaged with.
test("fixed: D-TGT-3 (10.06: the Boyz' close-quarters target is listed and the Slugga shot is not refused for the Tankbustas' engagement)", () => {
  const { st, T } = cqTarget(['D-TGT-3']);
  assert.equal(TARGET in getEligibleTargets('U_BOYZ_B', st, T as never), true);
  assert.notEqual(explainTargetIneligibility('U_BOYZ_B', TARGET, st, T as never).code, 'friendly_engagement');
  assert.deepEqual(shootSluggas(st, T).filter((e) => /engagement range of a friendly unit/.test(e)), []);
  // with D-TGT-1 fixed too, the explanation mirrors the list: nothing to explain
  const both = cqTarget(['D-TGT-1', 'D-TGT-3']);
  assert.equal(explainTargetIneligibility('U_BOYZ_B', TARGET, both.st, both.T as never).code, '');
});

// fixed: D-TGT-3 keeps 04.02 (txt:638-642) for an unengaged shooter: a target engaged with a friendly unit is not Unengaged.
test("fixed: D-TGT-3 leaves an unengaged shooter's gate (04.02 Unengaged): the target engaged with the Tankbustas stays refused", () => {
  for (const fixed of [[], ['D-TGT-3']]) {
    const { st, T } = engagedTarget(fixed);
    assert.equal(TARGET in getEligibleTargets('U_BOYZ_B', st, T as never), false, `listed (${fixed.join() || 'faithful'})`);
    assert.equal(explainTargetIneligibility('U_BOYZ_B', TARGET, st, T as never).code, 'friendly_engagement');
    assert.ok(shootSluggas(st, T).some((e) => /engagement range of a friendly unit/.test(e)));
  }
});

// D-TGT-3 with a VEHICLE shooter (the case the game app reaches: an engaged Deff Dread can always shoot, 10.06 / 17.03):
// the Dread base to base with the target, which the Tankbustas also fight.
function dreadTarget(fixed: string[]): { st: Dict; T: Dict } {
  const s = engagedTarget(fixed);
  place(s.st, 'U_DEFF_DREAD_A', 20, 17.9, 0);
  for (const u of ['U_DEFF_DREAD_A', 'U_TANKBUSTAS_A', TARGET]) s.st.units[u].flags.in_engagement = true;
  return s;
}
const shootDread = (st: Dict, T: Dict, weapon: string): string[] => {
  const ids = st.units.U_DEFF_DREAD_A.models.filter((m: Dict) => (T.getUnitWeapons('U_DEFF_DREAD_A', st)[m.id] ?? []).includes(weapon)).map((m: Dict) => String(m.id));
  return validateShoot({ type: 'SHOOT', actor_unit_id: 'U_DEFF_DREAD_A', payload: { assignments: [{ weapon_id: weapon, target_unit_id: TARGET, model_ids: ids }] } }, st, T as never).errors;
};
test('faithful (Godot, D-TGT-3) / fixed: the engaged Deff Dread\'s own target, also fought by the Tankbustas: refused / listed and shootable', () => {
  const bigShoota = generateWeaponId('Big shoota', 'Ranged');
  const f = dreadTarget([]);
  assert.equal(TARGET in getEligibleTargets('U_DEFF_DREAD_A', f.st, f.T as never), false);
  assert.equal(explainTargetIneligibility('U_DEFF_DREAD_A', TARGET, f.st, f.T as never).code, 'friendly_engagement');
  assert.ok(shootDread(f.st, f.T, bigShoota).some((e) => /engagement range of a friendly unit/.test(e)));
  const x = dreadTarget(['D-TGT-1', 'D-TGT-3']);
  assert.equal(TARGET in getEligibleTargets('U_DEFF_DREAD_A', x.st, x.T as never), true);
  assert.equal(explainTargetIneligibility('U_DEFF_DREAD_A', TARGET, x.st, x.T as never).code, '');
  assert.deepEqual(shootDread(x.st, x.T, bigShoota), []);
});
