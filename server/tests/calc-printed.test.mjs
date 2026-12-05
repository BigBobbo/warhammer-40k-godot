// The abilities as printed (public/calc/abilities-11e.mjs, tools/gen-calc-abilities.mjs) and what the calculator makes
// of them for real datasheets: who a rule covers (19.04, 22.01), what starts switched on, the printed core abilities.
//
// Run: node --test server/tests/calc-printed.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const A = await import(new URL('../public/calc/adapter.mjs', import.meta.url).href);
const dc = await import(new URL('../public/js/vendor/40kdc-data.mjs', import.meta.url).href);
const P = await import(new URL('../public/calc/abilities-11e.mjs', import.meta.url).href);
const S = await import(new URL('../public/calc/phasesheet.mjs', import.meta.url).href);

const unit = (faction, id) => dc.RAW_DATA.units.find(u => u.faction_id === faction && u.id === id);
/** A roster of the datasheets named ([id, models]); attachments { characterIndex: bodyguardIndex }. */
function units(faction, list, attachments = {}, detachments = []) {
  const roster = { faction_id: faction, detachments: detachments.map(id => ({ ref: { id } })), units: list.map(([id, n = 1]) => {
    const u = unit(faction, id);
    assert.ok(u, `${faction}::${id} is in the rules data`);
    return { ref: { id }, model_count: n, points: 100, wargear: (u.weapon_ids ?? []).map(w => ({ ref: { id: w }, count: n })) };
  }) };
  return { roster, units: A.combatUnits(roster, attachments) };
}
const defRules = (cu, army = null) => A.defenderProfile(cu, army).rules;
const rule = (rs, re) => rs.find(r => re.test(`${r.source} ${r.label}`));

test('the bundle: most datasheets carry their printed abilities, and every text index is valid', () => {
  const us = Object.entries(P.ABILITIES_11E_UNITS);
  assert.ok(us.length > 950, `${us.length} datasheets`);
  for (const [k, u] of us) for (const [name, kind, ti] of u.a) {
    assert.ok(typeof P.ABILITIES_11E_TEXTS[ti] === 'string' && name && 'uwpy'.includes(kind), `${k} ${name}`);
  }
  assert.match(P.ABILITIES_11E_ASOF, /^2026-\d\d-\d\d/);
  // a text that the rules data only had as a paraphrase of its structure
  const kk = A.abilitiesOf(units('orks', [['killa-kans', 3]]).units[0]).find(a => a.name === 'Spiteful Power Trip');
  assert.equal(kk.text, 'This unit’s attacks that target a unit that has no models with a T of 7+ have +1 to hit rolls.');
  assert.equal(kk.official, true);
});

test('printed limits: "(Once per battle, per unit)" is kept apart from the name and counts as the usage', () => {
  const cu = units('adeptus-astartes', [['terminator-squad', 5]]).units[0];
  const th = A.abilitiesOf(cu).find(a => /^Teleport Homer/.test(a.name));
  assert.deepEqual([th.name, th.limit], ['Teleport Homer', 'Once per battle, per unit']);
  assert.deepEqual(S.usageOf(th.limit), { per: 'battle', uses: 1 });
});

test('attacker: a rule that asks for the target’s Toughness follows it (Spiteful Power Trip)', () => {
  const army = units('orks', [['killa-kans', 3]]);
  const cu = army.units[0];
  const r = A.attackerRules(cu, army).rules.find(x => x.source === 'Spiteful Power Trip');
  assert.equal(r.label, '+1 to hit');
  const ctx = { attackerKeywords: cu.keywords, targetKeywords: ['INFANTRY'] };
  assert.equal(A.attackerRuleOn(r, undefined, { ...ctx, targetTMax: 5 }), true);
  assert.equal(A.attackerRuleOn(r, undefined, { ...ctx, targetTMax: 10 }), false);
  assert.equal(A.attackerRuleOn(r, undefined, ctx), false, 'Toughness not known: not on');
});

