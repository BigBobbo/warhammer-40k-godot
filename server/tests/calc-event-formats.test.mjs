// Opponent lists as players post them to an event (1.222.0). Checked against all 127 lists of a Best Coast Pairings
// event: these are the layouts the importer misread before. The lists here are written for the test (same layouts,
// not any player's list).
//
// Run: node --test server/tests/calc-event-formats.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const log = console.log; console.log = () => {};
const A = await import(new URL('../public/calc/adapter.mjs', import.meta.url).href);
const I = await import(new URL('../public/js/builder/importers.js', import.meta.url).href);
console.log = log;
const read = (text) => { console.log = () => {}; try { return A.importArmy(text); } finally { console.log = log; } };
const ids = (a) => a.roster.units.map(u => u.ref?.id);
const listed = (a) => A.listPointsNow(a).listed;
const dets = (a) => a.roster.detachments.map(d => d.ref?.id);

test('New Recruit compact units under a GW app header: read in full (was "could not parse")', () => {
  const a = read(`My Custodes (1,000 Points)

Adeptus Custodes
Emperor's Chosen, Lions of the Emperor, and Might of the Moritoi (3 Detachment Points)
Take and Hold
Strike Force (2,000 Points)

Char1: 1x Trajann Valoris (280 pts): Warlord, Eagle's Scream, Watcher's Axe

2x Allarus Custodians (180 pts)
  1 with Balistus grenade launcher, Castellan Axe
  1 with Vexilla, Balistus grenade launcher, Castellan Axe
1x Contemptor-Galatus Dreadnought (260 pts): Warblade
Enhancement: Memento Moritoi (+30 pts)
4x Prosecutor Squad (45 pts): 4 with Boltgun, Gun Stock
1x Telemon Heavy Dreadnought (330 pts): Spiculus bolt launcher, Dual Caestus Fists, 2x Twin Neutronium Cascade Projectors
Enhancement: Augury Uplink (+40 pts)

Created with newrecruit.eu v39.15
`);
  assert.equal(a.faction, 'Adeptus Custodes');
  assert.equal(a.roster.force_disposition, 'take-and-hold');
  assert.deepEqual(dets(a), ['emperors-chosen', 'lions-of-the-emperor', 'might-of-the-moritoi']);
  assert.deepEqual(ids(a), ['trajann-valoris', 'allarus-custodians', 'contemptor-galatus-dreadnought', 'prosecutor-squad', 'telemon-heavy-dreadnought']);
  assert.equal(listed(a), 1095);
  assert.ok(a.roster.units.every(u => !u.enhancement || u.enhancement.id), 'both enhancements resolved');
});

test('the same header over hand-edited lines with no "1x" (characters): every unit read', () => {
  const a = read(`Plague list (1,000 Points)

Death Guard
Paragons of Putrescence and Shamblerot Vectorium (3 Detachment Points)
Priority Assets
Strike Force (2,000 Points)

CHARACTERS

Mortarion (390 pts): Warlord, Lantern, Rotwind, Silence

Malignant Plaguecaster (85 pts): Bolt pistol, Corrupted staff, Plague Wind
  Enhancement: Sorrowsyphon (+10 pts)

OTHER UNITS

20x Poxwalkers (140 pts): 20 with Improvised weapons
1x Defiler (330 pts): Hades battle cannon, 2x Excruciator cannon, 2x Heavy reaper autocannon, Shearing claws
`);
  assert.equal(a.faction, 'Death Guard');
  assert.equal(a.roster.force_disposition, 'priority-assets');
  assert.deepEqual(ids(a), ['mortarion', 'malignant-plaguecaster', 'poxwalkers', 'defiler']);
  assert.equal(listed(a), 945);
});

