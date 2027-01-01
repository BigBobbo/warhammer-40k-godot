// Wargear options that exclude each other. The dataset checks a single-model unit weapon by weapon, so a Telemon could
// carry a desolator AND a storm cannon, both alternatives of one swap, and every extra weapon fired in the game.
//
// Run: node --test web/apps/builder/tests/loadout-options.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const S = await import('@w40k/builder-core/store');

const raw = (fid, name) => S.dc.RAW_DATA.units.find((u) => u.faction_id === fid && u.name === name && !u.superseded_by_codex);
function unit(fid, name, n = null) {
  S.resetRoster();
  S.setFaction(fid);
  S.addUnit(raw(fid, name).id);
  if (n !== null) S.setModelCount(0, n);
  return S.state.roster.units[0];
}
const ru = () => S.state.roster.units[0];
const carried = () => Object.fromEntries([...S.countsOf(ru())].sort());
const over = () => S.loadoutViolations(ru()).filter((v) => v.code === 'exceeds-options');
const legalityOver = () => (S.legality().units.find((u) => u.unitIndex === 0)?.violations ?? []).filter((v) => v.code === 'exceeds-options');

const TELEMON = ['adeptus-custodes', 'Telemon Heavy Dreadnought'];

test('Telemon: taking another alternative of the same swap hands the first one back', () => {
  unit(...TELEMON);
  S.setWeaponCount(0, 'adrathic-desolator', 1);
  assert.deepEqual(carried(), { 'adrathic-desolator': 1, 'caestus-fist': 1, 'spiculus-bolt-launcher': 1, 'twin-neutronium-cascade-projectors': 1 });
  S.setWeaponCount(0, 'arachnus-storm-cannon', 1);
  assert.deepEqual(carried(), { 'arachnus-storm-cannon': 1, 'caestus-fist': 1, 'spiculus-bolt-launcher': 1, 'twin-neutronium-cascade-projectors': 1 });
  S.setWeaponCount(0, 'twin-neutronium-cascade-projectors', 3);
  assert.ok(carried()['twin-neutronium-cascade-projectors'] <= 2, JSON.stringify(carried()));
  assert.deepEqual(over(), []);
});

test('Telemon: a loadout with two alternatives at once is reported, in the editor and in legality', () => {
  const u = unit(...TELEMON);
  S.writeCounts(u, new Map([['spiculus-bolt-launcher', 1], ['adrathic-desolator', 1], ['arachnus-storm-cannon', 1], ['caestus-fist', 1], ['twin-neutronium-cascade-projectors', 1]]), 'adeptus-custodes');
  assert.equal(over().length, 1);
  assert.match(over()[0].message, /Adrathic Desolator/);
  assert.deepEqual(legalityOver(), over());
});

test('a default weapon taken back hands its replacement back', () => {
  unit('adeptus-astartes', 'Captain with Jump Pack');
  const base = carried();
  const pistol = Object.keys(base).find((id) => id.startsWith('heavy-bolt-pistol'));
  const plasma = S.loadoutRows(ru()).find((r) => r.id.startsWith('plasma-pistol')).id;
  S.setWeaponCount(0, plasma, 1);
  assert.ok(!carried()[pistol]);
  S.setWeaponCount(0, pistol, 1);
  assert.equal(carried()[pistol], 1);
  assert.ok(!carried()[plasma], JSON.stringify(carried()));
});

test('no default loadout is over what its options allow, at any size', () => {
  for (const faction of ['adeptus-custodes', 'orks', 'ultramarines', 'space-wolves']) {
    S.resetRoster();
    S.setFaction(faction);
    for (const g of S.unitBrowserGroups()) for (const u of g.units) {
      for (const n of S.sizeChoices(u)) {
        const data = S.unitData(u.id, u.faction_id);
        const base = S.dc.baseLoadout(data.raw, n, data.options, data.comp?.models).counts;
        assert.deepEqual(S.overOptions(data, n, base), [], `${u.name} x${n}`);
      }
    }
  }
});

test('whatever is stepped, no loadout ends up over what the options allow', () => {
  let s = 7;
  const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  for (const [faction, name, n] of [[...TELEMON], ['orks', 'Deff Dread'], ['orks', 'Nobz', 5], ['orks', 'Boyz', 10], ['adeptus-astartes', 'Intercessor Squad', 5], ['adeptus-astartes', 'Terminator Assault Squad', 5], ['adeptus-custodes', 'Shield-Captain']]) {
    unit(faction, name, n ?? null);
    for (let k = 0; k < 40; k++) {
      const rows = S.loadoutRows(ru());
      const r = rows[Math.floor(random() * rows.length)];
      S.setWeaponCount(0, r.id, r.min + Math.floor(random() * (r.max - r.min + 1)));
      assert.deepEqual(over(), [], `${name}: step ${k}, ${r.id}`);
    }
  }
});