test('attacker: no ability that deals mortal wounds, is used once, or is one of a choice starts switched on', () => {
  let n = 0;
  const ALL = ['INFANTRY', 'VEHICLE', 'MONSTER', 'CHARACTER', 'PSYKER', 'FLY', 'TITANIC', 'MOUNTED', 'DAEMON'];
  for (const u of dc.RAW_DATA.units) {
    const mc = u.model_count;
    const k = Math.max(1, Number(typeof mc === 'object' ? mc?.max ?? mc?.min : mc) || 1);
    const roster = { faction_id: u.faction_id, detachments: [], units: [{ ref: { id: u.id }, model_count: k, points: 100, wargear: [] }] };
    const cu = A.combatUnits(roster)[0];
    if (!cu) continue;
    const limited = new Set(A.abilitiesOf(cu).filter(a => a.limit).map(a => a.name));
    for (const r of A.attackerRules(cu, { roster, units: [cu] }).rules) {
      if (r.kind !== 'ability') continue;
      n++;
      const on = A.attackerRuleOn(r, undefined, { attackerKeywords: cu.keywords, targetKeywords: ALL, charged: true, stationary: true, halfRange: true, targetTMax: 3, targetT: 3, attackerT: 4 });
      if (r.apply.mortals?.length) assert.equal(on, false, `${u.faction_id}::${u.id} ${r.source}: a mortal-wound source is switched on by hand`);
      if (limited.has(r.source)) assert.equal(on, false, `${u.faction_id}::${u.id} ${r.source}: a rule with a printed limit is switched on by hand`);
    }
  }
  assert.ok(n > 500, `${n} attacker rules checked`);
});

test('defender: an aura for other units is no rule of the unit that has it (Emanatus Force Field: BATTLELINE models)', () => {
  const cu = units('adeptus-mechanicus', [['onager-dunecrawler', 1]]).units[0];
  assert.ok(A.abilitiesOf(cu).some(a => /^Emanatus Force Field/.test(a.name)), 'the datasheet has the aura');
  assert.equal(rule(defRules(cu), /Emanatus/), undefined, 'not BATTLELINE: the aura does not protect the Dunecrawler');
});

test('defender: "against ranged attacks" is the Shooting phase only (Kustom Force Field)', () => {
  const cu = units('orks', [['big-mek-in-mega-armour', 1]]).units[0];
  const kff = rule(defRules(cu), /Kustom Force Field/);
  assert.ok(kff, 'the rule is read');
  assert.deepEqual([kff.label, kff.phases], ['4+ invulnerable save', ['shooting']]);
});

test('defender: a bodyguard’s rule for its leader covers the leader alone, and is none without one (Robotic Bodyguard, 19.04)', () => {
  const alone = units('adeptus-mechanicus', [['kastelan-robots', 2]]).units[0];
  assert.equal(rule(defRules(alone), /Robotic Bodyguard/), undefined);
  const army = units('adeptus-mechanicus', [['cybernetica-datasmith', 1], ['kastelan-robots', 2]], { 0: 1 });
  assert.equal(army.units.length, 1, 'one attached unit');
  const prof = A.defenderProfile(army.units[0], null);
  const rb = rule(prof.rules, /Robotic Bodyguard/);
  assert.ok(rb?.auto, 'on while the Datasmith leads');
  const chars = prof.groups.filter(g => g.character).map(g => g.key);
  assert.deepEqual(rb.groupKeys, chars, 'the Datasmith only');
  // the engine defender: Feel No Pain on the character group, not on the robots
  const def = A.buildDefender(prof, new Set(prof.rules.filter(r => r.auto).map(r => r.id)), 'shooting');
  assert.deepEqual(def.groups.map(g => [g.character, g.fnp]), [[false, 0], [true, 4]]);
});

test('defender: "while this model is leading a unit" holds only while it leads one; "instead" for the unit named (Nexus of Devotion)', () => {
  const alone = units('genestealer-cults', [['acolyte-iconward', 1]]).units[0];
  const a = defRules(alone).filter(r => /Nexus of Devotion/.test(r.source));
  assert.ok(a.length >= 1 && a.every(r => !r.auto), 'not leading: shown, switched off');
  const withNeo = units('genestealer-cults', [['acolyte-iconward', 1], ['neophyte-hybrids', 10]], { 0: 1 }).units[0];
  const n = defRules(withNeo).filter(r => /Nexus of Devotion/.test(r.source));
  assert.deepEqual(n.map(r => [r.label, r.auto]), [['Feel No Pain 5+', true], ['Feel No Pain 4+', false]]);
  const withMeta = units('genestealer-cults', [['acolyte-iconward', 1], ['hybrid-metamorphs', 5]], { 0: 1 }).units[0];
  const mrules = defRules(withMeta).filter(r => /Nexus of Devotion/.test(r.source));
  assert.deepEqual(mrules.map(r => [r.label, r.auto]), [['Feel No Pain 5+', true], ['Feel No Pain 4+', true]]);
});