test('ListForge: "A + B (N pts)" group lines are not units, "Disposition:" and both "Detachment(s):" are read', () => {
  const a = read(`+++++++++++++++++++++++++++++++++++++++++++++++
List Name: Test
Factions Used: Heretic Astartes
Army Points: 950
Disposition: Reconnaissance
Detachment(s): Cabal of Chaos, Fellhammer Siege-host
+++++++++++++++++++++++++++++++++++++++++++++++

ATTACHED UNITS:
Sorcerer in Terminator Armour + Chaos Terminator Squad (485 pts)
  Sorcerer in Terminator Armour (95 pts)
    • Force weapon
  Chaos Terminator Squad (390 pts)
    • 10x Chaos Terminator

CHARACTERS:
Heretic Astartes Daemon Prince (170 pts)
  • Hellforged weapons

BATTLELINE:
Cultist Mob (50 pts)
  • 10x Cultist

OTHER DATASHEETS:
Chaos Bikers (75 pts)
  • 3x Chaos Biker
Chaos Bikers (75 pts)
  • 3x Chaos Biker
Chaos Rhino (75 pts)
  • Combi-bolter
`);
  assert.equal(a.faction, 'Chaos Space Marines');
  assert.equal(a.roster.force_disposition, 'reconnaissance', 'was read as Disruption');
  assert.deepEqual(dets(a), ['cabal-of-chaos', 'fellhammer-siege-host']);
  assert.ok(!ids(a).includes(null) && !ids(a).includes(undefined), 'no unknown "A + B" unit');
  assert.equal(listed(a), 930, 'the group line was counted twice (1415)');
});

test('"Adeptus Astartes (Blood Angels)" is a Blood Angels list', () => {
  const a = read(`Red list (500 points)

Adeptus Astartes (Blood Angels)
Encarmine Speartip and Assault Brethren and Tacticus Attack Force (3 Detachment Points)
Take and Hold
Strike Force (2000 points)

CHARACTERS

Commander Dante (130 points)
  • Warlord
  • 1x Perdition Pistol
    1x The Axe Mortalis

BATTLELINE

Assault Intercessor Squad (75 points)
  • 1x Assault Intercessor Sergeant
  • 4x Assault Intercessors
`);
  assert.equal(a.roster.faction_id, 'blood-angels');
  assert.deepEqual(dets(a), ['encarmine-speartip', 'assault-brethren', 'tacticus-attack-force']);
  assert.ok(ids(a).every(Boolean));
});

test('New Recruit renamed units ("Shugoki (Caanok Var)") resolve to the datasheet in brackets', () => {
  const a = read(`Test - Iron Hands - Purge the Foe - Medusa's Wrath, Phobos Shadow Force (2000 Points)


Epic Hero:
Shugoki (Caanok Var) (110 pts)
  • Axiom
  • Storm bolter

Iron Father Iron (Iron Father Feirros)(105 pts)
  • Bolt pistol
  • Warlord


Character:
Librarian in Phobos Armour (85 pts)
  • Bolt pistol
  • Force weapon
`);
  assert.equal(a.roster.force_disposition, 'purge-the-foe');
  assert.deepEqual(ids(a), ['caanok-var', 'iron-father-feirros', 'librarian-in-phobos-armour']);
  assert.deepEqual(a.warnings.filter(w => /not recognised/.test(w)), []);
});

test('a BCP one-line header as the list\'s FIRST line (as BCP\'s API gives it): the chapter, not "Space Marines" + an "Iron Hands" detachment', () => {
  const a = read(`My list - Iron Hands - Purge the Foe - Medusa's Wrath, Phobos Shadow Force (2000 Points)


Epic Hero:
Shugoki (Caanok Var) (110 pts)
  • Axiom

Character:
Librarian in Phobos Armour (85 pts)
  • Force weapon
`);
  assert.equal(a.roster.faction_id, 'iron-hands');
  assert.deepEqual(dets(a), ['medusas-wrath', 'phobos-shadow-force']);
  assert.equal(a.roster.force_disposition, 'purge-the-foe');
  assert.deepEqual(ids(a), ['caanok-var', 'librarian-in-phobos-armour']);
});

test('hand-written "[N pts]" layout: units, "(10 models)", enhancements, "Helbrute A/B", "World Eaters · A · B"', () => {
  const a = read(`Officer its stock
World Eaters · Berzerker Warband · Vessels of Wrath
Mission: Purge the Foe
1000/2000 pts

ATTACHED UNIT A [295 pts]
  Khârn the Betrayer [115 pts]
    Plasma pistol + Gorechild
  Khorne Berzerkers [180 pts] (10 models)
    8× Chainblade / 3× Plasma pistol

EPIC HEROES [350 pts]
  Angron [350 pts] - Warlord
    Samni’arius and Spinegrinder

LEADERS & CHARACTERS [140 pts]
  Lord on Juggernaut [140 pts]
    Enhancement: Berzerker Glaive (+35 pts)
    Bladed horn + Plasma pistol + Exalted chainblade

VEHICLES, MONSTERS [240 pts]
  Helbrute A [120 pts]
  Helbrute B [120 pts]
`);
  assert.equal(a.faction, 'World Eaters');
  assert.equal(a.roster.force_disposition, 'purge-the-foe');
  assert.deepEqual(dets(a), ['berzerker-warband', 'vessels-of-wrath']);
  assert.deepEqual(ids(a), ['kharn-the-betrayer', 'khorne-berzerkers', 'angron', 'lord-on-juggernaut', 'helbrute', 'helbrute']);
  assert.equal(a.roster.units[1].model_count, 10);
  assert.ok(a.roster.units[2].is_warlord);
  assert.ok(a.roster.units[3].enhancement?.id, 'Berzerker Glaive resolved in Berzerker Warband');
  assert.equal(listed(a), 1025);
});

