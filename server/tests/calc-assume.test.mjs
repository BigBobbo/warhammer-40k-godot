// The "Assume" setting (1.215.0): what the default matchups (grid, threats, the Board's odds) take as on.
// 'always' - the rules that always hold (as before); 'abilities' - every ability as if its situation holds;
// 'max' - also the abilities used or named in play, and the attacker's best stratagem (worker: assume.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const A = await import(new URL('../public/calc/adapter.mjs', import.meta.url).href);
const R = await import(new URL('../public/calc/rules.mjs', import.meta.url).href);
const { pickAssumed } = await import(new URL('../public/calc/assume.mjs', import.meta.url).href);
const fixture = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

const IH = `IH (2,000 Points)

Space Marines
Iron Hands
Strike Force (2,000 Points)
Gladius Task Force

CHARACTERS

Captain (80 Points)
• Warlord
• 1x Master-crafted Heavy Bolt Rifle

BATTLELINE

Intercessor Squad (80 Points)
• 1x Intercessor Sergeant
  ◦ 1x Bolt Pistol
  ◦ 1x Bolt Rifle
• 4x Intercessor
  ◦ 4x Bolt Pistol
  ◦ 4x Bolt Rifle

OTHER DATASHEETS

Ballistus Dreadnought (140 Points)
• 1x Armoured Feet
• 1x Ballistus Lascannon
• 1x Ballistus Missile Launcher
`;

const c = (o = {}) => ({ targetKw: [], targetNotKw: [], selfKw: [], selfAny: [], unknown: false, ...o });

test('conditionsMet: a situation holds under "abilities", a rule used in play only under "max", facts never', () => {
  const base = { phase: 'shooting', targetKeywords: ['INFANTRY'], attackerKeywords: ['INFANTRY'] };
  for (const k of ['charged', 'stationary', 'onObjective', 'targetShocked', 'targetBelowHalf', 'selfBelowHalf', 'selfBelowStart', 'ingress']) {
    assert.equal(R.conditionsMet(c({ [k]: true }), base), false, `${k}: not without the situation`);
    assert.equal(R.conditionsMet(c({ [k]: true }), { ...base, assume: 'abilities', assumeSit: true }), true, `${k}: assumed where the situation is not known`);
    assert.equal(R.conditionsMet(c({ [k]: true }), { ...base, assume: 'max' }), false, `${k}: set up by hand, the chips decide`);
    assert.equal(R.conditionsMet(c({ [k]: true }), { ...base, [k]: true, assume: 'max' }), true, `${k}: chip on`);
  }
  assert.equal(R.conditionsMet(c({ within: 12 }), base), false, 'within 12": the distance is not known');
  assert.equal(R.conditionsMet(c({ within: 12 }), { ...base, assume: 'abilities' }), true, 'no distance known: in range assumed');
  assert.equal(R.conditionsMet(c({ within: 12 }), { ...base, distance: 20, assume: 'max' }), false, 'a known distance decides');
  // once per battle / a target named in play: only "max"
  assert.equal(R.conditionsMet(c({ unknown: true }), { ...base, assume: 'abilities' }), false);
  assert.equal(R.conditionsMet(c({ unknown: true }), { ...base, assume: 'max' }), true);
  // a rule the calculator cannot give to the right weapons: never
  assert.equal(R.conditionsMet(c({ unknown: true, unread: true }), { ...base, assume: 'max' }), false);
  // keywords are facts
  assert.equal(R.conditionsMet(c({ targetKw: ['VEHICLE'] }), { ...base, assume: 'max' }), false, 'not a VEHICLE target');
  assert.equal(R.conditionsMet(c({ targetKw: ['VEHICLE'] }), { ...base, targetKeywords: ['VEHICLE'], assume: 'max' }), true);
  assert.equal(R.conditionsMet(c({ leading: true }), { ...base, assume: 'max' }), false, 'leading a unit is a fact');
  assert.deepEqual(R.ASSUME_LEVELS, ['always', 'abilities', 'max']);
});

test('the parser marks weapon-specific wording it cannot give to those weapons (never assumed)', () => {
  const p = R.parseOffensive('Lightning Claws weapons have [Lethal Hits].');
  if (p) assert.equal(p.conds.unread, true);
});