test('defender: Stealth gives cover only if every model of the unit has it (24.33)', () => {
  const scorp = units('aeldari', [['striking-scorpions', 5]]).units[0];
  const s1 = rule(defRules(scorp), /Stealth/);
  assert.ok(s1?.auto, 'a unit whose models all have Stealth');
  // an Autarch leading them gains Stealth ("While this model is leading a Striking Scorpions unit, it has the ... Stealth
  // abilities"): still every model
  const led = units('aeldari', [['autarch', 1], ['striking-scorpions', 5]], { 0: 1 }).units[0];
  assert.equal(led.members.length, 2);
  assert.ok(defRules(led).filter(r => /^Stealth/.test(r.label)).some(r => r.auto), 'Autarch + Striking Scorpions: every model has Stealth');
  // a leader without Stealth in a unit that has it: no cover from Stealth - any such pair of the rules data
  let pair = null;
  for (const la of dc.RAW_DATA.leaderAttachments) {
    for (const f of ['adeptus-astartes', 'adeptus-mechanicus', 'aeldari', 'tau-empire', 'orks', 'necrons']) {
      const L = unit(f, la.leader_id);
      const pl = L && A.printedAbilities(L);
      if (!pl || pl.c.includes('Stealth') || pl.a.some(([, , ti]) => /stealth/i.test(P.ABILITIES_11E_TEXTS[ti]))) continue;
      const bg = (la.eligible_bodyguard_ids ?? []).find(id => { const B = unit(f, id); return B && (A.printedAbilities(B)?.c ?? []).includes('Stealth'); });
      if (bg) { pair = [f, la.leader_id, bg]; break; }
    }
    if (pair) break;
  }
  assert.ok(pair, 'a leader without Stealth that can lead a unit with it');
  const mixed = units(pair[0], [[pair[1], 1], [pair[2], 5]], { 0: 1 }).units[0];
  assert.equal(mixed.members.length, 2, pair.join(' '));
  const st = defRules(mixed).filter(r => /^Stealth/.test(r.label));
  assert.ok(st.length && st.every(r => !r.auto), `${pair.join(' ')}: not every model has it`);
  assert.match(st[0].label, /not every model/);
});

test('defender: one of several abilities chosen in play does not start on (Shroudpsalm, a Canticle; Moment Shackle)', () => {
  const cawl = units('adeptus-mechanicus', [['belisarius-cawl', 1]]).units[0];
  const sp = rule(defRules(cawl), /Shroudpsalm/);
  assert.ok(sp && !sp.auto);
  const tv = units('adeptus-custodes', [['trajann-valoris', 1]]).units[0];
  const ms = rule(defRules(tv), /Moment Shackle/);
  assert.ok(ms && !ms.auto, 'a 3+ invulnerable save to select, once per battle');
});

test('core abilities as printed: Fights First, Support, Feel No Pain', () => {
  const lion = units('adeptus-astartes', [['lion-eljonson', 1]]).units[0];
  assert.equal(A.coreFlags(lion).fightsFirst, true);
  const army = units('adepta-sororitas', [['imagifier', 1], ['battle-sisters-squad', 10]]);
  const part = { dcUnit: unit('adepta-sororitas', 'imagifier'), ru: army.roster.units[0] };
  assert.equal(A.attachRole(part), 'support');
  // Mephiston: Feel No Pain 5+ as printed (the rules data had 4+)
  const meph = units('adeptus-astartes', [['chief-librarian-mephiston', 1]]).units[0];
  const fnp = defRules(meph).filter(r => /^Feel No Pain/.test(r.label)).map(r => r.label);
  assert.deepEqual(fnp, ['Feel No Pain 5+']);
});

test('detachment rules and enhancements as printed', () => {
  const army = units('adepta-sororitas', [['celestian-sacresants', 5]], {}, ['sacred-champions']);
  const dr = A.detachmentRules(army);
  assert.equal(dr.length, 1);
  assert.match(dr[0].text, /^Friendly CELESTIAN units’ attacks have \+1 BS and WS\./);
  assert.equal(dr[0].official, true);
  const k = Object.keys(P.DETACHMENTS_11E);
  assert.ok(k.length > 200, `${k.length} detachments`);
  assert.ok(Object.values(P.DETACHMENTS_11E).reduce((s, d) => s + Object.keys(d.e).length, 0) > 700, 'enhancement texts');
});

test('printed stat lines: Wounds, Toughness, an invulnerable save against ranged attacks only, Damaged', () => {
  const hav = unit('chaos-space-marines', 'havocs');
  assert.equal(hav.profiles[0].W, 3, 'Havocs: W3 (Chaos Space Marines faction pack)');
  const ranger = units('aeldari', [['rangers', 5]]).units[0];
  const prof = A.defenderProfile(ranger, null);
  assert.deepEqual(A.buildDefender(prof, new Set(), 'shooting').groups.map(g => g.InSv), [5], '5+ against ranged attacks');
  assert.deepEqual(A.buildDefender(prof, new Set(), 'fight').groups.map(g => g.InSv), [0], 'none in the Fight phase');
  const lr = units('astra-militarum', [['leman-russ-battle-tank', 1]]).units[0];
  assert.equal(A.coreFlags(lr).damaged, 4, 'Damaged: 1-4 wounds remaining');
  assert.ok(lr.keywords.includes('LEMAN RUSS BATTLE TANK') && lr.keywords.includes('FRAME'), 'printed keywords, the datasheet name among them (02.01.01)');
  assert.ok(A.PRINTED_RESULT.changed.T > 80 && A.PRINTED_RESULT.lines > 1000, JSON.stringify(A.PRINTED_RESULT.changed));
});

