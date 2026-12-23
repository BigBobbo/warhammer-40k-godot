// getEligibleTargets keeps each weapon's Hunter keywords and PISTOL test once per call
// (rules/targeting.ts weaponFacts) and checks a target with weapons/keywords.ts weaponCanTargetGiven
// (AI2 ed581f87e). This checks the fast path against the reference weaponProfileCanTarget on every
// (weapon, target) pair of boards built to hit each branch: required_keywords_any, a Hunter
// ability with keywords, a "hunter" special rule, keywords only on an attached character,
// lower-case keywords, and a plain weapon.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { targetingDeps } from './support/targeting-deps.ts';
import * as T from '../src/rules/targeting.ts';
import { weaponProfileCanTarget } from '../src/weapons/keywords.ts';

type Obj = { [k: string]: any };

const lm = (id: string, x: number, y: number): Obj => ({ id, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } });
const gun = (name: string, extra: Obj = {}): Obj => ({ name, type: 'Ranged', range: '36', attacks: '2', ballistic_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: '', ...extra });

const WEAPONS: Obj[] = [
  gun('Plain Gun'),
  gun('Restricted Gun', { target_restrictions: { required_keywords_any: ['VEHICLE'] } }),
  gun('Hunter Ability Gun', { abilities: [{ id: 'hunter', keywords: ['MONSTER', 'CHARACTER'] }] }),
  gun('Hunter Single Gun', { abilities: [{ id: 'hunter', keyword: 'fly' }] }),
  gun('Hunter Rule Gun', { special_rules: 'hunter, anti-vehicle 4+' }),
];

function board(): Obj {
  const target = (owner: number, x: number, keywords: string[], extra: Obj = {}): Obj => ({ owner, flags: {}, models: [lm(`m_${x}`, x, 1400)], meta: { name: `T${x}`, keywords, stats: { toughness: 4, save: 4 }, weapons: [], abilities: [] }, attachment_data: { attached_characters: [] }, ...extra });
  return {
    units: {
      U_SHOOT: { owner: 1, flags: {}, models: [lm('s1', 800, 2000), lm('s2', 840, 2000)], meta: { name: 'Shooters', keywords: ['INFANTRY'], stats: {}, weapons: WEAPONS, abilities: [] } },
      U_TANK: target(2, 400, ['VEHICLE']),
      U_BEAST: target(2, 600, ['monster']),
      U_FLYER: target(2, 800, ['FLY', 'INFANTRY']),
      U_PLAIN: target(2, 1000, ['INFANTRY']),
      U_BODY: target(2, 1200, ['INFANTRY'], { attachment_data: { attached_characters: ['U_CHAR'] } }),
      U_CHAR: target(2, 1240, ['CHARACTER', 'INFANTRY'], { attached_to: 'U_BODY' }),
    },
    terrain_features: [],
    meta: {},
  };
}

test('getEligibleTargets weapon facts agree with weaponProfileCanTarget on every (weapon, target) pair', () => {
  const d = targetingDeps();
  const b = board();
  const elig = T.getEligibleTargets('U_SHOOT', b, d);
  const weaponIds = [...new Set(Object.values(d.getUnitWeapons('U_SHOOT', b)).flat())];
  assert.equal(weaponIds.length, WEAPONS.length, 'every weapon is on the unit');
  let restricted = 0;
  for (const tid of ['U_TANK', 'U_BEAST', 'U_FLYER', 'U_PLAIN', 'U_BODY']) {
    const expected = weaponIds.filter((wid) => weaponProfileCanTarget(wid, b.units[tid], b, d.tables));
    restricted += weaponIds.length - expected.length;
    const got = elig[tid]?.weapons_in_range ?? [];
    assert.deepEqual([...got].sort(), [...expected].sort(), `${tid}: weapons_in_range`);
  }
  assert.ok(restricted > 0, 'some pairs are restricted (the check is not vacuous)');
  // The attached character's CHARACTER keyword lets the Hunter Ability Gun target its bodyguard.
  assert.ok(elig.U_BODY.weapons_in_range.some((w: string) => /hunter_ability/i.test(w)), JSON.stringify(elig.U_BODY));
  assert.ok(!(elig.U_PLAIN?.weapons_in_range ?? []).some((w: string) => /hunter_ability/i.test(w)));
});
