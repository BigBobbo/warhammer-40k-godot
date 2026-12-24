// Wargear options are swaps (session AI2): "replace X with Y" lets X go only when Y comes in.
// The loadout stepper could step a default weapon down to its minimum with no replacement taken,
// and the builder exported weaponless Custodian Wardens / Knight-Centura / a Shield-Captain with
// only the Praesidium Shield, without any violation. store.unreplacedRemovals now reports such a
// loadout ('removed-without-replacement', in loadoutViolations and legality). It is deliberately
// narrow: a loadout that took any replacement passes, so the builder's own swap balancing is never
// refused (swept below over every Orks / Custodes datasheet).
//
// Run: node --test web/apps/builder/tests/loadout-swap-rule.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const S = await import('@w40k/builder-core/store');

const CODE = 'removed-without-replacement';
const raw = (fid, name) => S.dc.RAW_DATA.units.find((u) => u.faction_id === fid && u.name === name && !u.superseded_by_codex);
function unit(fid, name, n = null) {
  S.resetRoster();
  S.setFaction(fid);
  S.addUnit(raw(fid, name).id);
  if (n !== null) S.setModelCount(0, n);
  return 0;
}
const swapViolations = () => S.loadoutViolations(S.state.roster.units[0]).filter((v) => v.code === CODE);
const legalitySwap = () => (S.legality().units.find((u) => u.unitIndex === 0)?.violations ?? []).filter((v) => v.code === CODE);
const row = (id) => S.loadoutRows(S.state.roster.units[0]).find((r) => r.id === id);

test('Custodian Wardens: Guardian Spears stepped to 0 with no Castellan Axe is a violation; the swap is not', () => {
  unit('adeptus-custodes', 'Custodian Wardens', 3);
  assert.deepEqual(swapViolations(), [], 'default loadout');
  S.setWeaponCount(0, 'guardian-spear', 0);
  assert.deepEqual(S.state.roster.units[0].wargear, [], 'the stepper leaves the squad weaponless');
  const v = swapViolations();
  assert.equal(v.length, 1);
  assert.equal(v[0].id, 'guardian-spear');
  assert.match(v[0].message, /Guardian Spear: 3 removed without a replacement/);
  assert.deepEqual(legalitySwap(), v, 'the validation panel / export dialog see it too');
  unit('adeptus-custodes', 'Custodian Wardens', 3);
  S.setWeaponCount(0, 'castellan-axe', 3);
  assert.equal(row('guardian-spear').count, 0, 'the swap hands the spears back');
  assert.deepEqual(swapViolations(), []);
  assert.deepEqual(legalitySwap(), []);
});

test('Knight-Centura: the Executioner Greatblade goes only with a boltgun / flamer + gun stock', () => {
  unit('adeptus-custodes', 'Knight-Centura');
  S.setWeaponCount(0, 'executioner-greatblade-knight-centura', 0);
  assert.equal(swapViolations().length, 1);
  unit('adeptus-custodes', 'Knight-Centura');
  S.setWeaponCount(0, 'master-crafted-boltgun', 1);
  assert.equal(row('executioner-greatblade-knight-centura').count, 0);
  assert.deepEqual(swapViolations(), []);
});

test('Shield-Captain: no Pyrithite Spear without its replacement; spear + shield for a Castellan Axe is fine', () => {
  unit('adeptus-custodes', 'Shield-Captain');
  S.setWeaponCount(0, 'pyrithite-spear-shield-captain', 0);
  assert.deepEqual(S.state.roster.units[0].wargear.map((w) => w.ref.id), ['praesidium-shield'], 'only the shield left');
  assert.equal(swapViolations().length, 1);
  unit('adeptus-custodes', 'Shield-Captain');
  S.setWeaponCount(0, 'castellan-axe-shield-captain', 1);
  assert.deepEqual(swapViolations(), []);
});

test('never refuses a default or builder-balanced loadout (every Orks / Custodes datasheet, smallest and largest size)', () => {
  const bad = [];
  for (const fid of ['orks', 'adeptus-custodes']) {
    for (const r of S.dc.RAW_DATA.units.filter((u) => u.faction_id === fid && !u.superseded_by_codex)) {
      const sizes = S.sizeChoices(r);
      for (const n of new Set([sizes[0], sizes[sizes.length - 1]])) {
        unit(fid, r.name, n);
        if (swapViolations().length) bad.push(`${r.name}@${n} default`);
        for (const rw of S.loadoutRows(S.state.roster.units[0])) {
          if (rw.max <= rw.count) continue;
          unit(fid, r.name, n);
          S.setWeaponCount(0, rw.id, rw.max);
          if (swapViolations().length) bad.push(`${r.name}@${n} ${rw.id}->${rw.max}`);
        }
      }
    }
  }
  assert.deepEqual(bad, []);
});
