// Combat calculator — rules-text parsing (abilities / stratagems -> engine
// modifiers + conditions) on real 11th edition codex wording, and the engine
// grants they feed (per-weapon mods, [LANCE], [CLEAVE], +[RAPID FIRE]).
//
// Run: node --test server/tests/calc-rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const R = await import(new URL('../public/calc/rules.mjs', import.meta.url).href);
const E = await import(new URL('../public/calc/engine.mjs', import.meta.url).href);
const { STRATAGEMS } = await import(new URL('../public/calc/stratagems-11e.mjs', import.meta.url).href);

const labels = (r) => r.effects.map(e => e.label);

test('Thunderous Charge: +1 S +1 D on melee, only after charging', () => {
  const r = R.parseOffensive('If this unit made a charge move this turn, this unit’s melee attacks have:\n• +1 S.\n• +1 D.');
  assert.deepEqual(labels(r), ['+1 S', '+1 D']);
  assert.deepEqual(r.phases, ['fight']);
  assert.equal(r.conds.charged, true);
  assert.equal(R.conditionsMet(r.conds, { charged: false }), false);
  assert.equal(R.conditionsMet(r.conds, { charged: true }), true);
});

test('target keyword conditions incl. "[Lethal Hits: non-MONSTER/VEHICLE]" and "(excluding ...)"', () => {
  const a = R.parseOffensive('This unit’s ranged attacks that target a MONSTER/VEHICLE unit have +1 to wound rolls.');
  assert.deepEqual(a.conds.targetKw, ['MONSTER', 'VEHICLE']);
  assert.equal(R.conditionsMet(a.conds, { targetKeywords: ['VEHICLE'] }), true);
  assert.equal(R.conditionsMet(a.conds, { targetKeywords: ['INFANTRY'] }), false);
  const b = R.parseOffensive('This unit’s attacks have [Lethal Hits: non-MONSTER/VEHICLE].');
  assert.deepEqual(labels(b), ['Lethal Hits']);
  assert.equal(R.conditionsMet(b.conds, { targetKeywords: ['INFANTRY'] }), true);
  assert.equal(R.conditionsMet(b.conds, { targetKeywords: ['MONSTER'] }), false);
  const c = R.parseOffensive('This unit’s ranged attacks that target a unit (excluding MONSTER/VEHICLE units) have +1 AP.');
  assert.deepEqual(c.conds.targetNotKw, ['MONSTER', 'VEHICLE']);
  assert.deepEqual(c.effects[0].apply, { apMod: 1 });
});

test('"+2 S, AP and D" splits into three stats; "this model’s" is model-scoped', () => {
  const r = R.parseOffensive('This model’s attacks that target a FORTIFICATION/MONSTER/VEHICLE unit have +2 S, AP and D.');
  assert.deepEqual(labels(r), ['+2 S', '+2 AP', '+2 D']);
  assert.equal(r.scope, 'model');
});

test('choices take the first option; re-roll wording', () => {
  const r = R.parseOffensive('This unit’s melee attacks can:\n• Re-roll wound rolls of 1.\n• Or: If the assault doctrine is active for this unit, re-roll wound rolls.');
  assert.deepEqual(r.effects.map(e => e.apply), [{ rerollWounds: 'ones' }]);
  assert.equal(r.partial, true);
  const one = R.parseOffensive('This unit’s ranged attacks that target a MONSTER/VEHICLE unit can: • Re-roll one hit roll. • Re-roll one wound roll.');
  assert.deepEqual(one.effects.map(e => e.apply), [{ rerollOneHit: true }, { rerollOneWound: true }], 're-roll ONE die is a single-die re-roll, not a full one');
  assert.equal(one.conds.unknown, false);
});

test('situational wording starts off; attacker keyword condition', () => {
  const r = R.parseOffensive('In the Fight phase, if this unit is within range of an objective, this unit’s melee attacks: • Have +1 S. • Have +1 AP.');
  assert.equal(r.conds.onObjective, true, 'objective is a situation chip, not unknown');
  assert.equal(r.conds.unknown, false);
  assert.deepEqual(r.phases, ['fight']);
  assert.equal(R.conditionsMet(r.conds, {}), false);
  assert.equal(R.conditionsMet(r.conds, { onObjective: true }), true);
  const hidden = R.parseOffensive('In your Shooting phase, when this unit has shot, select one enemy unit hit by those attacks. That unit’s ranged attacks have +1 to hit rolls.');
  assert.ok(!hidden || hidden.conds.unknown, 'truly situational wording still starts off');
  const g = R.parseOffensive('If the unit has the ORKS keyword, for the rest of the battle, melee weapons equipped by all friendly units gain [SUSTAINED HITS 1].');
  assert.deepEqual(labels(g), ['Sustained Hits 1']);
  assert.equal(R.conditionsMet(g.conds, { attackerKeywords: ['ORKS', 'INFANTRY'] }), true);
  assert.equal(R.conditionsMet(g.conds, { attackerKeywords: ['ADEPTUS ASTARTES'] }), false);
});

test('defensive wording is not read as an attacker buff', () => {
  assert.equal(R.parseOffensive('Attacks that target this unit have -1 to hit rolls.'), null);
  const d = R.parseDefensiveText('Attacks that target your unit have -1 AP until that enemy unit has attacked.');
  assert.deepEqual(d.map(x => x.apply), [{ apReduce: 1 }]);
  const h = R.parseDefensiveText('Ranged attacks that target your unit have -1 to hit rolls.');
  assert.deepEqual(h.map(x => [x.apply, x.phases]), [[{ hitMod: -1 }, ['shooting']]]);
});

test('stratagem role, phase and keyword eligibility (real 11e entries)', () => {
  const byName = (n) => STRATAGEMS.find(s => s.name === n);
  const hit = byName("HIT 'EM HARDER");
  assert.equal(R.stratagemRole(hit), 'attack');
  assert.deepEqual(R.stratagemPhases(hit), ['fight']);
  const mow = byName("MOW 'EM DOWN");
  assert.equal(R.stratagemEligible(mow, ['ORKS', 'VEHICLE']), true);
  assert.equal(R.stratagemEligible(mow, ['ORKS', 'VEHICLE', 'WALKER']), false, 'excluding WALKER');
  assert.equal(R.stratagemEligible(mow, ['ORKS', 'INFANTRY']), false);
  const aoc = byName('ARMOUR OF CONTEMPT');
  assert.equal(R.stratagemRole(aoc), 'defend');
  assert.deepEqual(R.stratagemPhases(aoc), ['shooting', 'fight']);
  const unb = byName('UNBRIDLED FEROCITY');
  assert.equal(R.stratagemEligible(unb, ['THUNDERWOLF CAVALRY', 'MOUNTED', 'ADEPTUS ASTARTES']), true);
  assert.equal(R.stratagemEligible(unb, ['GREY HUNTERS', 'INFANTRY', 'ADEPTUS ASTARTES']), false);
  const ht = byName('HURTLING TARGETS');
  assert.equal(R.stratagemEligible(ht, ['ADEPTUS ASTARTES', 'MOUNTED']), true);
  assert.equal(R.stratagemEligible(ht, ['ADEPTUS ASTARTES', 'INFANTRY']), false);
});

test('rapid fire / cleave grants add to an existing value (Close-Range Dakka, Mow ’Em Down)', () => {
  const r = R.parseOffensive(STRATAGEMS.find(s => s.name === 'CLOSE-RANGE DAKKA').effect);
  assert.deepEqual(r.effects[0].apply, { rapidFire: 1 });
});

// --- engine side of the grants --------------------------------------------
const run = (weapons, mods = {}, groups = [{ name: 'G', count: 400, W: 1, Sv: 7, InSv: 0, T: 4 }]) =>
  E.simulate({ attackers: [{ name: 'A', mods, weapons }], defender: { name: 'D', groups, mods: {} }, trials: 40000, seed: 7 });
const W = (o) => ({ name: 'w', count: 10, melee: false, A: '1', skill: 3, S: 4, AP: 0, D: '1', kw: {}, ...o });
const near = (a, b, tol, l) => assert.ok(Math.abs(a - b) <= tol, `${l}: ${a} vs ${b}`);

test('engine: per-weapon mods only touch that weapon', () => {
  // two torrent weapons, 10 each; only the first gets +1 to wound: S4 vs T4 -> 4/6 and 3/6
  const r = run([W({ kw: { torrent: true }, mods: { woundMod: 1 } }), W({ kw: { torrent: true } })]);
  near(r.steps.wounds, 10 * 4 / 6 + 10 * 3 / 6, 0.08, 'wounds');
});