test('attackerRuleOn: Iron Hands units - always-on, abilities, max; stratagems never on of their own accord; untaken wargear never', () => {
  const a = A.importArmy(IH);
  const unit = (re) => a.units.find(u => re.test(u.name));
  const on = (cu, phase, assume) => {
    const { rules } = A.attackerRules(cu, a);
    return rules.filter(r => r.phases.includes(phase) && A.attackerRuleOn(r, undefined, { phase, targetKeywords: ['INFANTRY'], attackerKeywords: cu.keywords, leaders: [], assume }))
      .map(r => r.source);
  };
  const dread = unit(/Ballistus/), cap = unit(/^Captain/), int = unit(/Intercessor/);
  // Ballistus Strike: within 24" - the grid knows no distance
  assert.ok(!on(dread, 'shooting', null).includes('Ballistus Strike'));
  assert.ok(on(dread, 'shooting', 'abilities').includes('Ballistus Strike'));
  // Finest Hour (once per battle): only "max"
  assert.ok(!on(cap, 'fight', 'abilities').includes('Finest Hour'));
  assert.ok(on(cap, 'fight', 'max').includes('Finest Hour'));
  // Bolter Discipline ("if any of the following apply"): "max"
  assert.ok(on(int, 'shooting', 'max').includes('Bolter Discipline'));
  // stratagems: never by attackerRuleOn (the worker picks the best one)
  for (const cu of [dread, cap, int]) for (const ph of ['shooting', 'fight']) assert.ok(!A.attackerRules(cu, a).rules.some(r => r.kind === 'stratagem' && A.attackerRuleOn(r, undefined, { phase: ph, assume: 'max', targetKeywords: [], attackerKeywords: cu.keywords })));
  // a rule switched off by hand stays off
  const fh = A.attackerRules(cap, a).rules.find(r => r.source === 'Finest Hour');
  assert.equal(A.attackerRuleOn(fh, false, { phase: 'fight', assume: 'max', targetKeywords: [], attackerKeywords: cap.keywords }), false);
  // wargear the list does not take / a rule for the bearer alone: never assumed
  const fake = { kind: 'ability', conds: c({ unknown: true }), phases: ['shooting'] };
  assert.equal(A.attackerRuleOn({ ...fake, notCarried: true }, undefined, { assume: 'max' }), false);
  assert.equal(A.attackerRuleOn({ ...fake, bearerOnly: true }, undefined, { assume: 'max' }), false);
  assert.equal(A.attackerRuleOn(fake, undefined, { assume: 'max' }), true);
});

test('pickAssumed: the stratagem that removes most wounds is kept; none when none adds anything', () => {
  const a = A.importArmy(IH), orks = A.importArmy(fixture('gw-orks-1000.txt'));
  const int = a.units.find(u => /Intercessor/.test(u.name));
  const tgt = orks.units.find(u => /Boyz/.test(u.name)) ?? orks.units[0];
  const profile = A.defenderProfile(tgt, orks);
  const defender = A.buildDefender(profile, new Set(profile.rules.filter(r => r.auto).map(r => r.id)), 'shooting', {}, {});
  const { rules } = A.attackerRules(int, a);
  const rows = A.attackerRows(int, 'shooting', null);
  const inPhase = rules.filter(r => r.phases.includes('shooting'));
  const on = new Set(inPhase.filter(r => A.attackerRuleOn(r, undefined, { phase: 'shooting', targetKeywords: tgt.keywords, attackerKeywords: int.keywords, leaders: [], assume: 'abilities' })).map(r => r.id));
  const build = (ids) => A.buildAttacker(int, rows, {}, inPhase, ids, 'shooting');
  const strats = inPhase.filter(r => r.kind === 'stratagem');
  assert.ok(strats.length >= 2, `stratagems to try: ${strats.map(r => r.source).join(', ')}`);
  const sc = { phase: 'shooting', attackers: [build(on)], defender, seed: 99,
    alts: strats.map(r => ({ strat: { id: r.id, name: r.source, cp: r.cp ?? 1, label: r.label }, attackers: [build(new Set([...on, r.id]))] })) };
  const { sc: picked, strat } = pickAssumed(sc, 2000);
  assert.ok(strat, 'a stratagem is assumed');
  assert.ok(!('alts' in picked), 'the scenario run has no alternatives left');
  console.log(`  Intercessors at ${tgt.name}: assumed ${strat.name} (${strat.label})`);
  // a useless "stratagem" (the attack as it is): none assumed
  const none = pickAssumed({ ...sc, alts: [{ strat: { id: 'x', name: 'Nothing', cp: 1 }, attackers: [build(on)] }] }, 2000);
  assert.equal(none.strat, null);
  // no alternatives: the scenario as given
  const plain = { phase: 'shooting', attackers: [build(on)], defender, seed: 1 };
  assert.equal(pickAssumed(plain).sc, plain);
});

