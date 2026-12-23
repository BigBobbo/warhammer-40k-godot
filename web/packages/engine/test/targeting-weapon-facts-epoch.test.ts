// getEligibleTargets shares its weapon facts (Hunter keywords, PISTOL) between calls on a TRACKED
// board within one epoch (rules/targeting.ts weaponFactsFor). Checks: (1) two shooters with the
// same weapons on a tracked board get exactly the answers of an untracked deep copy (the reference
// path, a fresh map per call); (2) the facts are really shared within the epoch (an in-place
// weapon edit without an epoch bump is not seen: the contract every epoch cache relies on);
// (3) after the bump the edit is seen and the answers match the reference again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { targetingDeps } from './support/targeting-deps.ts';
import * as T from '../src/rules/targeting.ts';
import { bumpStateEpoch, trackState } from '../src/core/index.ts';

type Obj = { [k: string]: any };

const lm = (id: string, x: number, y: number): Obj => ({ id, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } });
const gun = (name: string, extra: Obj = {}): Obj => ({ name, type: 'Ranged', range: '36', attacks: '2', ballistic_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: '', ...extra });

function board(): Obj {
  const weapons = (): Obj[] => [gun('Plain Gun'), gun('Hunter Rule Gun', { special_rules: 'hunter' }), gun('Side Pistol', { keywords: ['PISTOL'] })];
  const target = (owner: number, x: number, keywords: string[]): Obj => ({ owner, flags: {}, models: [lm(`m_${x}`, x, 1400)], meta: { name: `T${x}`, keywords, stats: { toughness: 4, save: 4 }, weapons: [], abilities: [] }, attachment_data: { attached_characters: [] } });
  const shooter = (x: number): Obj => ({ owner: 1, flags: {}, models: [lm(`s_${x}`, x, 2000)], meta: { name: `S${x}`, keywords: ['INFANTRY'], stats: {}, weapons: weapons(), abilities: [] } });
  return {
    units: {
      U_SHOOT_A: shooter(800),
      U_SHOOT_B: shooter(900),
      U_TANK: target(2, 600, ['VEHICLE']),
      U_PLAIN: target(2, 1000, ['INFANTRY']),
    },
    terrain_features: [],
    meta: {},
  };
}

const sorted = (r: Obj): Obj => Object.fromEntries(Object.keys(r).sort().map((k) => [k, [...r[k].weapons_in_range].sort()]));

test('getEligibleTargets weapon facts: shared across shooters within an epoch, re-read after a bump', () => {
  const d = targetingDeps();
  const b = board();
  trackState(b);
  for (const sid of ['U_SHOOT_A', 'U_SHOOT_B']) {
    assert.deepEqual(sorted(T.getEligibleTargets(sid, b, d)), sorted(T.getEligibleTargets(sid, structuredClone(b), d)), `${sid}: tracked = untracked reference`);
  }
  const plainHunter = (r: Obj): boolean => (r.U_PLAIN?.weapons_in_range ?? []).some((w: string) => /hunter_rule/i.test(w));
  assert.equal(plainHunter(T.getEligibleTargets('U_SHOOT_B', b, d)), false, 'the Hunter gun cannot target INFANTRY');

  // An in-place edit (Hunter dropped from both shooters' gun) with no epoch bump: the shared facts
  // from the calls above still answer (they ARE shared: shooter B's call reads A's entry too).
  for (const sid of ['U_SHOOT_A', 'U_SHOOT_B']) b.units[sid].meta.weapons[1].special_rules = '';
  assert.equal(plainHunter(T.getEligibleTargets('U_SHOOT_B', b, d)), false, 'same epoch: the cached facts answer');
  assert.equal(plainHunter(T.getEligibleTargets('U_SHOOT_B', structuredClone(b), d)), true, 'reference (untracked copy) sees the edit');

  bumpStateEpoch(b);
  assert.equal(plainHunter(T.getEligibleTargets('U_SHOOT_B', b, d)), true, 'after the bump: the edit is seen');
  for (const sid of ['U_SHOOT_A', 'U_SHOOT_B']) {
    assert.deepEqual(sorted(T.getEligibleTargets(sid, b, d)), sorted(T.getEligibleTargets(sid, structuredClone(b), d)), `${sid}: tracked = reference after the bump`);
  }
});