test('engine: granted lance (+1 wound on the charge); a granted [CLEAVE] / [RAPID FIRE] is not added to the weapon\'s own (24.02)', () => {
  near(run([W({ melee: true, count: 60, kw: { torrent: true } })], { lance: true, charged: true }).steps.wounds / 60, 4 / 6, 0.006, 'lance');
  // 24.02: "Multiple instances of the same ... weapon ability are not cumulative, regardless of any numbers": [CLEAVE 1]
  // on the weapon and a granted [CLEAVE 1] are one [CLEAVE 1] (+1 attack per 5 models: 10 weapons, 10 models -> +20)
  near(run([W({ melee: true, kw: { cleave: 1 } })], { cleave: 1 }, [{ name: 'G', count: 10, W: 1, Sv: 7, T: 4 }]).steps.attacks, 10 + 10 * 1 * 2, 1e-9, 'cleave 1 and a granted cleave 1 vs 10 models');
  near(run([W({ melee: true })], { cleave: 2 }, [{ name: 'G', count: 10, W: 1, Sv: 7, T: 4 }]).steps.attacks, 10 + 10 * 2 * 2, 1e-9, 'a granted cleave 2 on a weapon without one');
  near(run([W({ kw: { rapidFire: 1 } })], { rapidFire: 1, halfRange: true }).steps.attacks, 10 + 10, 1e-9, 'rapid fire 1 and a granted rapid fire 1');
});

test('mergeMods: numbers add, re-rolls keep the stronger, crits the lower', () => {
  const m = E.mergeMods({ hitMod: 1, rerollHits: 'fail', critHit: 5 }, { hitMod: 1, rerollHits: 'ones', critHit: 6, lethal: true });
  assert.deepEqual(m, { hitMod: 2, rerollHits: 'fail', critHit: 5, lethal: true });
});

// --- older (10e-style) wording used by the index-card factions (Wahapedia export) -----------
test('older wording: "each time a model in your unit makes an attack, add 1 to the Hit roll" etc.', () => {
  const a = R.parseOffensive('Until the end of the phase, each time a model in your unit makes an attack, add 1 to the Hit roll and add 1 to the Wound roll.');
  assert.deepEqual(a.effects.map(e => e.apply), [{ hitMod: 1 }, { woundMod: 1 }]);
  const b = R.parseOffensive('Until the end of the phase, each time a friendly TYRANIDS model makes an attack that targets that enemy unit, if the attacking model’s unit is within 6" of your SYNAPSE unit, re-roll a Hit roll of 1 and re-roll a Wound roll of 1.');
  assert.deepEqual(b.effects.map(e => e.apply), [{ rerollHits: 'ones' }, { rerollWounds: 'ones' }]);
  const c = R.parseOffensive('Until the end of the phase, each time a model in your unit makes a melee attack, improve the Armour Penetration characteristic of that attack by 1 and add 1 to the Strength characteristic of that attack.');
  assert.deepEqual(c.effects.map(e => e.label), ['+1 AP', '+1 S']);
  assert.deepEqual(c.phases, ['fight']);
  const t = R.parseOffensive('Each time a model in this unit makes an attack that targets a MONSTER or VEHICLE unit, add 1 to the Wound roll.');
  assert.deepEqual(t.conds.targetKw, ['MONSTER', 'VEHICLE']);
});

test('older wording: defensive "each time an attack targets your unit ..."', () => {
  assert.deepEqual(R.parseDefensiveText('Until the attacking unit has finished making its attacks, each time an attack targets your unit, worsen the Armour Penetration characteristic of that attack by 1.').map(x => x.apply), [{ apReduce: 1 }]);
  assert.deepEqual(R.parseDefensiveText('Until the end of the phase, each time an attack targets your unit, if the Strength characteristic of that attack is greater than the Toughness characteristic of your unit, subtract 1 from the Wound roll.').map(x => x.apply), [{ woundModIfSGreaterT: -1 }]);
  assert.deepEqual(R.parseDefensiveText('Until the end of the phase, each time a ranged attack targets your unit, subtract 1 from the Hit roll.').map(x => x.apply), [{ hitMod: -1 }]);
});

test('older wording: role from the effect, eligibility from "TARGET: One X unit from your army"', () => {
  const byName = (n) => STRATAGEMS.find(s => s.name === n && !s.missing);
  const iw = byName('IRRESISTIBLE WILL');
  assert.equal(R.stratagemRole(iw), 'attack');
  assert.equal(R.stratagemEligible(iw, ['TYRANIDS', 'SYNAPSE', 'MONSTER']), true);
  assert.equal(R.stratagemEligible(iw, ['TYRANIDS', 'INFANTRY']), false, 'needs SYNAPSE');
  const rh = byName('REINFORCED HIVE NODE');
  assert.equal(R.stratagemRole(rh), 'defend');
});

test('stratagem bundle: Wahapedia export filled the gaps for index-card factions', () => {
  const withText = (f) => STRATAGEMS.filter(s => s.faction === f && !s.missing).length;
  for (const f of ['NEC', 'TYR', 'AE', 'AM', 'CSM', 'GK', 'LoV', 'TAU']) assert.ok(withText(f) >= 30, `${f}: ${withText(f)}`);
  const keys = STRATAGEMS.map(s => `${s.detachment}|${s.name}`.toUpperCase().replace(/[^A-Z0-9|]/g, ''));
  assert.equal(new Set(keys).size, keys.length, 'no duplicate name+detachment');
});

test('choice rules: every "• Or:" option is parsed with the shared subject', () => {
  const r = R.parseOffensive('Your unit’s melee attacks have: • [Lance]. • Or: If the assault doctrine is active for your unit, [Lance] and +1 AP.');
  assert.deepEqual(r.effects.map(e => e.label), ['Lance']);
  assert.equal(r.alternatives.length, 1);
  assert.deepEqual(r.alternatives[0].effects.map(e => e.label).sort(), ['+1 AP', 'Lance']);
  assert.deepEqual(r.alternatives[0].phases, ['fight']);
});

test('damage re-rolls and ignore-modifier wording', () => {
  assert.deepEqual(R.parseOffensive('This unit’s ranged attacks can re-roll damage rolls.').effects.map(e => e.apply), [{ rerollDamage: true }]);
  const mt = R.parseOffensive(STRATAGEMS.find(s => s.name === 'MOLECULAR TARGETING' && !s.missing).effect);
  // "... the Hit roll. If your unit has the Cryptek keyword, you can also ignore ... the Wound roll.": the second
  // sentence is a rule of its own, for CRYPTEK units only
  assert.deepEqual(mt.effects.map(e => e.apply), [{ ignoreHitMods: true }]);
  assert.deepEqual(mt.more.map(r => [r.effects.map(e => e.apply), r.conds.selfKw]), [[[{ ignoreWoundMods: true }], ['CRYPTEK']]]);
});

test('engine: re-roll one hit / damage re-rolls / ignore hit modifiers', () => {
  // 10 attacks hitting on 4+: 5 hits + one re-rolled miss (if any) hits half the time
  const oneHit = run([W({ skill: 4 })], { rerollOneHit: true });
  near(oneHit.steps.hits, 5 + (1 - 0.5 ** 10) * 0.5, 0.03, 'one hit re-roll');
  // D6 damage, re-rolled when below 3.5: E = 1/2*5 + 1/2*3.5 = 4.25 (vs 3.5)
  const dmg = run([W({ count: 1, kw: { torrent: true }, S: 8, AP: -6, D: 'D6' })], { rerollDamage: true }, [{ name: 'G', count: 1, W: 50, Sv: 7, T: 4 }]);
  near(dmg.meanWounds / (5 / 6), 4.25, 0.03, 'damage re-roll');
  // BS3+ with cover (BS worsened) and -1 to hit: ignoring both -> back to 4/6
  const ign = E.simulate({ attackers: [{ name: 'A', mods: { ignoreHitMods: true }, weapons: [W({ count: 60 })] }],
    defender: { name: 'D', groups: [{ name: 'G', count: 400, W: 1, Sv: 7, T: 4 }], mods: { cover: true, hitMod: -1 } }, trials: 40000, seed: 3 });
  near(ign.steps.hits / 60, 4 / 6, 0.005, 'ignore hit mods');
});

test('bundle: a misspelt duplicate (UNBRIDLED FEROICITY) is merged into the game row', () => {
  assert.equal(STRATAGEMS.filter(s => /UNBRIDLED FERO/i.test(s.name)).length, 1);
});

// ---- detachment rules: linked by the detachment, for the units they name

const A = await import(new URL('../public/calc/adapter.mjs', import.meta.url).href);
const { readFileSync } = await import('fs');
const fixture = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