test('wiring: the grid, threats, Board odds and stratagem hints follow the setting (app.js)', () => {
  const app = readFileSync(new URL('../public/calc/app.js', import.meta.url), 'utf8');
  const worker = readFileSync(new URL('../public/calc/worker.mjs', import.meta.url), 'utf8');
  assert.match(app, /assume: \{ me: 'abilities', opp: 'max' \}/, 'defaults: yours abilities, theirs + best stratagem');
  assert.match(app, /const sig = `\$\{listsSignature\(\)\}\|\$\{state\.side\}\|\$\{state\.phase\}\|\$\{assumeSig\(\)\}`/, 'grid re-run on a change');
  assert.match(app, /defs, assumeSig\(\)\]\)/, 'Board odds re-run on a change');
  assert.match(app, /withAssumeCap\('abilities', \(\) => scenarioVs\(A, ac, tinfo, j\.phase\)\)/, 'stratagem odds: no auto pick in the base');
  assert.match(app, /if \(overwatch\) delete overwatch\.alts;/, 'no other stratagem with Fire Overwatch');
  assert.match(worker, /pickAssumed\(item\.scenario/);
  assert.match(worker, /pickAssumed\(scenario, 2000\)/);
});

// ---- Medusa's Wrath (Iron Hands, 1.216.0): the Chapter's detachments have their printed rules (the export lists them
// under Space Marines, the app under the Chapter), and Armoured Wrath / Methodical Brutality are read by hand
const MW = IH.replace('Gladius Task Force', "Medusa's Wrath");
test("Medusa's Wrath: Armoured Wrath as printed, read as one re-roll (all three with Feirros); Methodical Brutality +1 to wound for vehicles", () => {
  const a = A.importArmy(MW);
  const det = A.detachmentRules(a);
  assert.deepEqual(det.map(d => d.name), ["Armoured Wrath (Medusa's Wrath)"]);
  // the hand reading is for this wording: a new printing fails here, to be read again
  assert.match(det[0].text, /^Each time a friendly ADEPTUS ASTARTES unit is selected to shoot or selected to fight apply one of the following when resolving those attacks:\n• If that unit is within 6" of a friendly Cannok Var\/Iron Father Feirros unit you can:\n• Re-roll one hit roll\.\n• Re-roll one wound roll\.\n• Re-roll one damage roll\.\n• Otherwise you can:\n• Re-roll one hit roll\.\n• Or: Re-roll one wound roll\.\n• Or: Re-roll one damage roll\.$/);
  assert.ok(A.armyStratagems(a).some(s => s.name === 'METHODICAL BRUTALITY' && /SUSTAINED HITS 1\][\s\S]*VEHICLE unit, have \+1 to wound rolls/.test(s.effect)));
  const int = a.units.find(u => /Intercessor/.test(u.name)), dread = a.units.find(u => /Ballistus/.test(u.name));
  const onWith = (cu, assume) => {
    const { rules } = A.attackerRules(cu, a);
    const aw = rules.filter(r => r.kind === 'detachment' && r.phases.includes('shooting'));
    const on = aw.filter(r => A.attackerRuleOn(r, undefined, { phase: 'shooting', targetKeywords: ['INFANTRY'], attackerKeywords: cu.keywords, leaders: [], assume }));
    // a choice: the highest option on wins (app.js rulesFor)
    return on.reduce((x, r) => ((r.option ?? 1) > (x?.option ?? 0) ? r : x), null)?.apply;
  };
  assert.deepEqual(onWith(int, null), { rerollOneHit: true }, 'on its own: re-roll one hit');
  assert.deepEqual(onWith(int, 'max'), { rerollOneHit: true, rerollOneWound: true, rerollOneDamage: true }, '+ Stratagem: Feirros assumed near');
  const ms = A.attackerRules(dread, a).rules.find(r => r.source === 'METHODICAL BRUTALITY (1CP)');
  assert.deepEqual(ms.apply, { sustained: 1, woundMod: 1 }, 'a VEHICLE: +1 to wound too');
  assert.deepEqual(A.attackerRules(int, a).rules.find(r => r.source === 'METHODICAL BRUTALITY (1CP)').apply, { sustained: 1 });
});

