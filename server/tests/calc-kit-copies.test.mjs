// Custodes kits that print a weapon more than once (data-patches.mjs KIT_COPY_PATCHES): the codex overlay listed one
// copy, so a GW-app Telemon ("1x Dual Caestus Fists, 2x Twin Neutronium Cascade Projectors") was imported as the
// first wargear option (Adrathic Desolator, Caestus Fist, one projector). The lists import as written now.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const A = await import(new URL('../public/calc/adapter.mjs', import.meta.url).href);
const { DEFAULT_ATTACKER_LIST } = await import(new URL('../public/calc/default-list.mjs', import.meta.url).href);
const HEAD = 'T (1,000 Points)\n\nAdeptus Custodes\nStrike Force (2,000 Points)\nSolar Watch\n\nOTHER DATASHEETS\n\n';
const kit = (unit, lines) => {
  const a = A.importArmy(`${HEAD}${unit}\n${lines.map(l => `• ${l}`).join('\n')}\n`);
  return Object.fromEntries(a.units[0].members[0].ru.wargear.map(w => [w.ref.raw_name, w.count]));
};

test('list "A": both Telemons have Dual Caestus Fists (A7, twin-linked) and 2 Twin Neutronium Cascade Projectors', () => {
  const a = A.importArmy(DEFAULT_ATTACKER_LIST);
  for (const n of ['Telemon Heavy Dreadnought (1)', 'Telemon Heavy Dreadnought (2)']) {
    const cu = a.units.find(u => u.name === n);
    const w = Object.fromEntries(A.unitIntel(cu, a).weapons.map(x => [x.label, [x.count, x.stats]]));
    assert.deepEqual(w, {
      'Spiculus Bolt Launcher': [1, 'A6 BS2+ S5 AP-1 D1'],
      'Twin Neutronium Cascade Projectors': [2, 'A3 S7 AP-2 D1'],
      'Dual Caestus Fists': [1, 'A7 WS2+ S14 AP-3 D4'],
    }, n);
  }
  assert.equal(A.listPointsNow(a).now, 2000);
});

test('the wargear options still import as listed (one projector with a Desolator; 2 for 2 on the Achillus)', () => {
  assert.deepEqual(kit('Telemon Heavy Dreadnought (280 Points)', ['1x Adrathic Desolator', '1x Caestus Fist', '1x Spiculus Bolt Launcher', '1x Twin Neutronium Cascade Projectors']),
    { 'Spiculus Bolt Launcher': 1, 'Twin Neutronium Cascade Projectors': 1, 'Adrathic Desolator': 1, 'Caestus Fist': 1 });
  assert.deepEqual(kit('Contemptor-Achillus Dreadnought (155 Points)', ['1x Dreadspear', '2x Lastrum Storm Bolter']), { Dreadspear: 1, 'Lastrum Storm Bolter': 2 });
  assert.deepEqual(kit('Contemptor-Achillus Dreadnought (155 Points)', ['1x Dreadspear', '2x Twin Infernus Incinerator']), { Dreadspear: 1, 'Twin Infernus Incinerator': 2 });
  assert.deepEqual(kit('Contemptor-Achillus Dreadnought (155 Points)', ['1x Dreadspear', '2x Adrathic Combi-destructor']), { Dreadspear: 1, 'Adrathic Combi-destructor': 2 });
});

test('Orion and Ares carry their printed pairs', () => {
  assert.deepEqual(kit('Orion Assault Dropship (500 Points)', ['2x Arachnus Heavy Blaze Cannon', '1x Armoured Hull', '2x Spiculus Heavy Bolt Launcher', '2x Twin Lastrum Bolt Cannon']),
    { 'Arachnus Heavy Blaze Cannon': 2, 'Armoured Hull': 1, 'Spiculus Heavy Bolt Launcher': 2, 'Twin Lastrum Bolt Cannon': 2 });
  assert.deepEqual(kit('Ares Gunship (500 Points)', ['2x Arachnus Heavy Blaze Cannon', '1x Arachnus Magna-blaze Cannon', '1x Armoured Hull']),
    { 'Arachnus Heavy Blaze Cannon': 2, 'Arachnus Magna-blaze Cannon': 1, 'Armoured Hull': 1 });
});