test('a rule for named units: "Attacks made by friendly Blood Claws/Thunderwolf Cavalry/Wulfen units have [Lethal Hits: Character/Monster/Vehicle]"', () => {
  const r = R.parseOffensive('Attacks made by friendly Blood Claws/Thunderwolf Cavalry/Wulfen units have [Lethal Hits: Character/Monster/Vehicle].');
  assert.deepEqual(labels(r), ['Lethal Hits']);
  assert.deepEqual(r.conds.selfAny, ['BLOOD CLAWS', 'THUNDERWOLF CAVALRY', 'WULFEN']);
  assert.deepEqual(r.conds.targetKw, ['CHARACTER', 'MONSTER', 'VEHICLE']);
  assert.equal(r.conds.unknown, false);
  const ctx = (own, tgt) => ({ attackerKeywords: own, targetKeywords: tgt });
  assert.equal(R.conditionsMet(r.conds, ctx(['INFANTRY', 'WULFEN'], ['VEHICLE'])), true);
  assert.equal(R.conditionsMet(r.conds, ctx(['MOUNTED', 'THUNDERWOLF CAVALRY'], ['MONSTER'])), true, 'a keyword of two words');
  assert.equal(R.conditionsMet(r.conds, ctx(['INFANTRY', 'WULFEN'], ['INFANTRY'])), false, 'only against a Character, Monster or Vehicle (24.01)');
  assert.equal(R.conditionsMet(r.conds, ctx(['INFANTRY', 'GREY HUNTERS'], ['VEHICLE'])), false, 'not for other units');
  // several keywords in a row: all of them
  const d = R.parseOffensive('Friendly Adeptus Astartes Dreadnought units can re-roll hit rolls of 1.');
  assert.deepEqual([labels(d), d.conds.selfAny], [['Re-roll hit 1s'], ['ADEPTUS ASTARTES DREADNOUGHT']]);
  assert.equal(R.phraseInKeywords('ADEPTUS ASTARTES DREADNOUGHT', new Set(['VEHICLE', 'DREADNOUGHT', 'ADEPTUS ASTARTES'])), true);
  assert.equal(R.phraseInKeywords('ADEPTUS ASTARTES DREADNOUGHT', new Set(['VEHICLE', 'ADEPTUS ASTARTES'])), false);
  assert.equal(R.phraseInKeywords('THUNDERWOLF CAVALRY', new Set(['THUNDERWOLF', 'MOUNTED'])), false, 'not half a keyword');
  // wording the parser already knew is not changed by this
  const old = R.parseOffensive('This unit’s melee attacks have [Lethal Hits].');
  assert.deepEqual([labels(old), old.conds.selfAny], [['Lethal Hits'], []]);
});