test('"[WARLORD] [N pts]" and "2x Model" lines under a unit (T\'au layout)', () => {
  const a = read(`+==========================================
Test — T'au Empire
Kauyon (2DP) + Experimental Prototype Cadre (1DP)
Force Disposition: Priority Assets
500 / 2000 pts
+==========================================

Commander Shadowsun [WARLORD] [100 pts]
Weapons: Flechette launcher

Broadside Battlesuits [150 pts]
1x Broadside Shas’ui
1x Broadside Shas’vre
Weapons: Heavy rail rifle x2

Crisis Sunforge Battlesuits [125 pts]
2x Crisis Sunforge Shas’ui
1x Crisis Sunforge Shas’vre
Weapons: Fusion blaster x6

Total: 375 pts
`);
  assert.equal(a.roster.force_disposition, 'priority-assets');
  assert.deepEqual(dets(a), ['kauyon', 'experimental-prototype-cadre']);
  assert.deepEqual(ids(a), ['commander-shadowsun', 'broadside-battlesuits', 'crisis-sunforge-battlesuits']);
  assert.ok(a.roster.units[0].is_warlord);
  assert.deepEqual(a.roster.units.map(u => u.model_count), [1, 2, 3]);
  assert.equal(listed(a), 375);
});

test('World Eaters 10-model Chaos Terminators stay 10 (the Emperor\'s Children record allows 5 only)', () => {
  const a = read(`Khorne (1000 points)

World Eaters
Berzerker Warband and Butchers of Khorne (3 Detachment Points)
Purge the Foe
Strike Force (2000 points)

OTHER DATASHEETS

Chaos Terminators (370 points)
  • Enhancement: Gore-stained Veterans (Upgrade)
  • 1x World Eaters Terminator Champion
    • 1x Chainfist
      1x Combi-bolter
  • 9x World Eaters Terminator
    • 2x Accursed weapon
      1x Chainfist
      7x Combi-bolter
      6x Power fist
      2x Reaper autocannon
`);
  assert.equal(a.roster.units[0].model_count, 10);
  const now = A.listPointsNow(a);
  assert.deepEqual([now.listed, now.now], [370, 370], 'priced as 10 models (350) + Gore-stained Veterans (20)');
});

test('header readers', () => {
  assert.equal(I.headerDisposition('Name (2000 points)\n\nOrks\nWar Horde (1 Detachment Point)\nDisruption\nStrike Force'), 'disruption');
  assert.equal(I.headerDisposition('+ FORCE DISPOSITION: Purge the Foe'), 'purge-the-foe');
  assert.equal(I.headerDisposition('X - Iron Hands - Take and Hold - Medusa\'s Wrath (2000 Points)'), 'take-and-hold');
  assert.equal(I.headerDisposition('No disposition here\nSome Unit (100 pts)'), null);
  assert.deepEqual(I.headerDetachmentNames('Emperor’s Chosen, Lions of the Emperor, and Might of the Moritoi (3 Detachment Points)'), ['Emperor’s Chosen', 'Lions of the Emperor', 'Might of the Moritoi']);
  assert.deepEqual(I.headerDetachmentNames('Kauyon (2DP) + Experimental Prototype Cadre (1DP)'), ['Kauyon', 'Experimental Prototype Cadre']);
  assert.equal(I.declaredTotal('Total: 1995 pts'), 1995);
  assert.equal(I.declaredTotal('1965/2000 pts'), 1965);
  assert.equal(I.declaredTotal('Name (1,995 Points)\n'), 1995);
});