test('Iron Father Feirros: his own unit is within 6" of him - all three re-rolls, nothing assumed', () => {
  const a = A.importArmy(MW.replace('CHARACTERS\n', 'CHARACTERS\n\nIron Father Feirros (85 Points)\n• 1x Bolt Pistol\n• 1x Gorgon\'s Wrath\n• 1x Harrowhand\n• 1x Medusan Manipuli\n'));
  const f = a.units.find(u => /Feirros/.test(u.name));
  const opt4 = A.attackerRules(f, a).rules.find(r => r.kind === 'detachment' && r.option === 4);
  assert.match(opt4.label, /Feirros \/ Cannok Var is in this unit/);
  assert.equal(A.attackerRuleOn(opt4, undefined, { phase: 'fight', targetKeywords: [], attackerKeywords: f.keywords, leaders: [] }), true);
});

test('the other Chapters\' detachments have their printed rules too (Blood Angels, Dark Angels, Space Wolves)', async () => {
  const { DETACHMENTS_11E, ABILITIES_11E_TEXTS } = await import(new URL('../public/calc/abilities-11e.mjs', import.meta.url).href);
  for (const k of ['iron-hands::medusas-wrath', 'blood-angels::angelic-inheritors', 'dark-angels::inner-circle-task-force', 'space-wolves::saga-of-the-beastslayer', 'iron-hands::gladius-task-force']) {
    assert.ok(DETACHMENTS_11E[k]?.r?.length, k);
    assert.ok(DETACHMENTS_11E[k].r.every(([, i]) => (ABILITIES_11E_TEXTS[i] ?? '').length > 20), k);
  }
});

// ---- Ancient Fury (1.217.0): a Command-phase stratagem that lasts is an attack stratagem in Shooting and Fight
test('Ancient Fury: +1 to hit for a DREADNOUGHT, in Shooting and Fight; lasting Command-phase stratagems are attack stratagems', () => {
  const a = A.importArmy(IH.replace('Gladius Task Force', "Medusa's Wrath"));
  const af = A.armyStratagems(a).find(s => s.name === 'ANCIENT FURY');
  assert.match(af.effect, /^Until the start of your next Command phase, your unit has:[\s\S]*• \+1 to hit rolls\.$/, 'the hand reading is for this wording');
  assert.equal(af.phase, 'Command phase');
  const dread = a.units.find(u => /Ballistus/.test(u.name)), int = a.units.find(u => /Intercessor/.test(u.name));
  const r = A.attackerRules(dread, a).rules.find(x => x.source === 'ANCIENT FURY (1CP)');
  assert.deepEqual([r.apply, r.phases, r.partial], [{ hitMod: 1 }, ['shooting', 'fight'], true]);
  assert.equal(A.attackerRules(int, a).rules.some(x => x.source === 'ANCIENT FURY (1CP)'), false, 'DREADNOUGHT only');
  assert.deepEqual(A.attackStratPhases({ phase: 'Command phase', effect: 'Until the end of the turn, each time a model in your unit makes an attack, re-roll a Hit roll of 1.' }), ['shooting', 'fight']);
  assert.deepEqual(A.attackStratPhases({ phase: 'Command phase', effect: 'Roll one D6: on a 4+, that enemy unit suffers D3 mortal wounds.' }), [], 'an instant effect is not');
});

test('Ancient Fury on the target: +1 T for the DREADNOUGHT (both phases), not on other units', () => {
  const a = A.importArmy(IH.replace('Gladius Task Force', "Medusa's Wrath"));
  const dread = a.units.find(u => /Ballistus/.test(u.name)), int = a.units.find(u => /Intercessor/.test(u.name));
  const p = A.defenderProfile(dread, a);
  const r = p.rules.find(x => x.source === 'ANCIENT FURY (1CP)');
  assert.deepEqual([r.label, r.apply, r.phases, r.kind], ['+1 T', { T: 1 }, ['shooting', 'fight'], 'stratagem']);
  for (const ph of ['shooting', 'fight']) {
    assert.equal(A.buildDefender(p, new Set(), ph).groups[0].T, 10);
    assert.equal(A.buildDefender(p, new Set([r.id]), ph).groups[0].T, 11, ph);
  }
  assert.equal(A.defenderProfile(int, a).rules.some(x => x.source === 'ANCIENT FURY (1CP)'), false);
});