test('the detachment rules of a codex army are found by the detachment (the Space Wolves list: three detachments, three rules)', () => {
  const sw = A.importArmy(fixture('gw-space-wolves-2000.txt'));
  const rules = A.detachmentRules(sw);
  assert.deepEqual(rules.map(r => r.name), ['Assault Mastery (Assault Brethren)', 'Legendary Slayers (Saga of the Beastslayer)', 'Lightning-fast Strike (Stormlance Task Force)']);
  assert.match(rules[1].text, /Attacks made by friendly Blood Claws\/Thunderwolf Cavalry\/Wulfen units have \[Lethal Hits: Character\/Monster\/Vehicle\]/);
  assert.match(rules[2].text, /Mounted\/Speeder units have \+2" M/, 'the codex rule, not the provisional "Lightning Assault"');
  assert.ok(!rules.some(r => /Lightning Assault/.test(r.name)));
  // a faction without a codex import keeps the rule its detachment record points to
  const orks = A.importArmy(fixture('gw-orks-1000.txt'));
  assert.deepEqual(A.detachmentRules(orks).map(r => r.name), ['Get Stuck In (War Horde)']);
});

test('Legendary Slayers reaches the engine: Lethal Hits for Wulfen and Thunderwolf Cavalry against a Vehicle, not for Grey Hunters, not against Boyz without their Warboss', () => {
  const sw = A.importArmy(fixture('gw-space-wolves-2000.txt')), orks = A.importArmy(fixture('gw-orks-1000.txt'));
  const det = (cu) => A.attackerRules(cu, sw).rules.filter(r => r.kind === 'detachment');
  const unit = (re) => sw.units.find(u => re.test(u.name));
  assert.deepEqual(det(unit(/Wulfen/)).map(r => [r.source, r.label]), [['Legendary Slayers (Saga of the Beastslayer)', 'Lethal Hits']]);
  assert.equal(det(unit(/Thunderwolf Cavalry \(1\)/)).length, 1);
  assert.equal(det(unit(/Grey Hunters/)).length, 0, 'the rule is not listed on units it is not for');
  const tw = unit(/Thunderwolf Cavalry \(1\)/);
  const { rules } = A.attackerRules(tw, sw);
  const on = (tgt) => new Set(rules.filter(r => r.phases.includes('fight') && A.attackerRuleOn(r, undefined, { charged: true, targetKeywords: tgt.keywords, attackerKeywords: tw.keywords })).map(r => r.id));
  const wagon = orks.units.find(u => /Battlewagon/.test(u.name)), gretchin = orks.units.find(u => /Gretchin/.test(u.name)) ?? orks.units.find(u => !u.keywords.includes('CHARACTER') && !u.keywords.includes('VEHICLE') && !u.keywords.includes('MONSTER'));
  const rows = A.attackerRows(tw, 'fight', null);
  const vsWagon = A.buildAttacker(tw, rows, { charged: true }, rules, on(wagon), 'fight');
  assert.equal(vsWagon.mods.lethal, true, 'against the Battlewagon');
  const vsInf = A.buildAttacker(tw, rows, { charged: true }, rules, on(gretchin), 'fight');
  assert.ok(!vsInf.mods.lethal, `not against ${gretchin.name}`);
  // the size of it (the audit measured 36% -> 79% to destroy the Battlewagon on the charge)
  const profile = A.defenderProfile(wagon, orks);
  const defender = A.buildDefender(profile, new Set(profile.rules.filter(r => r.auto).map(r => r.id)), 'fight', {}, {});
  const withRule = E.simulate({ phase: 'fight', attackers: [vsWagon], defender, trials: 20000, seed: 5 });
  const without = E.simulate({ phase: 'fight', attackers: [{ ...vsWagon, mods: { ...vsWagon.mods, lethal: false } }], defender, trials: 20000, seed: 5 });
  assert.ok(withRule.meanWounds > without.meanWounds * 1.2, `${without.meanWounds.toFixed(2)} -> ${withRule.meanWounds.toFixed(2)} wounds, destroyed ${without.pWipe.toFixed(2)} -> ${withRule.pWipe.toFixed(2)}`);
  console.log(`  Thunderwolf Cavalry charging a Battlewagon: destroyed ${(100 * without.pWipe).toFixed(0)}% without Legendary Slayers, ${(100 * withRule.pWipe).toFixed(0)}% with it`);
});

// ---- wargear that changes the profile, on the models that carry it (22.04)

test('Storm Shield "+1 W": the Terminators with a shield have 4 wounds, the one with lightning claws 3', () => {
  assert.deepEqual(R.parseDefensiveText('This model has +1 W.').map(e => [e.label, e.apply, e.always]), [['+1 W', { W: 1 }, true]]);
  const sw = A.importArmy(fixture('gw-space-wolves-2000.txt'));
  const cu = sw.units.find(u => /Terminator Assault Squad/.test(u.name));
  const p = A.defenderProfile(cu, sw);
  const shield = p.rules.find(r => r.source === 'Storm Shield' && r.label === '+1 W');
  assert.ok(shield && shield.auto, 'a characteristic of the model: on');
  const d = A.buildDefender(p, new Set(p.rules.filter(r => r.auto).map(r => r.id)), 'fight', {}, {});
  const body = d.groups.filter(g => !g.character).map(g => [g.count, g.W]).sort((a, b) => b[0] - a[0]);
  assert.deepEqual(body, [[9, 4], [1, 3]], 'sergeant + 8 with shields: W4; twin lightning claws: W3');
  // it matters: the same attack kills fewer of them
  const atk = [{ name: 'a', mods: {}, weapons: [{ name: 'w', count: 6, melee: true, A: '4', skill: 3, S: 8, AP: -2, D: '3', kw: {} }] }];
  const off = A.buildDefender(p, new Set(p.rules.filter(r => r.auto && r !== shield).map(r => r.id)), 'fight', {}, {});
  const k4 = E.simulate({ phase: 'fight', attackers: atk, defender: d, trials: 20000, seed: 9 }).meanKills;
  const k3 = E.simulate({ phase: 'fight', attackers: atk, defender: off, trials: 20000, seed: 9 }).meanKills;
  assert.ok(k4 < 0.75 * k3, `D3 attacks: ${k3.toFixed(2)} Terminators at W3, ${k4.toFixed(2)} at W4`);
});

test('wargear that is not in the list is not given to every model: a Shield-Captain with a guardian spear has no Praesidium Shield', () => {
  const list = 'Shields (500 points)\n\nAdeptus Custodes\nShield Host\nIncursion (1000 points)\n\nShield-Captain (130 points)\n  • 1x Guardian Spear\n  • Warlord\n';
  const army = A.importArmy(list);
  const cu = army.units.find(u => /Shield-Captain/.test(u.name));
  assert.ok(cu, JSON.stringify(army.warnings));
  const p = A.defenderProfile(cu, army);
  const ps = p.rules.find(r => /Praesidium Shield/.test(r.source));
  assert.ok(ps, 'the rule is still listed, so it can be switched on');
  assert.deepEqual([ps.auto, ps.notCarried], [false, true]);
  const d = A.buildDefender(p, new Set(p.rules.filter(r => r.auto).map(r => r.id)), 'fight', {}, {});
  assert.ok(d.groups.every(g => !g.dr) && !d.mods.damageReduction, 'no -1 Damage by default');
  // with the shield in the list, it is on for that model
  const army2 = A.importArmy(list.replace('1x Guardian Spear', '1x Praesidium Shield\n    1x Sentinel Blade'));
  const p2 = A.defenderProfile(army2.units[0], army2);
  const ps2 = p2.rules.find(r => /Praesidium Shield/.test(r.source));
  assert.deepEqual([ps2?.auto, ps2?.notCarried], [true, false], JSON.stringify(army2.warnings));
});

// ---- round 3 fixes (1.102): abilities for some targets only, rules for named weapons, enhancement grants

test('24.01: a weapon ability limited to targets with (or without) a keyword is off against the others', () => {
  const k = A.weaponKw([
    { keyword_id: 'sustained-hits', parameters: { value: 2, excluded_target_keywords: ['Monster', 'Vehicle'] } },
    { keyword_id: 'devastating-wounds', parameters: { required_target_keywords_any: ['Infantry'] } },
    { keyword_id: 'lethal-hits' },
    { keyword_id: 'anti', parameters: { target_keyword: 'Monster', threshold: 4, required_target_keywords_any: ['Monster'] } },
  ]);
  assert.deepEqual(k.tags, ['sustained hits 2: not Monster/Vehicle', 'devastating wounds: Infantry only', 'lethal hits', 'Anti-monster 4+: Monster only']);
  assert.equal(k.limits.length, 3);
  const vs = (...kws) => A.limitKw(k.kw, k.limits, new Set(kws));
  const inf = vs('INFANTRY');
  assert.deepEqual([inf.kw.sustained, inf.kw.dev, inf.kw.lethal, inf.kw.anti.length, inf.off], [2, true, true, 0, ['Anti-monster 4+: Monster only']]);
  const veh = vs('VEHICLE');
  assert.deepEqual([veh.kw.sustained, veh.kw.dev, veh.kw.lethal], [0, false, true], 'against a Vehicle: no Sustained Hits, no Devastating Wounds; Lethal Hits has no limit');
  assert.deepEqual(veh.off, ['sustained hits 2: not Monster/Vehicle', 'devastating wounds: Infantry only', 'Anti-monster 4+: Monster only']);
  assert.equal(vs('MONSTER').kw.anti.length, 1);
  assert.deepEqual(A.limitKw(k.kw, k.limits, null).off, [], 'no target known: nothing is switched off');
  assert.equal(k.kw.sustained, 2, 'the weapon itself is not changed');
});

test('rules for named weapons: Terminatus Assault and Full-throttle Assault', () => {
  const ta = R.parseWeaponBullets('If this unit made a charge move this turn, this unit’s: • Lightning Claws weapons have [Sustained Hits 1: non-Monster/Vehicle]. • Thunder Hammer weapons have [Sustained Hits 1: Monster/Vehicle].');
  assert.deepEqual(ta.map(b => [b.weapon, b.others, labels(b), b.conds.charged, b.conds.targetKw, b.conds.targetNotKw]), [
    ['lightning claws', null, ['Sustained Hits 1'], true, [], ['MONSTER', 'VEHICLE']],
    ['thunder hammer', null, ['Sustained Hits 1'], true, ['MONSTER', 'VEHICLE'], []],
  ]);
  const ft = R.parseWeaponBullets('If this unit made a charge move this turn, this unit’s: • Thunder Hammer weapons have +1 to hit rolls and [Sustained Hits 1]. • Other melee weapons have +1 D and [Sustained Hits 1].');
  assert.deepEqual(ft.map(b => [b.weapon, b.others, labels(b), b.phases]), [['thunder hammer', null, ['+1 to hit', 'Sustained Hits 1'], ['shooting', 'fight']], [null, 'melee', ['+1 D', 'Sustained Hits 1'], ['fight']]]);
  assert.equal(R.parseWeaponBullets('This unit’s melee attacks have [Lethal Hits].'), null, 'an ordinary unit rule is not this');
  assert.equal(R.weaponNamed('Twin Lightning Claws', 'lightning claws'), true);
  assert.equal(R.weaponNamed('Thunder Hammer – Hunter', 'thunder hammer'), true);
  assert.equal(R.weaponNamed('Chainsword', 'thunder hammer'), false);
  // in the list: after a charge the Terminators' hammers have Sustained Hits 1 against the Battlewagon only,
  // the lightning claws against the Boyz only; the Outriders' hammer and their other weapons differ
  const sw = A.importArmy(fixture('gw-space-wolves-2000.txt')), orks = A.importArmy(fixture('gw-orks-1000.txt'));
  const build = (re, tre) => {
    const cu = sw.units.find(u => re.test(u.name)), d = orks.units.find(u => tre.test(u.name));
    const profile = A.defenderProfile(d, orks);
    const { rules } = A.attackerRules(cu, sw);
    const on = new Set(rules.filter(r => r.phases.includes('fight') && A.attackerRuleOn(r, undefined, { charged: true, targetKeywords: profile.keywords, attackerKeywords: cu.keywords })).map(r => r.id));
    return Object.fromEntries(A.buildAttacker(cu, A.attackerRows(cu, 'fight', A.defenderSummary(profile)), { charged: true }, rules, on, 'fight').weapons.map(w => [w.name, w.mods ?? {}]));
  };
  const vsWagon = build(/Terminator Assault/, /Battlewagon/), vsBoyz = build(/Terminator Assault/, /Boyz/);
  assert.deepEqual([vsWagon['Thunder Hammer'].sustained, vsWagon['Twin Lightning Claws'].sustained], [1, undefined]);
  assert.deepEqual([vsBoyz['Thunder Hammer'].sustained, vsBoyz['Twin Lightning Claws'].sustained], [undefined, 1]);
  const out = build(/Outrider/, /Boyz/);
  assert.deepEqual(out['Thunder Hammer'], { hitMod: 1, sustained: 1 });
  assert.deepEqual([out.Chainsword, out['Chaplain on Bike: Crozius Arcanum']], [{ damageMod: 1, sustained: 1 }, { damageMod: 1, sustained: 1 }], 'the other melee weapons of the unit, the Chaplain\'s too');
});

test('an enhancement that gives its unit a keyword and Move: Wolf-Touched ("This unit has: • Wulfen. • +2" M.")', () => {
  const sw = A.importArmy(fixture('gw-space-wolves-2000.txt'));
  const cu = sw.units.find(u => /Captain on Bike/.test(u.name));
  const cap = cu.members.find(m => /Captain on Bike/.test(m.dcUnit.name));
  assert.deepEqual(A.enhancementGrants(cap.ru), { keywords: ['WULFEN'], move: 2, name: 'Wolf-Touched' });
  assert.ok(cu.keywords.includes('WULFEN'));
  // on the board: Wulfen 9" + 2" (Wolf-Touched) + 2" (Stormlance: the unit is Mounted through its Captain, 19.03)
  const b = A.boardUnit(cu, sw);
  assert.deepEqual([b.move, b.moveBonus, b.moveBonusFrom], [13, 4, 'Lightning-fast Strike + Wolf-Touched']);
  // the ranges of its ASSAULT weapons: what it can still shoot after an Advance (the board's danger overlay)
  assert.deepEqual(A.boardUnit(sw.units.find(u => /Grey Hunters/.test(u.name)), sw).assaultRanges, [24]);
  assert.deepEqual(A.boardUnit(sw.units.find(u => /Thunderwolf Cavalry \(1\)/.test(u.name)), sw).assaultRanges, []);
  assert.deepEqual(A.enhancementGrants({}), { keywords: [], move: 0, name: null });
  // Damaged X and the other core flags come from the datasheet
  const orks = A.importArmy(fixture('gw-orks-1000.txt'));
  assert.equal(A.coreFlags(orks.units.find(u => /Battlewagon/.test(u.name))).damaged, 6);
  assert.equal(A.coreFlags(sw.units.find(u => /Grey Hunters/.test(u.name))).damaged, 0);
  assert.deepEqual([A.coreFlags(sw.units.find(u => /Logan/.test(u.name))).deepStrike, A.coreFlags(sw.units.find(u => /Scout Squad \(1\)/.test(u.name))).infiltrators, A.coreFlags(sw.units.find(u => /Scout Squad \(1\)/.test(u.name))).scouts], [true, true, 6]);
});

test('the defender can use Command Re-roll on a save; a Blast weapon cannot shoot an engaged Monster / Vehicle', () => {
  const sw = A.importArmy(fixture('gw-space-wolves-2000.txt')), orks = A.importArmy(fixture('gw-orks-1000.txt'));
  const wagon = orks.units.find(u => /Battlewagon/.test(u.name));
  const p = A.defenderProfile(wagon, orks);
  const cr = p.rules.find(r => /COMMAND RE-?ROLL/i.test(r.source));
  assert.ok(cr && cr.kind === 'stratagem' && cr.auto === false && cr.label === 'Re-roll one save', JSON.stringify(cr));
  assert.equal(A.buildDefender(p, new Set([cr.id]), 'shooting', {}, {}).mods.rerollOneSave, true);
  // "Engaged in melee" on a Vehicle target: -1 to hit for shooting (17.03) and no Blast
  const d = A.buildDefender(p, new Set(), 'shooting', { engaged: true }, {});
  assert.equal(d.mods.engagedMV, true);
  const boyz = orks.units.find(u => /Boyz/.test(u.name));
  assert.ok(!A.buildDefender(A.defenderProfile(boyz, orks), new Set(), 'shooting', { engaged: true }, {}).mods.engagedMV, 'only a Monster or Vehicle can be shot while engaged');
  const scouts = sw.units.find(u => /Scout Squad \(1\)/.test(u.name));
  const rows = A.attackerRows(scouts, 'shooting', A.defenderSummary(p), { targetEngaged: true });
  assert.equal(rows.find(r => /Frag/.test(r.label)).blocked, 'Blast weapons cannot target an engaged unit');
  assert.deepEqual([rows.find(r => /Krak/.test(r.label)).blocked, rows.find(r => /Krak/.test(r.label)).count], [null, 1]);
});

test('advanceRules: what a unit’s own rules do for an Advance (every gun, +1, a 6, a re-roll); one-turn and conditional rules do not count', () => {
  const njal = A.importArmy(`Wind test (85 points)\n\nSpace Marines\nSpace Wolves\nStormlance Task Force (1 Detachment Points)\nTake and Hold\nStrike Force (2000 points)\n\nCharacters\n\nNjal Stormcaller (85 points)\n  • Warlord\n  • 1x Bolt Pistol\n`);
  const nb = A.boardUnit(njal.units[0], njal);
  assert.deepEqual([nb.advance.shootAll, nb.advance.six, nb.advance.bonus], [true, true, 0], 'Wind Walker: ranged attacks have [ASSAULT], change the Advance roll to a 6');
  assert.deepEqual(nb.assaultRanges, nb.ranges, 'every gun counts after an Advance');
  assert.ok(nb.advance.from.some(f => f.name === 'Wind Walker'));
  // no rule: Grey Hunters (their Assault bolters only)
  const sw = A.importArmy(fixture('gw-space-wolves-2000.txt'));
  const gh = A.boardUnit(sw.units.find(u => /Grey Hunters/.test(u.name)), sw);
  assert.deepEqual([gh.advance.shootAll, gh.advance.bonus, gh.advance.six, gh.advance.reroll, gh.assaultRanges], [false, 0, false, false, [24]]);
  // the clauses: a riled-up [ASSAULT] (Waaagh!) hangs under its condition; a plain re-roll does not
  const cl = A.advanceClauses('Friendly ORKS units with this ability can: • Re-roll advance rolls. • Become riled up, as stated in other rules. While a unit is riled up: • That unit has 5+ InSv. • That unit’s ranged attacks have [ASSAULT].');
  assert.equal(cl.find(c => /\[ASSAULT\]/.test(c.text)).cond, 'While a unit is riled up:');
  assert.equal(cl.find(c => /Re-roll advance/.test(c.text)).cond, 'Friendly ORKS units with this ability can:');
});

// ---------------------------------------------------------------------------
// The printed wording, a clause at a time (rules audit, December 2026). Every text below is as printed in the
// datasheets / detachments (Wahapedia export of 2026-12-04).

const defSum = (t) => R.parseDefensiveText(t).map(e => [e.label, e.phases.map(p => p[0]).join(''), e.who, ...(e.model ? ['model'] : []), ...(e.situational ? ['sit'] : [])].join(' | '));
const offSum = (t, ctx = {}) => { const p = R.parseOffensive(t); return p ? [p, ...(p.more ?? [])].flatMap(x => [x, ...(x.alternatives ?? []).map(a => ({ ...a, alt: true }))]).map(x => `${x.alt ? 'or ' : ''}${x.effects.map(e => e.label).join(', ')} | ${x.phases.map(y => y[0]).join('')} | ${x.scope}${x.weapon ? `:${x.weapon}` : ''} | ${R.describeConditions(x.conds)}`) : null; };

test('defensive: Feel No Pain "against mortal wounds / Psychic Attacks" is not a general Feel No Pain', () => {
  assert.deepEqual(defSum('Models in this unit have the Feel No Pain 4+ ability against mortal wounds.'), ['FNP 4+ vs mortal wounds | sf | self']);
  assert.deepEqual(defSum('This unit has Feel No Pain 4+ against psychic attacks and mortal wounds.'), ['FNP 4+ vs psychic & mortal wounds | sf | self']);
  assert.deepEqual(defSum('This model has the Feel No Pain 2+ ability against Psychic Attacks.'), ['FNP 2+ vs psychic attacks | sf | self | model']);
  assert.deepEqual(R.parseDefensiveText('This model has the Feel No Pain 2+ ability against Psychic Attacks.')[0].apply, { fnpPsychic: 2 });
  // against attacks of one kind: a case of its own, switched on by hand
  assert.deepEqual(defSum('Each time an attack with a Damage characteristic of 1 is allocated to a model in this model’s unit, that model has the Feel No Pain 4+ ability against that attack.'), ['Feel No Pain 4+ | sf | self | sit']);
});

test('defensive: an invulnerable save "against ranged attacks" is for the Shooting phase only', () => {
  assert.deepEqual(defSum('This unit has 4+ InSv against ranged attacks.'), ['4+ invulnerable save | s | self']);
  assert.deepEqual(defSum('CHAOS KNIGHTS model only. The bearer has a 4+ invulnerable save against ranged attacks, and a 5+ invulnerable save against melee attacks.'),
    ['4+ invulnerable save | s | self | model', '5+ invulnerable save | f | self | model']);
  assert.deepEqual(defSum('Each time a ranged attack targets this model, worsen the Armour Penetration characteristic of that attack by 1.'), ['-1 AP (incoming) | s | self | model']);
});

test('defensive: who a rule protects - another unit, an aura by keyword, the unit it leads, the leader alone (19.04, 22.01)', () => {
  // a unit screened by this one, a transport, a model under another rule: not this unit's protection
  assert.deepEqual(defSum('When an attack targets a unit that is not fully visible to the attacking model because of this unit, the target has the benefit of cover against that attack.'), []);
  assert.deepEqual(defSum('Warboss model only. A transport unit (excluding Walker units) this unit is embarked within has:\n• +2" M.\n• 5+ InSv.'), []);
  assert.deepEqual(defSum('While a model is affected by this ability, each time an attack is allocated to that model, subtract 1 from the Damage characteristic of that attack.'), []);
  // an aura: for friendly units with the keywords
  const aura = R.parseDefensiveText('While a friendly ADEPTUS MECHANICUS BATTLELINE model is wholly within 6" of this model, that BATTLELINE model has a 4+ invulnerable save against ranged attacks.')[0];
  assert.deepEqual([aura.who, aura.phrase, aura.phases], ['aura', 'ADEPTUS MECHANICUS BATTLELINE', ['shooting']]);
  assert.equal(R.unitPhraseFits(aura.phrase, aura.except, ['ADEPTUS MECHANICUS', 'BATTLELINE', 'INFANTRY']), true);
  assert.equal(R.unitPhraseFits(aura.phrase, aura.except, ['ADEPTUS MECHANICUS', 'VEHICLE']), false);
  const mark = R.parseDefensiveText('While a friendly Heretic Astartes Infantry or Heretic Astartes Mounted unit (excluding DAMNED units) is within 6" of this model, models in that unit have a 4+ invulnerable save.')[0];
  assert.equal(R.unitPhraseFits(mark.phrase, mark.except, ['HERETIC ASTARTES', 'MOUNTED']), true);
  assert.equal(R.unitPhraseFits(mark.phrase, mark.except, ['HERETIC ASTARTES', 'INFANTRY', 'DAMNED']), false);
  // the unit this model leads
  assert.deepEqual(defSum('While this model is leading a unit, models in that unit have a 4+ invulnerable save.'), ['4+ invulnerable save | sf | led']);
  const lord = R.parseDefensiveText('While this model is leading a unit, models in that unit have the Feel No Pain 5+ ability. If that unit has the Electro-Priests keyword, models in that unit have the Feel No Pain 4+ ability instead.');
  assert.deepEqual(lord.map(e => [e.label, e.who, e.ledKw ?? null, !!e.situational]), [['Feel No Pain 5+', 'led', null, false], ['Feel No Pain 4+', 'led', 'Electro-Priests', false]]);
  // the leader alone: "that CHARACTER model has ..."
  const bg = R.parseDefensiveText('While a Cybernetica Datasmith model is leading this unit, that model has the Feel No Pain 4+ ability.')[0];
  assert.deepEqual([bg.who, bg.phrase], ['characters', 'Cybernetica Datasmith']);
  // this unit, while a leader of some kind leads it
  const el = R.parseDefensiveText('While a CHARACTER model is leading this unit, each time an attack targets this unit, subtract 1 from the Wound roll.')[0];
  assert.deepEqual([el.label, el.who, el.needsLeader, !!el.situational], ['-1 to wound', 'self', 'CHARACTER', false]);
  // one model's rule (19.04)
  assert.deepEqual(defSum('The bearer has a 4+ invulnerable save and each time an attack is allocated to the bearer, subtract 1 from the Damage characteristic of that attack.'),
    ['4+ invulnerable save | sf | self | model', '-1 Damage | sf | self | model']);
  assert.deepEqual(defSum('Models in the bearer’s unit have a 5+ invulnerable save.'), ['5+ invulnerable save | sf | self']);
});

test('defensive: conditions, rules of the army for the units named, rules that are used', () => {
  assert.deepEqual(defSum('Infantry Officer model only. The bearer’s unit has the Benefit of Cover and the Stealth ability while the bearer’s unit is wholly within 3" of one or more friendly TRANSPORT models.').map(x => x.split(' | ').pop()), ['sit', 'sit']);
  assert.deepEqual(defSum('Each time a ranged attack targets this model, if this model has the Benefit of Cover against that attack, subtract 1 from the Damage characteristic of that attack.'), ['-1 Damage | s | self | model | sit']);
  // "X units only." in a rule of the army
  const fp = R.parseDefensiveText('Units from your army have the relevant abilities presented below.\nPENUMBRAL PUPPETRY\nSHADOW LEGION TZEENTCH units only. This unit has Stealth. Each time a melee attack targets this unit, subtract 1 from the Hit roll.\nGLOAM ROT\nSHADOW LEGION NURGLE units only. Each time an attack targets this unit, if the Strength characteristic of that attack is greater than this unit’s Toughness characteristic, subtract 1 from the Wound roll.');
  assert.deepEqual(fp.map(e => [e.label, e.phases.join('+'), e.only.phrase, !!e.situational]), [
    ['Stealth (cover vs ranged)', 'shooting', 'SHADOW LEGION TZEENTCH', false], ['-1 to hit', 'fight', 'SHADOW LEGION TZEENTCH', false], ['-1 to wound if S > T', 'shooting+fight', 'SHADOW LEGION NURGLE', false]]);
  assert.deepEqual(R.parseDefensiveText('Friendly ASTRA MILITARUM units (excluding TITANIC units) have Stealth.').map(e => [e.who, e.phrase, e.except]), [['army', 'ASTRA MILITARUM', 'TITANIC']]);
  // a rule to use: "At the start of any phase, you can select one of the following ...: • This model has 3+ InSv."
  assert.deepEqual(defSum('At the start of any phase, you can select one of the following to take effect until the end of the phase:\n• This model’s Watcher’s Axe weapon has +3 A.\n• This model has 3+ InSv.'), ['3+ invulnerable save | sf | self | model | sit']);
  // characteristics of the model
  assert.deepEqual(R.parseDefensiveText('ADEPTUS ASTARTES model only. This model has:\n• 2+ Sv.\n• Feel No Pain 5+.').map(e => e.apply), [{ Sv: 2 }, { fnp: 5 }]);
  assert.deepEqual(R.parseDefensiveText('Add 1 to the Toughness and Wounds characteristics of the bearer. The bearer has a 4+ invulnerable save.').map(e => e.apply), [{ W: 1 }, { T: 1 }, { InSv: 4 }]);
  // the two wordings of a Damage reduction (04.02.02): when allocated / on the attack
  assert.deepEqual(R.parseDefensiveText('Attacks allocated to this model have -1 D.')[0].apply, { dr: 1 });
  assert.deepEqual(R.parseDefensiveText('Attacks that target this unit have -1 D.')[0].apply, { drAtk: 1 });
});

test('offensive: each sentence and bullet has its own subject, phase and conditions', () => {
  assert.deepEqual(offSum('• This unit’s ranged attacks have [ASSAULT]\n• This unit’s melee attacks have [LANCE].'), ['Lance | f | unit | ']);
  assert.deepEqual(offSum('This unit’s ranged attacks have:\n• [Ignores Cover].\n• If this unit is riled up, [Sustained Hits 1].'), ['Ignores Cover | s | unit | ', 'Sustained Hits 1 | s | unit | situational']);
  assert.deepEqual(offSum('This unit’s ranged attacks that:\n• target a VEHICLE unit have +1 S and +1 D.\n• target a FORTIFICATION unit have +2 S and +2 D.'), ['+1 S, +1 D | s | unit | vs VEHICLE', '+2 S, +2 D | s | unit | vs FORTIFICATION']);
  assert.deepEqual(offSum('This unit’s attacks that target a unit:\n• Below starting strength, have +1 to hit rolls.\n• Or: at or below half-strength have +1 to hit rolls and wound rolls.'), ['+1 to hit | sf | unit | situational', 'or +1 to hit, +1 to wound | sf | unit | target below half']);
  // one model's rule (19.04): "weapons equipped by the bearer", "each time the bearer makes an attack"
  assert.deepEqual(offSum('Add 1 to the Damage characteristic of melee weapons equipped by the bearer. Each time the bearer makes a melee attack, you can re-roll the Hit roll.'), ['+1 D, Re-roll hits | f | model | ']);
  assert.deepEqual(offSum('Improve the Attacks characteristic of melee weapons equipped by the bearer by 2, and each time the bearer makes a melee attack, add 1 to the Hit roll.'), ['+2 A, +1 to hit | f | model | ']);
  assert.deepEqual(offSum('Ranged weapons equipped by models in the bearer’s unit have the [IGNORES COVER] ability, and enemy units that are set up on the battlefield as Reinforcements cannot be set up within 12" horizontally of the bearer.'), ['Ignores Cover | s | unit | ']);
  // other units' attacks are not this unit's rule
  assert.equal(offSum('IMPERIAL KNIGHTS model only. At the start of your Shooting phase, select one other IMPERIAL KNIGHTS model from your army that is within 12" of and visible to the bearer. Until the end of the phase, ranged weapons equipped by that selected model have the [ignores cover] ability.'), null);
});

test('offensive: conditions of the printed wording - target keywords, Toughness, the turn, the unit led', () => {
  assert.deepEqual(offSum('In your Shooting phase, this unit’s ranged attacks that target a MONSTER/VEHICLE unit have +1 to wound rolls.'), ['+1 to wound | s | unit | vs MONSTER/VEHICLE']);
  assert.deepEqual(offSum('Each time a model in this unit makes a melee attack that targets a unit (excluding MONSTERS and VEHICLES), improve the Armour Penetration characteristic of that attack by 1.'), ['+1 AP | f | unit | not vs MONSTERS/VEHICLES']);
  const fe = R.parseOffensive('Each time a model in this unit makes a melee attack that targets a unit (excluding MONSTERS and VEHICLES), improve the Armour Penetration characteristic of that attack by 1.');
  assert.equal(R.conditionsMet(fe.conds, { targetKeywords: ['VEHICLE'] }), false);
  assert.equal(R.conditionsMet(fe.conds, { targetKeywords: ['INFANTRY'] }), true);
  assert.deepEqual(offSum('Each time this model makes an attack that targets a CHARACTER, MONSTER or WALKER unit, you can re-roll the Hit roll and you can re-roll the Wound roll.'), ['Re-roll hits, Re-roll wounds | sf | model | vs CHARACTER/MONSTER/WALKER']);
  assert.deepEqual(offSum('Each time this model makes a ranged attack that targets a unit that cannot FLY, add 1 to the Hit roll.'), ['+1 to hit | s | model | not vs FLY']);
  // the target's Toughness
  const sp = R.parseOffensive('This unit’s attacks that target a unit that has no models with a T of 7+ have +1 to hit rolls.');
  assert.equal(R.conditionsMet(sp.conds, { targetTMax: 6 }), true);
  assert.equal(R.conditionsMet(sp.conds, { targetTMax: 7 }), false);
  assert.equal(R.conditionsMet(sp.conds, {}), false);
  const st = R.parseOffensive('This unit’s melee attacks that target a unit with a T greater than this unit’s T have +1 to wound rolls.');
  assert.equal(R.conditionsMet(st.conds, { targetT: 8, attackerT: 7 }), true);
  assert.equal(R.conditionsMet(st.conds, { targetT: 7, attackerT: 7 }), false);
  // the turn
  assert.deepEqual(offSum('In a turn this unit was set up on the battlefield:\n• This unit’s attacks have +1 AP.\n• This unit’s melee attacks have [LANCE].'), ['+1 AP | sf | unit | arrived this turn', 'Lance | f | unit | arrived this turn']);
  assert.deepEqual(offSum('Each time this model makes a melee attack, if it made a Charge move this turn, a successful unmodified Hit roll of 4+ scores a Critical Hit.'), ['Crit hits 4+ | f | model | charged']);
  // a positional or designated target: switched on by hand
  for (const t of ['This unit’s attacks that target an enemy unit more than 6" from any other enemy units have +1 to wound rolls.',
    'This model’s attacks that target an enemy unit engaged with a friendly Space Wolves Vehicle can re-roll wound rolls.',
    'In your Shooting phase, when this unit is selected to shoot, you can select one visible enemy unit. This unit’s ranged attacks that target that unit have [Devastating Wounds].',
    'Each time a model in this unit makes an attack that targets their Spotted unit, improve the Ballistic Skill characteristic of that attack by 1 and that attack has the [IGNORES COVER] ability.']) {
    assert.ok(offSum(t).every(x => / situational$/.test(x)), t);
  }
  // the unit it leads, and the next sentence about "that unit"
  assert.deepEqual(offSum('While this model is leading a unit, weapons equipped by models in that unit have the [LETHAL HITS] ability. In addition, each time a model in that unit makes an attack, a Critical Hit is scored on an unmodified Hit roll of 5+, instead of only a 6.'), ['Lethal Hits, Crit hits 5+ | sf | unit | while leading']);
  // an aura is for the units it names (this one too, when it has the keywords)
  const au = R.parseOffensive('While a friendly NECRONS unit (excluding Monster units) is within 6" of this model, each time a model in that unit makes an attack, re-roll a Hit roll of 1.');
  assert.deepEqual([au.conds.selfAny, au.conds.selfNotKw], [['NECRONS'], ['MONSTER']]);
  assert.equal(R.conditionsMet(au.conds, { attackerKeywords: ['NECRONS', 'INFANTRY'] }), true);
  assert.equal(R.conditionsMet(au.conds, { attackerKeywords: ['NECRONS', 'MONSTER'] }), false);
  assert.equal(R.conditionsMet(au.conds, { attackerKeywords: ['ORKS'] }), false);
});

test('offensive: named weapons, a choice of abilities, rules that are used', () => {
  assert.deepEqual(offSum('In a turn this unit remained stationary, this unit’s Cerberus Neutron Pulse Array ranged attacks have [LETHAL HITS].'), ['Lethal Hits | s | weapon:cerberus neutron pulse array | stationary']);
  assert.deepEqual(offSum('Each time this model makes an attack with a radium jezzail that targets an INFANTRY unit, you can re-roll the wound roll. Each time this model makes an attack with a Skatros transuranic arquebus that targets a MONSTER or VEHICLE unit, you can re-roll the Wound roll.'),
    ['Re-roll wounds | sf | weapon:radium jezzail | vs INFANTRY', 'Re-roll wounds | sf | weapon:skatros transuranic arquebus | vs MONSTER/VEHICLE']);
  // a rule for the weapons with one ability ([PSYCHIC]) cannot be given to those alone: not read (shown as text)
  assert.equal(offSum('Asuryani Psyker model only. Add 1 to the Damage characteristic of ranged Psychic weapons equipped by the bearer.'), null);
  // whose rule, from the lead-in: "Friendly X units' (excluding Y units) ranged attacks can:", "... have the following ability:"
  const ia = R.parseOffensive('Friendly ADEPTUS ASTARTES VEHICLE units’ (excluding WALKER units) ranged attacks can:\n• Re-roll one hit roll.\n• Re-roll one wound roll.');
  assert.deepEqual([ia.conds.selfAny, ia.conds.selfNotKw, ia.conds.unknown], [['ADEPTUS ASTARTES VEHICLE'], ['WALKER'], false]);
  const dd = R.parseOffensive('While a friendly ADEPTUS ASTARTES unit is on your defensive line, that unit has the following ability:\nDauntless: Each time a model in this unit makes an attack, that attack has the [SUSTAINED HITS 1] ability.');
  assert.equal(dd.conds.unknown, true, 'a positional condition in the lead-in of a granted ability');
  const wh = R.parseOffensive('Friendly Anathema Psykana units have the following ability:\nWitch Hunters: This unit’s attacks that target a PSYKER unit have +1 to wound rolls.');
  assert.deepEqual([wh.conds.selfAny, wh.conds.targetKw, wh.conds.unknown], [['ANATHEMA PSYKANA'], ['PSYKER'], false]);
  // one of them, not both
  assert.deepEqual(offSum('Select either the [LETHAL HITS] or [SUSTAINED HITS 1] ability. Until the end of the phase, weapons equipped by models in your unit have the selected ability.'), ['Lethal Hits | sf | unit | situational', 'or Sustained Hits 1 | sf | unit | situational']);
  // "you can spend 3YP. If you do, ...": the first sentence stands, the rest is used
  assert.deepEqual(offSum('LEAGUES OF VOTANN model only. Each time a model in the bearer’s unit makes an attack, re-roll a Hit roll of 1. Each time the bearer’s unit is selected to shoot or fight, you can spend 3YP. If you do, until the end of the phase, each time a model in that unit makes an attack, that attack has the [SUSTAINED HITS 1] ability.'),
    ['Re-roll hit 1s | sf | unit | ', 'Sustained Hits 1 | sf | unit | situational']);
  // a list to choose from at the start of the battle: every entry is one to switch on
  assert.ok(offSum('At the start of the first battle round, select one of the following Hyper-adaptations to be active for TYRANIDS units from your army until the end of the battle:\nSwarming Instincts\nEach time a TYRANIDS model from your army makes an attack that targets an INFANTRY or SWARM unit, that attack has the [SUSTAINED HITS 1] ability.\nHyper-aggression\nEach time a TYRANIDS model from your army makes an attack that targets a MONSTER or VEHICLE unit, that attack has the [LETHAL HITS] ability.').every(x => /situational/.test(x)));
  assert.deepEqual(offSum('Each time this model makes an attack with its D-cannon, re-roll a Damage roll of 1.'), ['Re-roll damage 1s | sf | weapon:d-cannon | ']);
});

test('mortal wounds: never a rule that is on of its own accord; a unit that harms itself is no source', () => {
  // the unit's own cost is not damage on the target
  assert.equal(R.parseOffensive('Your unit suffers D3 mortal wounds. Then select one augmentation (see Experimental Augmentations).'), null);
  assert.equal(R.parseMortal('Each one that does must first take a Leadership test; if that test is failed, that unit suffers D3 mortal wounds.'), null);
  // an enemy named: read, and always one to switch on
  const ts = R.parseOffensive('Select one enemy unit within Engagement Range of your unit. Roll six D6: for each 4+, that enemy unit suffers 1 mortal wound.');
  assert.equal(ts.effects[0].apply.mortals[0].dice, 6);
  assert.equal(ts.conds.unknown, true);
  const auto = R.parseOffensive('The target suffers D3 mortal wounds.');
  assert.equal(auto.conds.unknown, true);
});

test('the parser stays fast on every printed text (no regular expression blows up)', async () => {
  const { ABILITIES_11E_TEXTS } = await import(new URL('../public/calc/abilities-11e.mjs', import.meta.url).href);
  const texts = [...ABILITIES_11E_TEXTS, ...STRATAGEMS.map(s => s.effect ?? ''), ...STRATAGEMS.map(s => s.when ?? '')];
  const t0 = performance.now();
  let worst = 0;
  for (const t of texts) { const a = performance.now(); R.parseOffensive(t); R.parseDefensiveText(t); R.parseConditions(t); worst = Math.max(worst, performance.now() - a); }
  assert.ok(texts.length > 2500, `${texts.length} texts`);
  assert.ok(worst < 250, `slowest text ${worst.toFixed(0)} ms`);
  assert.ok(performance.now() - t0 < 20000, `all texts ${(performance.now() - t0).toFixed(0)} ms`);
});

test('abilities are granted where the text gives them, with their own keyword limit; one value per characteristic', () => {
  // "(excluding [DEVASTATING WOUNDS] attacks)" names the ability, it does not grant it; [ANTI-...] on a unit's attacks is
  // not read (the rule says so: partial)
  assert.equal(R.parseOffensive('Until the end of the phase, ranged attacks made by models in your unit (excluding [DEVASTATING WOUNDS] attacks) have the [ANTI-INFANTRY 4+] ability.'), null);
  const sg = R.parseOffensive('This model’s ranged attacks have:\n• [Anti-Infantry 4+].\n• [Devastating Wounds].');
  assert.deepEqual([sg.effects.map(e => e.label), sg.partial], [['Devastating Wounds'], true]);
  // a keyword limit belongs to its ability: the +1 to hit is for every target
  assert.deepEqual(offSum('This unit’s melee attacks have +1 to hit rolls and [Lethal Hits: VEHICLE].'), ['+1 to hit | f | unit | ', 'Lethal Hits | f | unit | vs VEHICLE']);
  assert.deepEqual(offSum('This unit’s attacks have [Lethal Hits: non-MONSTER/VEHICLE].'), ['Lethal Hits | sf | unit | not vs MONSTER/VEHICLE']);
  // "add 2 ... . If ..., add 3 ... instead": never +5
  const two = R.parseOffensive('Add 2 to the Strength characteristic of melee weapons equipped by the bearer, or add 3 to the Strength characteristic of those weapons instead if the bearer made a Charge move this turn.');
  assert.deepEqual(two.effects.map(e => e.apply), [{ strengthMod: 2 }]);
  // the roll needed to hit is not a critical hit
  assert.equal(R.parseOffensive('Until the end of the phase, each time a model in your unit makes a ranged attack, an unmodified Hit roll of 5+ is required to score a hit.'), null);
  // "In your Shooting phase or the Fight phase": both
  assert.deepEqual(offSum('In your Shooting phase or the Fight phase, this unit’s attacks have +1 to wound rolls.'), ['+1 to wound | sf | unit | ']);
  // U+2010 hyphen
  assert.deepEqual(defSum('Melee attacks that target this unit have ‐1 to hit rolls.'), ['-1 to hit | f | self']);
});

test('stratagems: who can use one ("One X or Y unit", comma lists), and which protect their unit', () => {
  const st = (target, when = 'Your Shooting phase.') => ({ when, target, effect: '' });
  assert.equal(R.stratagemEligible(st('One Dire Avengers or Guardians unit from your army that has not been selected to shoot this phase.'), ['AELDARI', 'GUARDIANS', 'INFANTRY']), true);
  assert.equal(R.stratagemEligible(st('One Dire Avengers or Guardians unit from your army.'), ['AELDARI', 'WRAITHGUARD']), false);
  assert.equal(R.stratagemEligible(st('One IMMORTALS, DEATHMARKS or LYCHGUARD unit from your army.'), ['NECRONS', 'NECRON WARRIORS']), false);
  assert.equal(R.stratagemEligible(st('One IMMORTALS, DEATHMARKS or LYCHGUARD unit from your army.'), ['NECRONS', 'LYCHGUARD']), true);
  assert.equal(R.stratagemEligible({ when: 'Fight phase, when a friendly ADEPTUS CUSTODES INFANTRY unit (excluding CHARACTER units) is selected to fight.', target: 'That unit.', effect: '' }, ['ADEPTUS CUSTODES', 'INFANTRY']), true);
  assert.equal(R.stratagemEligible({ when: 'Fight phase, when a friendly ADEPTUS CUSTODES INFANTRY unit (excluding CHARACTER units) is selected to fight.', target: 'That unit.', effect: '' }, ['ADEPTUS CUSTODES', 'INFANTRY', 'CHARACTER']), false);
  // a stratagem that protects its unit is a rule of the target
  assert.equal(R.stratagemRole({ when: 'Your opponent’s Shooting phase.', target: 'One NECRONS unit from your army.', effect: 'Until the end of the phase, models in your unit have a 4+ invulnerable save.' }), 'defend');
  assert.equal(R.stratagemRole({ when: 'Any phase.', target: 'One unit from your army.', effect: 'Until the end of the phase, models in your unit have the Feel No Pain 5+ ability.' }), 'defend');
  assert.equal(R.stratagemRole({ when: 'Your Shooting phase.', target: 'One unit from your army.', effect: 'Until the end of the phase, ranged weapons equipped by models in your unit have the [LETHAL HITS] ability.' }), 'attack');
  // the printed RESTRICTIONS are kept
  const ib = STRATAGEMS.find(s => s.name === 'INSANE BRAVERY' && s.detachment === 'Core');
  assert.equal(ib.restrictions, 'You cannot use this stratagem more than once per battle.');
  assert.match(STRATAGEMS.find(s => s.name === 'RAPID INGRESS' && s.detachment === 'Core').restrictions, /first battle round/);
  assert.ok(STRATAGEMS.filter(s => s.restrictions).length >= 80);
});

test('detachment rules as printed: lists to choose from, paragraphs that stand alone, leaders, models named', () => {
  // a rule for the units named, with no condition of its own
  assert.deepEqual(offSum('When a friendly Adeptus Custodes unit is selected to attack, that unit’s attacks can:\n• Re-roll one hit roll.\n• Re-roll one wound roll.'), ['Re-roll one hit, Re-roll one wound | sf | unit | ']);
  // "select one of the following abilities": one of them
  assert.deepEqual(offSum('Each time an Aspect Warriors or Avatar of Khaine unit from your army is selected to shoot or fight, select one of the following abilities for it to gain until the end of the phase:\n• Each time a model in this unit makes an attack, re-roll a Hit roll of 1.\n• Each time a model in this unit makes an attack, re-roll a Wound roll of 1.'),
    ['Re-roll hit 1s | sf | unit | situational', 'or Re-roll wound 1s | sf | unit | situational']);
  assert.deepEqual(offSum('Each time an Emperor’s Children unit from your army is selected to fight, if it made a Charge move this turn, select one of the abilities below. While resolving those attacks, melee weapons equipped by models in that unit have that ability:\n• [LETHAL HITS]\n• [SUSTAINED HITS 1]'),
    ['Lethal Hits | f | unit | situational', 'or Sustained Hits 1 | f | unit | situational']);
  // "while a NECRONS CHARACTER model is leading this unit": on with such a leader attached
  const cp = R.parseOffensive('While a Necrons Character model is leading this unit, each time a model in this unit makes an attack, add 1 to the Hit roll.');
  assert.equal(R.conditionsMet(cp.conds, { leaders: [['NECRONS', 'CHARACTER', 'INFANTRY']] }), true);
  assert.equal(R.conditionsMet(cp.conds, { leaders: [] }), false);
  assert.equal(R.conditionsMet(cp.conds, {}), false);
  // a test in the first paragraph does not make the next paragraphs' rules ones to switch on
  const tm = R.parseOffensive('In the Battle-shock step of your opponent’s Command phase, if an enemy unit that is below its Starting Strength is within 12" of one or more HERETIC ASTARTES units from your army, that enemy unit must take a Battle-shock test, subtracting 1 from the result.\nEach time a HERETIC ASTARTES model from your army makes an attack that targets a unit that is Below Half-strength, add 1 to the Hit roll.\nEach time a HERETIC ASTARTES model from your army makes an attack that targets a Battle-shocked unit, add 1 to the Wound roll.');
  assert.deepEqual([tm, ...tm.more].map(r => [r.effects[0].label, R.describeConditions(r.conds), r.conds.selfAny]), [['+1 to hit', 'target below half', ['HERETIC ASTARTES']], ['+1 to wound', 'target battle-shocked', ['HERETIC ASTARTES']]]);
  // "such a unit": the units named in the sentence before
  const hf = R.parseOffensive('Add 1 to Charge rolls made for ABERRANTS, BIOPHAGUS and PURESTRAIN GENESTEALERS units from your army. In addition, each time such a unit is selected to fight, if it made a Charge move this turn, until the end of the phase, add 1 to the Attacks characteristic of melee weapons equipped by models in that unit.');
  assert.deepEqual([hf.effects[0].label, hf.conds.charged, hf.conds.unknown, hf.conds.selfAny], ['+1 A', true, false, ['ABERRANTS', 'BIOPHAGUS', 'PURESTRAIN GENESTEALERS']]);
  // a misprint ("Hit roll of l"), a generic "with a weapon", an ability of some weapons only
  assert.deepEqual(R.parseOffensive('Each time a SKITARII model from your army makes an attack, re-roll a Hit roll of l.').effects.map(e => e.apply), [{ rerollHits: 'ones' }]);
  assert.equal(R.parseOffensive('Each time a Leagues of Votann model from your army makes an attack with a weapon that targets the closest eligible target, re-roll a Wound roll of 1.').scope, 'unit');
  assert.equal(R.parseOffensive('Add 1 to the Attacks characteristic of Rapid Fire weapons equipped by models in this unit.'), null);
  // defence: "TECH-PRIEST models" (not the unit they lead); a rule that names "that unit" with S > T
  assert.deepEqual(R.parseDefensiveText('Friendly TECH-PRIEST models have:\n• 4+ InSv.\n• Feel No Pain 5+.').map(e => [e.label, e.who, e.phrase, !!e.models]), [['4+ invulnerable save', 'army', 'TECH-PRIEST', true], ['Feel No Pain 5+', 'army', 'TECH-PRIEST', true]]);
  assert.deepEqual(R.parseDefensiveText('While a friendly Adeptus Custodes unit (excluding Monster/Vehicle units) is within range of an objective, melee attacks that target that unit with a S greater than that unit’s T have -1 to wound rolls.').map(e => [e.label, e.phases, e.phrase, e.except, !!e.situational]),
    [['-1 to wound if S > T', ['fight'], 'Adeptus Custodes', 'Monster/Vehicle', true]]);
  // an example's number is no characteristic of the unit
  assert.deepEqual(R.parseDefensiveText('At the end of your Command phase, each unit with this ability heals D3 wounds. For example, a model with a Wounds characteristic of 3 that has lost 2 wounds regains them.'), []);
});