test('printed weapon profiles: a datasheet that prints a shared weapon otherwise gets its own numbers', () => {
  const army = units('adeptus-astartes', [['crusader-squad', 10]]);
  const rows = A.attackerRows(army.units[0], 'shooting');
  const bp = rows.find(r => /^Bolt pistol/i.test(r.label));
  assert.ok(bp, 'the squad has a bolt pistol row');
  assert.deepEqual([bp.S, bp.AP], [5, -1], 'Crusader Squad bolt pistol as printed');
  // the shared record itself is untouched: another datasheet keeps its own printing
  assert.ok(Object.keys(P.WEAPONS_11E).length > 150);
});

test('Deadly Demise X is the printed value: D6+2 is not "D6-2" (24.08)', () => {
  for (const [f, id, x] of [['astra-militarum', 'baneblade', 'D6+2'], ['imperial-knights', 'knight-castellan', 'D6+2'], ['astra-militarum', 'leman-russ-battle-tank', 'D3']]) {
    const cu = units(f, [[id, 1]]).units[0];
    assert.equal(A.coreFlags(cu).deadlyDemise, x, id);
  }
  const all = new Set();
  for (const u of dc.RAW_DATA.units) { const cu = A.combatUnits({ faction_id: u.faction_id, detachments: [], units: [{ ref: { id: u.id }, model_count: 1, points: 1, wargear: [] }] })[0]; if (cu) { const d = A.coreFlags(cu).deadlyDemise; if (d) all.add(d); } }
  for (const d of all) assert.match(d, /^(\d+|\d*D\d+(\+\d+)?)$/, `a dice expression: ${d}`);
});

test('[ANTI-non-X N+]: critical wounds against a unit with none of the keywords (24.03), in both shapes of the data', () => {
  const a = A.weaponKw([{ keyword_id: 'anti', parameters: { threshold: 2, excluded_target_keywords: ['Monster', 'Vehicle'] } }]);
  assert.deepEqual(a.kw.anti, [{ not: ['MONSTER', 'VEHICLE'], threshold: 2 }]);
  assert.deepEqual(a.tags, ['Anti-non-monster/vehicle 2+']);
  const b = A.weaponKw([{ keyword_id: 'anti', parameters: { target_keyword: 'Non-Monster', threshold: 2, required_target_keywords_any: ['Non-Monster'] } }, { keyword_id: 'anti', parameters: { target_keyword: 'Vehicle', threshold: 2, required_target_keywords_any: ['Vehicle'] } }]);
  assert.deepEqual(b.kw.anti, [{ not: ['MONSTER', 'VEHICLE'], threshold: 2 }]);
  assert.deepEqual(b.limits, [], 'no limit beside it');
});

test('CHARACTER printed for some models of a datasheet only: the others are not CHARACTER models (05.03, 19.02)', () => {
  assert.deepEqual(unit('adepta-sororitas', 'saint-celestine').character_models, ['SAINT CELESTINE']);
  assert.ok(Object.values(P.STATLINES_11E).filter(s => s.c).length >= 10);
});

test('attacker: the ability of an item of wargear counts when the list carries the item (22.04)', async () => {
  const { readFileSync } = await import('fs');
  // not in the list: shown, switched off
  const army = units('adeptus-mechanicus', [['skitarii-vanguard', 10]]);
  army.roster.units[0].wargear = [];
  const cu = A.combatUnits(army.roster)[0];
  const om = A.attackerRules(cu, { roster: army.roster, units: [cu] }).rules.find(r => r.source === 'Omnispex');
  assert.ok(om?.notCarried, 'Omnispex: optional wargear that was not taken');
  assert.equal(A.attackerRuleOn(om, undefined, { attackerKeywords: cu.keywords, targetKeywords: ['INFANTRY'] }), false);
  // in the list (Wulfen with Storm Shields and a death totem, GW app export): on
  const sw = A.importArmy(readFileSync(new URL('./fixtures/gw-space-wolves-2000.txt', import.meta.url), 'utf8'));
  const wulfen = sw.units.find(u => /Wulfen/.test(u.name));
  const dt = A.attackerRules(wulfen, sw).rules.find(r => r.source === 'Death Totem');
  assert.ok(dt && !dt.notCarried);
  assert.equal(A.attackerRuleOn(dt, undefined, { attackerKeywords: wulfen.keywords, targetKeywords: ['INFANTRY'], phase: 'fight' }), true);
});
