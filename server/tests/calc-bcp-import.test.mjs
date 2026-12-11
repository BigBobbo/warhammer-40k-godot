// Best Coast Pairings list exports (public/js/builder/importers.js bcpHeader / nicknamedUnits).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';

const A = await import(new URL('../public/calc/adapter.mjs', import.meta.url).href);
const I = await import(new URL('../public/js/builder/importers.js', import.meta.url).href);
const list = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

test('a BCP one-line header gives the faction, Force Disposition and every detachment', () => {
  const army = A.importArmy(list('bcp-iron-hands-2000.txt'));
  assert.equal(army.faction, 'Iron Hands');
  assert.equal(army.roster.force_disposition, 'purge-the-foe');
  assert.deepEqual(army.roster.detachments.map(d => d.ref.id), ['medusas-wrath', 'phobos-shadow-force']);
  assert.equal(army.name, 'This is clearly an acceptable balance point for marines, im glad we all play marines for 3 more months');
  const intel = A.armyIntel(army);
  assert.deepEqual(intel.detachments, ["Medusa's Wrath", 'Phobos Shadow Force']);
  assert.ok(intel.stratagems.some(s => s.detachment === "Medusa's Wrath"), 'Medusa\'s Wrath stratagems');
  assert.ok(intel.stratagems.some(s => s.detachment === 'Phobos Shadow Force'), 'Phobos Shadow Force stratagems');
});

test('a nicknamed character is read as the datasheet in brackets', () => {
  const army = A.importArmy(list('bcp-iron-hands-2000.txt'));
  const names = army.roster.units.map(u => u.ref?.id);
  assert.ok(names.includes('caanok-var') && names.includes('iron-father-feirros'), names.join(','));
  assert.equal(army.warnings.filter(w => /not recognised/.test(w)).length, 0, army.warnings.join('\n'));
  assert.equal(army.roster.units.length, 18);
});

test('the header rewrite only fires on known factions and detachments', () => {
  const plain = 'My list - with a dash (2000 Points)\n\nSpace Marines\nGladius Task Force\n';
  assert.equal(I.bcpHeader(plain), plain);
  const unknown = 'Name - Iron Hands - Purge the Foe - Not A Detachment (2000 Points)\n';
  assert.equal(I.bcpHeader(unknown), unknown);
  const out = I.bcpHeader('Ny - list - Orks - Take and Hold - War Horde (1000 Points)\n');
  assert.match(out, /^Ny - list \(1000 points\)\n\nOrks\nWar Horde\nTake and Hold\nIncursion \(1000 points\)/);
  // a unit whose bracketed name is part of its datasheet name is left alone; one with no datasheet inside is too
  assert.equal(I.nicknamedUnits('Boyz (Shooty) (85 pts)'), 'Boyz (Shooty) (85 pts)');
});

test('lists from the GW app and New Recruit import exactly as before', () => {
  for (const [f, fac, dets] of [
    ['gw-space-wolves-2000-v17.txt', 'Space Wolves', ['assault-brethren', 'saga-of-the-beastslayer', 'stormlance-task-force']],
    ['nr-custodes-1995.txt', 'Adeptus Custodes', null],
  ]) {
    const a = A.importArmy(list(f));
    assert.equal(a.faction, fac, f);
    if (dets) assert.deepEqual(a.roster.detachments.map(d => d.ref.id), dets, f);
  }
});
