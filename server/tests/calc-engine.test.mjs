// Combat calculator engine — validation against hand-computed 11th edition
// expectations. Every expected value below is derived on paper in the
// comment beside it (independent oracle), then compared with the Monte Carlo
// mean within a tolerance.
//
// Run: node --test server/tests/calc-engine.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const E = await import(new URL('../public/calc/engine.mjs', import.meta.url).href);

const TRIALS = 100000;

function near(actual, expected, tol, label) {
  assert.ok(Math.abs(actual - expected) <= tol,
    `${label}: expected ≈${expected.toFixed(4)} (±${tol}), got ${actual.toFixed(4)}`);
}

// Helpers -------------------------------------------------------------------
const weapon = (o) => ({ name: 'W', count: 1, melee: false, A: '1', skill: 3, S: 4, AP: 0, D: '1', kw: {}, ...o });
const group = (o) => ({ name: 'G', count: 10, W: 1, Sv: 7, InSv: 0, T: 4, character: false, ...o });
function run({ weapons, groups, amods = {}, dmods = {}, keywords = [], trials = TRIALS, phase = 'shooting', attackers = null }) {
  return E.simulate({
    phase,
    attackers: attackers ?? [{ name: 'A', mods: amods, weapons }],
    defender: { name: 'D', keywords, groups, mods: dmods },
    trials,
    seed: 12345,
  });
}
// A big pool of 1-wound models so the target never runs out.
const pool = (o = {}) => [group({ count: 400, ...o })];

// ---------------------------------------------------------------------------

test('wound chart (05.02)', () => {
  assert.equal(E.woundThreshold(8, 4), 2);
  assert.equal(E.woundThreshold(5, 4), 3);
  assert.equal(E.woundThreshold(4, 4), 4);
  assert.equal(E.woundThreshold(3, 4), 5);
  assert.equal(E.woundThreshold(2, 4), 6);
  assert.equal(E.woundThreshold(4, 8), 6);
});

test('dice expressions', () => {
  assert.deepEqual(E.parseDice('2D6+3'), { n: 2, sides: 6, plus: 3 });
  assert.deepEqual(E.parseDice('D3'), { n: 1, sides: 3, plus: 0 });
  assert.equal(E.diceMean(E.parseDice('D6+1')), 4.5);
  assert.equal(E.diceMean(E.parseDice('3')), 3);
});

test('baseline: 10 bolt rifles (A2 BS3+ S4 AP-1 D1) into Sv3 T4', () => {
  // 20 attacks; hit 4/6 -> 13.333; wound 4+ = 1/2 -> 6.667; save 3+ at AP-1 = 4+ fails 1/2 -> 3.333
  const r = run({ weapons: [weapon({ count: 10, A: '2', AP: -1 })], groups: pool({ Sv: 3 }) });
  near(r.steps.attacks, 20, 1e-9, 'attacks');
  near(r.steps.hits, 13.333, 0.05, 'hits');
  near(r.steps.wounds, 6.667, 0.05, 'wounds');
  near(r.meanWounds, 3.333, 0.04, 'damage');
});

test('lethal hits: critical hits auto-wound (24.23)', () => {
  // 20 attacks: crits 20/6 = 3.333 auto-wound; normal hits 20*3/6 = 10 -> 5 wounds; total 8.333
  const r = run({ weapons: [weapon({ count: 10, A: '2', kw: { lethal: true } })], groups: pool() });
  near(r.steps.wounds, 8.333, 0.05, 'wounds');
});

test('sustained hits 1 (24.36)', () => {
  // hits 13.333 + crits 3.333 = 16.667; wounds 8.333
  const r = run({ weapons: [weapon({ count: 10, A: '2', kw: { sustained: 1 } })], groups: pool() });
  near(r.steps.hits, 16.667, 0.06, 'hits');
  near(r.steps.wounds, 8.333, 0.05, 'wounds');
});

test('sustained hits D3', () => {
  // 60 torrent? no — 60 attacks BS3: crits 10, each +2 (mean D3) -> 20 extra; hits 40 + 20 = 60
  const r = run({ weapons: [weapon({ count: 60, kw: { sustained: 3, sustainedDice: true } })], groups: pool() });
  near(r.steps.hits, 60, 0.15, 'hits');
});

test('devastating wounds bypass saves, after normal damage (24.10)', () => {
  // 20 attacks BS3 -> 13.333 hits. Wound 4+: crits 1/6 -> 2.222 mortal; normal 2/6 -> 4.444
  // vs Sv2 InSv2 (only natural 1 fails) -> 0.741 unsaved. Total damage 2.963.
  const r = run({ weapons: [weapon({ count: 10, A: '2', kw: { dev: true } })], groups: pool({ Sv: 2, InSv: 2 }) });
  near(r.meanWounds, 2.963, 0.04, 'damage');
});

test('devastating wounds do NOT spill over: each critical wound damages one model', () => {
  // 6 torrent attacks S8 (wound 2+), D3, dev vs 1W models with Sv2 InSv2.
  // crit wounds 6/6*... = 6 * 1/6 = 1 -> 1 kill each (3 MW, 2 wasted)
  // normal wounds 6 * 4/6 = 4, unsaved 1/6 -> 0.667 kills. Total 1.667 (10e spill-over would be ~3.67).
  const r = run({ weapons: [weapon({ count: 6, kw: { torrent: true, dev: true }, S: 8, D: '3' })], groups: pool({ Sv: 2, InSv: 2 }) });
  near(r.meanKills, 1.667, 0.03, 'kills');
});

test('excess damage is lost per model (05.04)', () => {
  // 10 torrent attacks S8 AP-4 D3 vs 10 W2 models Sv3: wound 5/6 -> 8.333 unsaved (save impossible)
  // each kills one model and wastes 1 damage: kills 8.333, wounds lost 16.667
  const r = run({ weapons: [weapon({ count: 10, kw: { torrent: true }, S: 8, AP: -4, D: '3' })], groups: [group({ count: 10, W: 2, Sv: 3 })] });
  near(r.meanKills, 8.333, 0.03, 'kills');
  near(r.meanWounds, 16.667, 0.06, 'wounds');
});

test('feel no pain per wound lost (24.12)', () => {
  // 12 torrent S8 AP-6: 10 unsaved D1, FNP 5+ keeps 1/3 -> 6.667 lost
  const r = run({ weapons: [weapon({ count: 12, kw: { torrent: true }, S: 8, AP: -6 })], groups: pool({ Sv: 3 }), dmods: { fnp: 5 } });
  near(r.meanWounds, 6.667, 0.04, 'wounds lost');
});

test('FNP rolls for each point of damage (D3 vs W3, FNP 5+)', () => {
  // one unsaved D3 attack (torrent, S8, AP-6 -> wound 5/6) on a W3 model:
  // P(kill) = 5/6 * (2/3)^3 = 0.2469
  const r = run({ weapons: [weapon({ kw: { torrent: true }, S: 8, AP: -6, D: '3' })], groups: [group({ count: 1, W: 3, Sv: 3 })], dmods: { fnp: 5 } });
  near(r.pWipe, 0.2469, 0.006, 'P(kill)');
});

test('damage reduction: -1 D (min 1) and half', () => {
  const base = { weapons: [weapon({ count: 12, kw: { torrent: true }, S: 8, AP: -6, D: '2' })], groups: pool({ W: 10, count: 50 }) };
  near(run({ ...base, dmods: { damageReduction: 1 } }).meanWounds, 10, 0.05, 'D2-1');
  // D3 halved -> 2
  const r = run({ ...base, weapons: [weapon({ count: 12, kw: { torrent: true }, S: 8, AP: -6, D: '3' })], dmods: { damageReduction: 'half' } });
  near(r.meanWounds, 20, 0.08, 'half');
});

test('damage modifiers are cumulative: halving first, then the subtractions, never below 1 (02.02.01)', () => {
  // 12 unsaved hits (torrent, S8 wounds T4 on 2+: 5/6 -> 10 wounds), each on a model with wounds to spare
  const base = (D, g) => run({ weapons: [weapon({ count: 12, kw: { torrent: true }, S: 8, AP: -6, D })], groups: pool({ W: 20, count: 50, ...g }) });
  near(base('3', { dr: 1 }).meanWounds, 20, 0.08, 'D3 -1 = 2');
  near(base('3', { dr: 2 }).meanWounds, 10, 0.05, 'two rules that each subtract 1: D3 -2 = 1');
  near(base('3', { dr: 1, drAtk: 1 }).meanWounds, 10, 0.05, 'one of each kind: still two modifiers');
  near(base('5', { drHalf: true, dr: 1 }).meanWounds, 20, 0.08, 'D5 halved is 3 (2.5 rounded up), then -1 = 2');
  near(base('2', { drHalf: true, dr: 1 }).meanWounds, 10, 0.05, 'D2 halved is 1, -1 would be 0: never less than 1');
  near(base('3', { dr: 'half' }).meanWounds, 20, 0.08, 'the older form of a halving still reads');
  // the attacker's +1 D is added before the target's halving: (3 + 1) / 2 = 2, not 3 / 2 + 1 = 3
  const r = run({ weapons: [weapon({ count: 12, kw: { torrent: true }, S: 8, AP: -6, D: '3' })], groups: pool({ W: 20, count: 50, drHalf: true }), amods: { damageMod: 1 } });
  near(r.meanWounds, 20, 0.08, '(D3 + 1) halved = 2');
});

test('Devastating Wounds: a "-1 Damage when an attack is ALLOCATED" rule does not reduce the mortal wounds; one on the attack itself does (24.10, 04.02.02, 04.01.04)', () => {
  // 600 auto-hitting S8 attacks at T4: wounds on 2+, and [ANTI-INFANTRY 2+] makes every wound a critical wound,
  // so each of the 500 wounds is a Devastating Wounds critical wound: mortal wounds equal to the weapon's D (3)
  const w = weapon({ count: 600, kw: { torrent: true, dev: true, anti: [{ keyword: 'INFANTRY', threshold: 2 }] }, S: 8, D: '3' });
  const at = (g, dmods = {}) => { const r = run({ weapons: [w], groups: [group({ count: 1, W: 100000, Sv: 2, ...g })], keywords: ['INFANTRY'], dmods, trials: 400 }); return r.meanWounds / r.steps.mortals; };
  near(at({}), 3, 1e-9, 'no reduction: 3 mortal wounds per critical wound');
  near(at({ dr: 1 }), 3, 1e-9, '"each time an attack is allocated to this model, subtract 1 from the Damage characteristic": the attack is never allocated');
  near(at({ drHalf: true }), 3, 1e-9, '"... is allocated ..., halve the Damage characteristic": the same');
  near(at({}, { damageReduction: 1 }), 3, 1e-9, 'the manual "-1 D" of the target card is the allocated kind');
  near(at({ drAtk: 1 }), 2, 1e-9, '"attacks that target this unit have -1 D": the weapon\'s D is 2 for that attack');
  near(at({ drAtkHalf: true }), 2, 1e-9, 'a halving on the attack itself: 3 / 2 rounded up');
  // the same weapon without Devastating Wounds, saves failed: the allocated kind does reduce normal damage
  const n = run({ weapons: [weapon({ count: 12, kw: { torrent: true }, S: 8, AP: -6, D: '3' })], groups: pool({ W: 20, count: 50, dr: 1 }) });
  near(n.meanWounds, 20, 0.08, 'normal damage: D3 -1 = 2');
});

test('benefit of cover worsens BS by 1 (13.08), ignores cover negates it', () => {
  // BS3 -> BS4: 20 * 3/6 = 10 hits
  const r = run({ weapons: [weapon({ count: 20 })], groups: pool(), dmods: { cover: true } });
  near(r.steps.hits, 10, 0.05, 'cover hits');
  const r2 = run({ weapons: [weapon({ count: 20, kw: { ignoresCover: true } })], groups: pool(), dmods: { cover: true } });
  near(r2.steps.hits, 13.333, 0.05, 'ignores cover');
  // cover does nothing in melee
  const r3 = run({ weapons: [weapon({ count: 20, melee: true })], groups: pool(), dmods: { cover: true } });
  near(r3.steps.hits, 13.333, 0.05, 'melee unaffected');
});

test('plunging fire improves BS by 1 (22.05): ranged only, cancels cover, BS stays 2+ at best', () => {
  // BS3 -> 2+: 20 * 5/6 = 16.667
  const r = run({ weapons: [weapon({ count: 20 })], groups: pool(), amods: { plunging: true } });
  near(r.steps.hits, 16.667, 0.05, 'plunging hits');
  // with the benefit of cover the two cancel: BS3 -> 3+: 13.333
  const r2 = run({ weapons: [weapon({ count: 20 })], groups: pool(), amods: { plunging: true }, dmods: { cover: true } });
  near(r2.steps.hits, 13.333, 0.05, 'plunging + cover');
  // BS2 cannot improve past 2+: 16.667
  const r3 = run({ weapons: [weapon({ count: 20, skill: 2 })], groups: pool(), amods: { plunging: true } });
  near(r3.steps.hits, 16.667, 0.05, 'BS2 stays 2+');
  // nothing in melee
  const r4 = run({ weapons: [weapon({ count: 20, melee: true })], groups: pool(), amods: { plunging: true }, phase: 'fight' });
  near(r4.steps.hits, 13.333, 0.05, 'melee unaffected');
});

test('cover stacks with a -1 hit modifier (characteristic is not dice-capped)', () => {
  // BS3 -> 4+ (cover) and -1 to hit -> needs 5+ : 20 * 2/6 = 6.667
  const r = run({ weapons: [weapon({ count: 20 })], groups: pool(), dmods: { cover: true, hitMod: -1 } });
  near(r.steps.hits, 6.667, 0.05, 'hits');
});

test('hit modifiers cap at +1 (heavy + buff)', () => {
  // BS3, +1 from heavy (stationary) and +1 buff -> capped +1 -> 2+ : 20 * 5/6 = 16.667
  const r = run({ weapons: [weapon({ count: 20, kw: { heavy: true } })], groups: pool(), amods: { stationary: true, hitMod: 1 } });
  near(r.steps.hits, 16.667, 0.05, 'hits');
});

test('re-roll hit rolls of 1 / failed', () => {
  // ones: 4/6 + 1/6*4/6 = 0.7778 ; failed: 4/6 + 2/6*4/6 = 0.8889
  near(run({ weapons: [weapon({ count: 60 })], groups: pool(), amods: { rerollHits: 'ones' } }).steps.hits / 60, 0.7778, 0.004, 'ones');
  near(run({ weapons: [weapon({ count: 60 })], groups: pool(), amods: { rerollHits: 'fail' } }).steps.hits / 60, 0.8889, 0.004, 'fail');
});

test('twin-linked re-rolls the wound roll (24.38)', () => {
  // torrent, S4 vs T4: 1/2 + 1/2*1/2 = 0.75
  const r = run({ weapons: [weapon({ count: 60, kw: { torrent: true, twin: true } })], groups: pool() });
  near(r.steps.wounds / 60, 0.75, 0.004, 'wound rate');
});

test('lance: +1 to wound after charging (24.21)', () => {
  // S4 vs T4 4+ -> 3+ : 4/6
  const r = run({ weapons: [weapon({ count: 60, melee: true, kw: { torrent: true, lance: true } })], groups: pool(), amods: { charged: true } });
  near(r.steps.wounds / 60, 0.6667, 0.004, 'wound rate');
});

test('wound modifiers net and cap at ±1; -1 only when S > T', () => {
  // S5 vs T4 (3+) with defender -1 if S>T -> 4+ : 0.5
  const r = run({ weapons: [weapon({ count: 60, S: 5, kw: { torrent: true } })], groups: pool(), dmods: { woundModIfSGreaterT: -1 } });
  near(r.steps.wounds / 60, 0.5, 0.004, 'S>T');
  // S4 vs T4 unaffected
  const r2 = run({ weapons: [weapon({ count: 60, S: 4, kw: { torrent: true } })], groups: pool(), dmods: { woundModIfSGreaterT: -1 } });
  near(r2.steps.wounds / 60, 0.5, 0.004, 'S=T');
});

test('anti-X Y+: critical wounds on Y+ vs keyword (24.03)', () => {
  // torrent S3 vs T6 (6+), anti-infantry 4+, dev wounds: crit wounds 3/6, all mortal
  const w = weapon({ count: 60, S: 3, kw: { torrent: true, dev: true, anti: [{ keyword: 'INFANTRY', threshold: 4 }] } });
  const r = run({ weapons: [w], groups: pool({ T: 6, Sv: 2, InSv: 2 }), keywords: ['INFANTRY'] });
  near(r.steps.mortals / 60, 0.5, 0.005, 'mortals');
  const r2 = run({ weapons: [w], groups: pool({ T: 6, Sv: 2, InSv: 2 }), keywords: ['VEHICLE'] });
  near(r2.steps.mortals / 60, 1 / 6, 0.005, 'no keyword');
});

test('saves (05.04): AP changes the armour check only; an unmodified 1 always inflicts damage', () => {
  // AP-3 vs Sv3 InSv4 -> 4+ invuln: fail 1/2
  const r = run({ weapons: [weapon({ count: 60, S: 8, AP: -3, kw: { torrent: true } })], groups: pool({ Sv: 3, InSv: 4 }) });
  near(r.steps.unsaved / 60, (5 / 6) * 0.5, 0.005, 'unsaved');
  // natural 1 always fails even with a +1 save modifier on a 2+
  const r2 = run({ weapons: [weapon({ count: 60, S: 8, kw: { torrent: true } })], groups: pool({ Sv: 2 }), dmods: { saveMod: 1 } });
  near(r2.steps.unsaved / 60, (5 / 6) / 6, 0.004, 'nat 1');
});

test('saves (05.04 Check Save Roll): a save-roll modifier counts for the invulnerable check too; an "armour saving throw" one for Sv only', () => {
  // row 1 "Unmodified 1", row 2 "the result is equal to or greater than [InSv]", row 3 "After modifying the result
  // by the attacking weapon's AP": a modifier to the save ROLL changes "the result" of rows 2 and 3, AP only row 3
  const fail = (g, dmods, AP = -3) => { const r = run({ weapons: [weapon({ count: 60, S: 8, AP, kw: { torrent: true } })], groups: pool(g), dmods, trials: 20000 }); return r.steps.unsaved / r.steps.wounds; };
  // InSv 4+, armour of no use (Sv3+ at AP-3 is a 6+)
  near(fail({ Sv: 3, InSv: 4 }, {}), 3 / 6, 0.004, 'no modifier: 4+');
  near(fail({ Sv: 3, InSv: 4 }, { saveMod: 1 }), 2 / 6, 0.004, '+1 to save rolls: the invulnerable save is passed on a 3+ (it was 4+)');
  near(fail({ Sv: 3, InSv: 4 }, { saveMod: -1 }), 4 / 6, 0.004, '-1 to save rolls: 5+');
  near(fail({ Sv: 7, InSv: 2 }, { saveMod: 1 }), 1 / 6, 0.004, 'an unmodified 1 still inflicts damage');
  near(fail({ Sv: 7, InSv: 6 }, { saveMod: -1 }), 1, 1e-9, 'InSv 6+ with -1: a 6 becomes a 5 - no save');
  // "add 1 to any armour saving throw": the Sv check only. Sv4+ InSv5+ at AP-2: armour 6+, invulnerable 5+
  near(fail({ Sv: 4, InSv: 5 }, {}, -2), 4 / 6, 0.004, 'Sv4+ / 5++ at AP-2: 5+');
  near(fail({ Sv: 4, InSv: 5 }, { armourSaveMod: 2 }, -2), 3 / 6, 0.004, 'armour +2: 4+ on the armour, the invulnerable stays 5+');
  near(fail({ Sv: 4, InSv: 5 }, { saveMod: 2 }, -2), 2 / 6, 0.004, 'save rolls +2: 3+ on the invulnerable');
  // Command Re-roll (15.02) is not spent where the modifier leaves no save at all
  const kills = (dmods) => run({ weapons: [weapon({ count: 30, S: 8, AP: -6, kw: { torrent: true } })], groups: pool({ Sv: 3, InSv: 6 }), dmods, trials: 4000 }).meanKills;
  near(kills({ saveMod: -1, rerollOneSave: true }), kills({ saveMod: -1 }), 1e-9, 'no save to re-roll');
});

test('snap shooting: hits only on 6, no critical hits (15.09)', () => {
  const r = run({ weapons: [weapon({ count: 60, kw: { lethal: true } })], groups: pool(), amods: { overwatch: true, rerollHits: 'fail' } });
  near(r.steps.hits / 60, 1 / 6, 0.004, 'hit rate');
  // lethal never triggers: wounds = hits * 1/2
  near(r.steps.wounds / 60, 1 / 12, 0.004, 'wound rate');
});

test('blast adds X dice per 5 target models; rapid fire and melta at half range', () => {
  const blast = run({ weapons: [weapon({ A: 'D6', kw: { blast: 1 } })], groups: [group({ count: 10 })] });
  near(blast.steps.attacks, 5.5, 0.02, 'blast vs 10');
  const rf = run({ weapons: [weapon({ count: 5, kw: { rapidFire: 1 } })], groups: pool(), amods: { halfRange: true } });
  near(rf.steps.attacks, 10, 1e-9, 'rapid fire');
  // melta 2: D6+2 at half range vs W20 models, torrent S8 AP-4 -> 5/6 * 5.5
  const m = run({ weapons: [weapon({ kw: { torrent: true, melta: 2 }, S: 8, AP: -4, D: 'D6' })], groups: [group({ count: 1, W: 20, Sv: 3 })], amods: { halfRange: true } });
  near(m.meanWounds, (5 / 6) * 5.5, 0.03, 'melta');
});

test('kill distribution matches the binomial', () => {
  // 6 torrent S8 AP-6 into 10 W1 models: kills ~ Binomial(6, 5/6)
  const r = run({ weapons: [weapon({ count: 6, S: 8, AP: -6, kw: { torrent: true } })], groups: [group({ count: 10, Sv: 3 })] });
  const p = 5 / 6;
  const C = (n, k) => { let c = 1; for (let i = 0; i < k; i++) c = c * (n - i) / (i + 1); return c; };
  for (let k = 0; k <= 6; k++) near(r.kills[k], C(6, k) * p ** k * (1 - p) ** (6 - k), 0.006, `P(${k})`);
});

test('allocation: characters last, Precision picks the character group (05.03, 24.28)', () => {
  const groups = [group({ name: 'Boyz', count: 5, W: 1, Sv: 5 }), group({ name: 'Boss', count: 1, W: 5, Sv: 4, character: true })];
  // 5 guaranteed D1 unsaved: all bodyguards die first, leader untouched
  const w = weapon({ count: 5, S: 8, AP: -6, kw: { torrent: true } });
  const r = run({ weapons: [w], groups, trials: 20000 });
  assert.ok(r.groupKills[1].mean === 0, 'leader not killed while bodyguards live');
  // Precision: damage goes to the character first (BS2+, wounds on 2+, no save: 25/36 for each attack)
  const r2 = run({ weapons: [{ ...w, skill: 2, kw: { precision: true } }], groups, trials: 60000 });
  near(r2.groupKills[1].mean, (25 / 36) ** 5, 0.006, 'leader killed (5 of 5 hit and wound)');
});

// P(X >= k), X ~ Binomial(n, p)
const binomAtLeast = (n, p, k) => { let acc = 0; for (let i = k, c; i <= n; i++) { c = 1; for (let j = 0; j < i; j++) c = c * (n - j) / (j + 1); acc += c * p ** i * (1 - p) ** (n - i); } return acc; };

test('Precision (24.28): the attacker selects ONE character group; a second character stays behind the bodyguard', () => {
  // "the active player can select one allocation group that contains one of those visible CHARACTER models ...
  // until those attacks are resolved, or until that CHARACTER group is destroyed (whichever happens first), that
  // CHARACTER group is the current allocation group" - then 05.03: "No CHARACTER group can be earlier in the
  // allocation order than a non-CHARACTER group."
  const groups = [group({ name: 'Boyz', count: 5, W: 1 }), group({ name: 'Warboss', count: 1, W: 4, Sv: 4, character: true }), group({ name: 'Painboy', count: 1, W: 1, character: true })];
  // 10 Precision attacks, BS2+, S8 v T4 (2+), AP-6 (no save), D1: each is an unsaved wound with p = 25/36
  const w = weapon({ count: 10, skill: 2, S: 8, AP: -6, kw: { precision: true } });
  const p = 25 / 36;
  const kills = (amods) => Object.fromEntries(run({ weapons: [w], groups, amods, trials: 60000 }).groupKills.map(g => [g.name, g.mean]));
  // the Warboss is selected: he takes the first 4 unsaved wounds; then the 5 Boyz; the Painboy only with all 10
  const wb = kills({ precisionTarget: 'Warboss' });
  near(wb.Warboss, binomAtLeast(10, p, 4), 0.006, 'Warboss destroyed: 4 or more unsaved');
  near(wb.Painboy, p ** 10, 0.004, 'the other character is last in the order: all 10 are needed (it was the first 5)');
  // the Painboy is selected (one wound): then the Boyz, and the Warboss only with all 10
  const pb = kills({ precisionTarget: 'Painboy' });
  near(pb.Painboy, 1 - (1 - p) ** 10, 0.004, 'Painboy destroyed by the first unsaved wound');
  near(pb.Warboss, p ** 10, 0.004, 'the Warboss is not a Precision target as well');
  near(pb.Boyz, [...Array(11).keys()].reduce((a, k) => a + Math.min(5, Math.max(0, k - 1)) * (binomAtLeast(10, p, k) - binomAtLeast(10, p, k + 1)), 0), 0.03, 'the rest goes to the Boyz');
  // the group can be given by its index; without a choice the attacker takes the character that is easiest to destroy
  near(kills({ precisionTarget: 1 }).Warboss, wb.Warboss, 1e-9, 'by index');
  near(kills({}).Painboy, pb.Painboy, 1e-9, 'no choice given: the one-wound Painboy');
  near(kills({ precisionTarget: 'nobody' }).Painboy, pb.Painboy, 1e-9, 'a name that is not in the unit: the same');
});

test('Precision with Devastating Wounds (24.28.01): the mortal wounds go to the SELECTED character group first, then 06.02', () => {
  // every wound is a critical wound ([ANTI-INFANTRY 2+]): 3 attacks, each a Devastating Wounds mortal wound with p = 25/36
  const groups = [group({ name: 'Boyz', count: 5, W: 1 }), group({ name: 'A', count: 1, W: 1, character: true }), group({ name: 'B', count: 1, W: 1, character: true })];
  const w = weapon({ count: 3, skill: 2, S: 8, kw: { precision: true, dev: true, anti: [{ keyword: 'INFANTRY', threshold: 2 }] } });
  const r = run({ weapons: [w], groups, keywords: ['INFANTRY'], amods: { precisionTarget: 'A' }, trials: 60000 });
  near(r.groupKills[1].mean, 1 - (1 - 25 / 36) ** 3, 0.006, 'A takes the first mortal wound');
  assert.equal(r.groupKills[2].mean, 0, 'B was not selected: after A the mortal wounds go to the bodyguard (06.02)');
  near(r.groupKills[0].mean, 3 * (25 / 36) - (1 - (1 - 25 / 36) ** 3), 0.01, 'the other critical wounds destroy Boyz');
});

test('Torrent weapons cannot have Precision (24.37.01), not even from a unit-wide grant', () => {
  // "[TORRENT] weapons cannot have [INDIRECT FIRE] or [PRECISION]." A flamer in a unit whose attacks were given
  // [PRECISION]: the bodyguard is attacked first; the unit's other weapons do get it
  const groups = [group({ name: 'Boyz', count: 5, W: 1 }), group({ name: 'Boss', count: 1, W: 1, character: true })];
  const flamer = weapon({ count: 3, skill: null, S: 8, AP: -6, kw: { torrent: true } });
  assert.equal(run({ weapons: [flamer], groups, amods: { precision: true }, trials: 20000 }).groupKills[1].mean, 0, 'granted Precision: the leader is safe behind 5 Boyz');
  assert.equal(run({ weapons: [{ ...flamer, kw: { torrent: true, precision: true } }], groups, trials: 20000 }).groupKills[1].mean, 0, 'a Torrent weapon marked Precision: the same');
  const rifle = weapon({ count: 3, skill: 2, S: 8, AP: -6 });
  near(run({ weapons: [rifle], groups, amods: { precision: true }, trials: 60000 }).groupKills[1].mean, 1 - (1 - 25 / 36) ** 3, 0.006, 'a rifle of the same unit has Precision');
});

test('indirect shooting (10.07): an unmodified 1-5 fails; 1-3 only when the unit remained stationary AND a friendly unit sees the target', () => {
  // "An unmodified hit roll of 1-5 fails, unless your unit remained stationary this turn and the target is visible
  // to one or more friendly units, in which case an unmodified hit roll of 1-3 fails instead." The target has cover.
  const hits = (skill, amods) => run({ weapons: [weapon({ count: 60, skill, kw: { indirect: true } })], groups: pool(), amods, trials: 20000 }).steps.hits / 60;
  near(hits(3, { indirect: true }), 1 / 6, 0.004, 'moved, no spotter: only a 6');
  near(hits(3, { indirect: true, stationary: true }), 1 / 6, 0.004, 'stationary alone is not enough (it gave 3 in 6)');
  near(hits(3, { indirect: true, spotted: true }), 1 / 6, 0.004, 'a spotter alone is not enough');
  near(hits(2, { indirect: true, stationary: true }), 1 / 6, 0.004, 'whatever the BS');
  near(hits(3, { indirect: true, stationary: true, spotted: true }), 3 / 6, 0.004, 'both: 1-3 fail, BS3+ in cover is 4+');
  near(hits(4, { indirect: true, stationary: true, spotted: true }), 2 / 6, 0.004, 'both, BS4+ in cover: 5+');
  near(hits(3, { indirect: true, rerollHits: 'fail' }), 1 / 6, 0.004, 'no hit re-rolls');
  near(hits(3, { stationary: true, spotted: true }), 4 / 6, 0.004, 'the same weapon at a target it sees: its BS');
});

test('[RAPID FIRE X] with dice (24.30): "add X additional attack dice" - D3 and D6+3 are rolled for each weapon', () => {
  const attacks = (w, amods) => run({ weapons: [weapon({ count: 10, ...w })], groups: pool(), amods, trials: 20000 }).steps.attacks / 10;
  // Rapid-fire battle cannon: A D6+3, [RAPID FIRE D6+3]
  near(attacks({ A: 'D6+3', kw: { rapidFire: 'D6+3' } }, { halfRange: true }), 13, 0.03, 'within half range: 6.5 + 6.5');
  near(attacks({ A: 'D6+3', kw: { rapidFire: 'D6+3' } }, {}), 6.5, 0.02, 'beyond half range');
  // Frag cannon: A D3, [RAPID FIRE D3]
  near(attacks({ A: 'D3', kw: { rapidFire: 'd3' } }, { halfRange: true }), 4, 0.02, 'D3 + D3');
  near(attacks({ A: '2', kw: { rapidFire: 2 } }, { halfRange: true }), 4, 1e-9, 'a number is added as before');
  near(attacks({ A: '2', kw: { rapidFire: '2' } }, { halfRange: true }), 4, 1e-9, 'also when it comes as text');
});

test('duplicated abilities are not cumulative (24.02): a granted [CLEAVE X] / [RAPID FIRE X] is not added to the weapon\'s own', () => {
  // "Multiple instances of the same core ability or weapon ability are not cumulative, regardless of any numbers
  // or keywords included in them. In such cases, the controlling player must select which instance will apply"
  const dice = (w, amods, models = 10) => run({ phase: w.melee ? 'fight' : 'shooting', weapons: [weapon({ A: '8', ...w })], groups: [group({ count: models })], amods, trials: 200 }).steps.attacks;
  const cl = (n) => ({ melee: true, kw: n ? { cleave: n } : {} });
  assert.equal(dice(cl(1), { cleave: 1 }), 10, '[CLEAVE 1] + granted [CLEAVE 1] against 10 models: 8 + 2 (it was 12)');
  assert.equal(dice(cl(1), { cleave: 1 }, 20), 12, 'against 20 models: 8 + 4 (it was 16)');
  assert.equal(dice(cl(0), { cleave: 1 }), 10, 'a weapon without Cleave gets the granted one');
  assert.equal(dice(cl(2), { cleave: 1 }), 12, 'the higher instance applies: its own [CLEAVE 2]');
  assert.equal(dice(cl(1), { cleave: 2 }), 12, '... or the granted [CLEAVE 2]');
  const rf = (n) => ({ kw: n ? { rapidFire: n } : {} });
  assert.equal(dice(rf(3), { rapidFire: 1, halfRange: true }), 11, '[RAPID FIRE 3] + granted [RAPID FIRE 1]: 8 + 3 (it was 12)');
  assert.equal(dice(rf(1), { rapidFire: 1, halfRange: true }), 9, '[RAPID FIRE 1] twice is [RAPID FIRE 1]');
  assert.equal(dice(rf(0), { rapidFire: 1, halfRange: true }), 9, 'a weapon without it gets the granted one');
  assert.equal(dice(rf('D6+3'), { rapidFire: 1, halfRange: true }) >= 12, true, 'dice of its own (4 at least) beat a granted 1');
  // a rule that says so raises the value: "If that attack already has [CLEAVE], +1 to the value of that [CLEAVE]"
  assert.equal(dice(cl(2), { cleave: 1, cleavePlus: 1 }), 14, '[CLEAVE 2] becomes [CLEAVE 3]: 8 + 6');
  assert.equal(dice(cl(0), { cleave: 1, cleavePlus: 1 }), 10, 'no Cleave of its own: [CLEAVE 1]');
  assert.equal(dice(rf(2), { rapidFire: 1, rapidFirePlus: 1, halfRange: true }), 11, '[RAPID FIRE 2] becomes [RAPID FIRE 3]');
  assert.equal(dice(rf(0), { rapidFire: 1, rapidFirePlus: 1, halfRange: true }), 9, 'no Rapid Fire of its own: [RAPID FIRE 1]');
  // merging two sets of modifiers (a unit rule and a stratagem): the same ability twice is still one instance
  assert.deepEqual(E.mergeMods({ cleave: 1, rapidFire: 1 }, { cleave: 1, rapidFire: 2 }), { cleave: 1, rapidFire: 2 });
  assert.deepEqual(E.mergeMods({ cleavePlus: 1 }, { cleavePlus: 1 }), { cleavePlus: 2 }, 'two different "+1 to the value" rules do add up (02.02.01)');
});

test('attached unit uses the bodyguard toughness (19.02)', () => {
  // S5: bodyguard T4 -> 3+ (leader T6 would be 5+)
  const groups = [group({ count: 100, T: 4 }), group({ count: 1, T: 6, character: true, W: 5 })];
  const r = run({ weapons: [weapon({ count: 60, S: 5, kw: { torrent: true } })], groups });
  near(r.steps.wounds / 60, 4 / 6, 0.005, 'wound rate');
});

test('damage carries over between attacking units, attacks stop at the last model', () => {
  const w = weapon({ count: 3, S: 8, AP: -6, kw: { torrent: true }, D: '2' });
  const r = run({
    attackers: [
      { name: 'First', mods: {}, weapons: [w] },
      { name: 'Second', mods: {}, weapons: [w] },
    ],
    groups: [group({ count: 1, W: 6, Sv: 3 })],
  });
  // 6 attacks, each wounds 5/6 for 2 dmg: kill needs >= 3 wounding -> P = 1 - P(X<=2), X~Bin(6,5/6)
  const p = 5 / 6, q = 1 / 6;
  const pLe2 = q ** 6 + 6 * p * q ** 5 + 15 * p * p * q ** 4;
  near(r.pWipe, 1 - pLe2, 0.006, 'P(kill)');
  assert.ok(r.perAttacker[1].wounds < r.perAttacker[0].wounds + 1, 'second unit only finishes what is left');
});

test('hazardous: one roll per weapon, 1-2 fails', () => {
  const r = run({ weapons: [weapon({ count: 3, kw: { hazardous: true } })], groups: pool() });
  near(r.hazardMW, 1, 0.02, 'mortal wounds to attacker');
});

test('damaged model is finished first (wounded model priority)', () => {
  // one W3 model already on 1 wound + one fresh: a single D1 unsaved kills the damaged one
  const r = run({ weapons: [weapon({ S: 8, AP: -6, kw: { torrent: true } })], groups: [group({ count: 2, W: 3, Sv: 3, woundsLeftFirst: 1 })] });
  near(r.meanKills, 5 / 6, 0.01, 'kills');
});

test('charge odds (11e 11.04: the roll must be at least the gap, and the gap 12" or less; modifiers add up; full re-roll)', () => {
  // 11.04 example B: more than 7" away cannot be selected on a roll of 7, "even though the
  // charging unit could end its charge move within 2" of this unit"
  assert.equal(E.chargeRollNeeded(9), 9);
  assert.equal(E.chargeRollNeeded(7), 7, 'exactly 7" away is within 7"');
  assert.equal(E.chargeRollNeeded(7.1), 8, 'more than 7" away needs an 8');
  assert.equal(E.chargeRollNeeded(8.5), 9, 'half inches round up');
  assert.equal(E.chargeRollNeeded(2.5), 3, 'just outside the 2" engagement range: a double 1 is never enough (11.02.01)');
  near(E.chargeOdds(7), 21 / 36, 1e-12, 'P(2D6 >= 7)');
  near(E.chargeOdds(E.chargeRollNeeded(9)), 10 / 36, 1e-12, 'a 9" charge (e.g. out of reserves) is 28%, not 58%');
  near(E.chargeOdds(E.chargeRollNeeded(6)), 26 / 36, 1e-12, 'a 6" charge is 72%');
  near(E.chargeOdds(7, { reroll: true }), 21 / 36 + (15 / 36) * (21 / 36), 1e-12, 'with re-roll');
  // 02.02.01: all modifiers are cumulative; only hit rolls and wound rolls are limited to ±1
  near(E.chargeOdds(9, { mod: 2 }), E.chargeOdds(7), 1e-12, '+2 to the charge roll is +2');
  near(E.chargeOdds(9, { mod: -2 }), E.chargeOdds(11), 1e-12, '-2 (e.g. a FLY unit that takes to the skies, 21.03)');
  near(E.chargeOdds(12, { mod: -1 }), 0, 1e-12, '12 with -1 impossible');
  near(E.chargeOdds(12, { mod: 3 }), E.chargeOdds(9), 1e-12, 'a 12" charge with +3 needs a 9');
  // "within 12" of your unit and within the maximum distance": more than 12" is never a charge target
  assert.equal(E.chargeRollNeeded(12.5), 13);
  assert.equal(E.chargeOdds(13, { mod: 2 }), 0, 'more than 12" away: no charge, whatever the modifier');
  assert.equal(E.chargeOdds(12), 1 / 36, 'exactly 12": a double 6');
});

test('casualties: fewer models and a damaged model change the outcome', () => {
  // 3 W3 models, one already on 1 wound: 3 unsaved D1 hits kill exactly the damaged one + 2 wounds
  const r = run({ weapons: [weapon({ count: 3, S: 8, AP: -6, kw: { torrent: true } })], groups: [group({ count: 3, W: 3, Sv: 3, woundsLeftFirst: 1 })] });
  near(r.totalWounds, 7, 1e-9, 'total wounds = 1 + 3 + 3');
  near(r.kills[0], (1 / 6) ** 3, 0.003, 'no kill only if all three fail to wound');
});

test('mortal-wound sources (06.02): Explosives = six D6, each 4+ one MW; spill over; FNP vs mortals', () => {
  const sc = (mortals, groups, dmods = {}) => E.simulate({
    attackers: [{ name: 'A', mods: { mortals }, weapons: [] }],
    defender: { name: 'D', groups, mods: dmods }, trials: 60000, seed: 9,
  });
  const expl = [{ dice: 6, threshold: 4, amount: 1 }];
  near(sc(expl, [group({ count: 20, W: 1 })]).meanKills, 3, 0.03, 'Explosives vs 1W');
  // mortal wounds spill over (unlike Devastating Wounds): 3 MW into W2 models kill 1.5 models on average
  near(sc(expl, [group({ count: 20, W: 2 })]).meanWounds, 3, 0.03, 'MW spill: wounds');
  near(sc(expl, [group({ count: 20, W: 1 })], { fnpMortal: 5 }).meanWounds, 2, 0.03, 'FNP 5+ vs mortals');
  // Crushing Impact: T10 -> ten D6, each 5+ one MW, max 6; each 1 hurts the attacker
  const ci = sc([{ dice: 10, threshold: 5, amount: 1, cap: 6, selfOnOne: 1 }], [group({ count: 20, W: 1 })]);
  near(ci.meanKills, 10 / 3, 0.05, 'Crushing Impact (cap rarely binds)');
  near(ci.hazardMW, 10 / 6, 0.03, 'self MW on 1s');
  // automatic D3
  near(sc([{ dice: 0, amount: 'D3' }], [group({ count: 20, W: 1 })]).meanKills, 2, 0.02, 'automatic D3');
});

test('points removed: per-model points of the destroyed models', () => {
  // 6 torrent S8 AP-6 D1 into 10 W1 models worth 10 pts: 6 * 5/6 = 5 kills = 50 pts
  const r = run({ weapons: [weapon({ count: 6, S: 8, AP: -6, kw: { torrent: true } })], groups: [group({ count: 10, Sv: 3, ptsPerModel: 10 })] });
  near(r.meanPoints, 50, 0.4, 'points removed');
  assert.equal(r.totalPoints, 100);
});

// ---------------------------------------------------------------------------
test('Hazardous (24.15): one hazard roll for each weapon SELECTED, also when the target is destroyed before it attacks', () => {
  // weapon 1 destroys the single 1-wound model every time (60 auto-hitting S8 attacks, no save);
  // the Hazardous weapon after it has nothing left to attack, but it was selected: 4 hazard rolls, each failing on 1-2
  const haz = weapon({ name: 'H', count: 4, kw: { hazardous: true } });
  const r = run({ weapons: [weapon({ count: 60, S: 8, kw: { torrent: true } }), haz], groups: [group({ count: 1 })] });
  near(r.pWipe, 1, 1e-9, 'destroyed by the first weapon');
  near(r.hazardMW, 4 / 3, 0.02, '4 hazard rolls, 1 mortal wound on 1-2');
  // a unit of MONSTER / VEHICLE models takes 3 for each failed roll (06.03)
  const big = run({ attackers: [{ name: 'A', mods: {}, allVehicleMonster: true, weapons: [haz] }], groups: pool() });
  near(big.hazardMW, 4, 0.05, '3 mortal wounds for each failed roll');
});

test('hit-roll conditions: Heavy (24.16), Damaged (24.39), an engaged Monster / Vehicle (17.03), Psychic (24.29)', () => {
  const hits = (w, amods = {}, dmods = {}) => run({ weapons: [weapon({ count: 60, ...w })], groups: pool(), amods, dmods }).steps.hits / 60;
  // Heavy: +1 to hit when no model moved more than 3" (the unit need not have stood still)
  near(hits({ kw: { heavy: true } }), 4 / 6, 0.005, 'BS3+ after a longer move');
  near(hits({ kw: { heavy: true } }, { heavyOk: true }), 5 / 6, 0.005, 'moved 3" or less: 2+');
  near(hits({ kw: { heavy: true } }, { stationary: true }), 5 / 6, 0.005, 'stationary qualifies too');
  near(hits({}, { heavyOk: true }), 4 / 6, 0.005, 'not a Heavy weapon: nothing');
  // Damaged: -1 to hit
  near(hits({}, { damaged: true }), 3 / 6, 0.005, 'a damaged model hits on 4+');
  near(hits({ kw: { heavy: true } }, { damaged: true, heavyOk: true }), 4 / 6, 0.005, '+1 and -1 cancel');
  // shooting at an engaged Monster / Vehicle: -1, but not with close-quarters weapons of a unit engaged with it
  near(hits({}, {}, { engagedMV: true }), 3 / 6, 0.005, 'into an engaged vehicle: 4+');
  near(hits({ kw: { cq: true } }, { engaged: true }, { engagedMV: true }), 4 / 6, 0.005, 'a pistol of the unit engaged with it: no penalty');
  near(hits({ kw: { cq: true } }, {}, { engagedMV: true }), 3 / 6, 0.005, 'a pistol from another unit: -1');
  near(hits({ melee: true }, {}, { engagedMV: true }), 4 / 6, 0.005, 'not for melee attacks');
  // modifiers still stop at -1 in total (02.02.01)
  near(hits({}, { damaged: true }, { engagedMV: true, hitMod: -1 }), 3 / 6, 0.005, 'three -1s: still -1');
  // Psychic: can ignore the harmful modifiers to BS / WS and to the hit roll - cover included
  near(hits({ kw: { psychic: true } }, { damaged: true }, { hitMod: -1, cover: true }), 4 / 6, 0.005, 'a psychic attack keeps its BS3+');
  near(hits({}, { damaged: true }, { hitMod: -1, cover: true }), 2 / 6, 0.005, 'the same without Psychic: cover (BS 4+) and -1: 5+');
});

test('close-quarters shooting (10.06): an engaged Monster / Vehicle has -1 to hit, except with a close-quarters weapon at a unit it is engaged with', () => {
  const hits = (w, amods = {}, dmods = {}) => run({ weapons: [weapon({ count: 60, ...w })], groups: pool(), amods, dmods }).steps.hits / 60;
  // a VEHICLE that is engaged and shoots the unit it is engaged with
  near(hits({ vm: true }, { engaged: true }), 3 / 6, 0.005, 'its battle cannon: BS3+ with -1');
  near(hits({ vm: true, kw: { cq: true } }, { engaged: true }), 4 / 6, 0.005, 'its close-quarters weapon at that unit: no penalty');
  // ... and one that shoots a unit it is NOT engaged with: -1 with every weapon, the close-quarters ones too
  near(hits({ vm: true }, { engaged: true, engagedOther: true }), 3 / 6, 0.005, 'another target: -1');
  near(hits({ vm: true, kw: { cq: true } }, { engaged: true, engagedOther: true }), 3 / 6, 0.005, 'a close-quarters weapon at another target: -1 as well');
  // models that are not MONSTER / VEHICLE fire their close-quarters weapons at the unit they are engaged with: no penalty
  near(hits({ kw: { cq: true } }, { engaged: true }), 4 / 6, 0.005, 'an infantry pistol in combat');
  // not engaged: nothing; melee: nothing
  near(hits({ vm: true }), 4 / 6, 0.005, 'an unengaged vehicle');
  near(hits({ vm: true, melee: true }, { engaged: true }), 4 / 6, 0.005, 'its melee attacks are not shooting');
  // with the -1 for shooting at an engaged MONSTER / VEHICLE (17.03) it is still -1 in total (02.02.01)
  near(hits({ vm: true }, { engaged: true }, { engagedMV: true }), 3 / 6, 0.005, 'vehicle against vehicle in combat: -1, not -2');
  near(hits({ vm: true, kw: { cq: true } }, { engaged: true }, { engagedMV: true }), 4 / 6, 0.005, 'close-quarters weapon at the engaged vehicle it fights: no penalty');
  near(hits({ vm: true, kw: { cq: true } }, { engaged: true, engagedOther: true }, { engagedMV: true }), 3 / 6, 0.005, 'close-quarters weapon at an engaged vehicle elsewhere: -1');
  // a Heavy weapon gets no +1 while its unit is engaged (24.16): the page clears heavyOk; -1 stands
  near(hits({ vm: true, kw: { heavy: true } }, { engaged: true }), 3 / 6, 0.005, 'Heavy, engaged: 4+');
});

test('saves: no ±1 limit on save-roll modifiers (02.02.01); Command Re-roll re-rolls one failed save in the phase (15.02)', () => {
  // 300 AP0 hits wounding automatically... 60 torrent S8 attacks vs T4: wound on 2+
  const unsaved = (dmods, groups = pool({ Sv: 5 })) => { const r = run({ weapons: [weapon({ count: 60, S: 8, kw: { torrent: true } })], groups, dmods }); return r.steps.unsaved / r.steps.wounds; };
  near(unsaved({}), 4 / 6, 0.01, 'Sv5+: 4 in 6 fail');
  near(unsaved({ saveMod: 1 }), 3 / 6, 0.01, '+1: 4+');
  near(unsaved({ saveMod: 2 }), 2 / 6, 0.01, '+2 is +2: 3+ (it was limited to +1)');
  // one re-roll: with a single wound, P(fail) = (4/6)^2
  const one = (dmods) => run({ weapons: [weapon({ count: 1, S: 8, kw: { torrent: true }, D: '1' })], groups: [group({ count: 1, Sv: 5 })], dmods });
  near(one({}).meanKills, (5 / 6) * (4 / 6), 0.01, 'one wound, Sv5+');
  near(one({ rerollOneSave: true }).meanKills, (5 / 6) * (4 / 6) * (4 / 6), 0.01, 'the failed save is re-rolled once');
  // only ONE save in the phase: with many wounds the effect is one model at most
  const many = (dmods) => run({ weapons: [weapon({ count: 30, S: 8, kw: { torrent: true } })], groups: pool({ Sv: 5 }), dmods }).meanKills;
  const d = many({}) - many({ rerollOneSave: true });
  assert.ok(d > 0.2 && d < 0.5, `one re-roll saves about a third of a model: ${d.toFixed(3)}`);
  // no save possible (AP beats it): the re-roll is not spent - nothing changes
  const noSave = (dmods) => run({ weapons: [weapon({ count: 30, S: 8, AP: -3, kw: { torrent: true } })], groups: pool({ Sv: 5 }), dmods }).meanKills;
  near(noSave({ rerollOneSave: true }), noSave({}), 1e-9, 'no save to re-roll');
});

// Turn chain: shoot -> charge -> fight

test('turn chain: casualties carry from shooting into the fight; charge odds; no fight when the charge cannot succeed', () => {
  // target: 10 x 1W, no save. Shooting: 6 attacks hitting on 3+, wounding on 2+ (S8 vs T4): 6*(2/3)*(5/6) = 3.333 kills.
  // Fight: 6 attacks WS3 S4 vs T4: 6*(2/3)*(1/2) = 2 kills (target never drops below 6 models here... mean stays 2 unless wiped)
  const def = { name: 'D', keywords: [], groups: [group({ count: 10 })], mods: {} };
  const shoot = { phase: 'shooting', attackers: [{ name: 'S', mods: {}, weapons: [weapon({ count: 6, S: 8 })] }], defender: def };
  const fight = { phase: 'fight', attackers: [{ name: 'F', mods: { charged: true }, weapons: [weapon({ count: 6, melee: true })] }], defender: def };
  // gap 2" -> needs 2+ -> always charges
  const sure = E.simulateChain({ shoot, fight, charge: { gap: 2 }, trials: TRIALS, seed: 7 });
  near(sure.meanShoot, 6 * (2 / 3) * (5 / 6), 0.03, 'shooting kills');
  near(sure.pChargeGivenSurvive, 1, 1e-9, 'gap 2" always makes it');
  near(sure.meanFight, 2, 0.03, 'fight kills on the survivors');
  near(sure.meanKills, sure.meanShoot + sure.meanFight, 1e-9, 'total = shooting + fight');
  near(sure.kills.reduce((a, b) => a + b, 0), 1, 1e-9, 'distribution sums to 1');
  // gap 9" -> needs 9+ on 2D6 = 10/36 (11.04: the target must be within the roll); with a re-roll 1-(26/36)^2
  const nine = E.simulateChain({ shoot: null, fight, charge: { gap: 9 }, trials: TRIALS, seed: 7 });
  assert.equal(nine.need, 9);
  near(nine.pCharge, 10 / 36, 0.01, '9+ to charge');
  near(nine.meanFight, 2 * 10 / 36, 0.03, 'fight only when the charge lands');
  const rr = E.simulateChain({ shoot: null, fight, charge: { gap: 9, reroll: true }, trials: TRIALS, seed: 7 });
  near(rr.pCharge, 1 - (26 / 36) ** 2, 0.01, 're-rolled charge');
  // modifiers add up (no ±1 limit on charge rolls): +2 turns the 9+ into a 7+
  const plus2 = E.simulateChain({ shoot: null, fight, charge: { gap: 9, mod: 2 }, trials: TRIALS, seed: 7 });
  near(plus2.pCharge, 21 / 36, 0.01, '9" with +2');
  // more than 12" away is not a charge target, even with a modifier that would reach
  const tooFar = E.simulateChain({ shoot: null, fight, charge: { gap: 12.5, mod: 2 }, trials: TRIALS, seed: 7 });
  assert.equal(tooFar.pCharge, 0, 'more than 12"');
  // gap 20" -> needs 18: never; total = shooting alone
  const far = E.simulateChain({ shoot, fight, charge: { gap: 20 }, trials: TRIALS, seed: 7 });
  assert.equal(far.pCharge, 0);
  assert.equal(far.meanFight, 0);
  near(far.meanKills, 6 * (2 / 3) * (5 / 6), 0.03, 'shooting only');
});

test('turn chain: a target destroyed by shooting is not charged; the damaged model carries over', () => {
  // 1 model with 6 W, no save. Shooting: 3 auto-hits (torrent) S8 D1 wounding on 2+: 2.5 W lost on average.
  // Fight: 10 attacks WS2+... D1: the fight finishes it more often when the shooting already hurt it.
  const def = { name: 'D', keywords: [], groups: [group({ count: 1, W: 6 })], mods: {} };
  const shoot = { phase: 'shooting', attackers: [{ name: 'S', mods: {}, weapons: [weapon({ count: 3, skill: null, S: 8, kw: { torrent: true } })] }], defender: def };
  const fight = { phase: 'fight', attackers: [{ name: 'F', mods: {}, weapons: [weapon({ count: 4, melee: true, skill: 2, S: 8 })] }], defender: def };
  const fightOnly = E.simulateChain({ shoot: null, fight, charge: { gap: 2 }, trials: TRIALS, seed: 3 });
  const chained = E.simulateChain({ shoot, fight, charge: { gap: 2 }, trials: TRIALS, seed: 3 });
  assert.ok(chained.pWipe > fightOnly.pWipe + 0.2, `damage carried over: ${chained.pWipe} vs ${fightOnly.pWipe}`);
  // 6 W from 3 shots is impossible, so shooting never wipes it
  assert.equal(chained.pWipeShoot, 0);
  const big = { ...shoot, attackers: [{ name: 'S', mods: {}, weapons: [weapon({ count: 12, skill: null, S: 8, D: '3', kw: { torrent: true } })] }] };
  const overkill = E.simulateChain({ shoot: big, fight, charge: { gap: 2 }, trials: 20000, seed: 3 });
  assert.ok(overkill.pWipeShoot > 0.99);
  assert.ok(overkill.pCharge < 0.01, 'nothing left to charge');
});


// ---------------------------------------------------------------------------
// The exchange: what the turn costs the charging unit

test('exchange: the target fights back with the models it has left; a destroyed target does not', () => {
  // my unit: 10 x 1W, no save. Target: 10 x 1W, no save.
  // My fight: 10 weapons, 1 attack each, hitting on 3+ and wounding on 2+ (S8 v T4): 10 * 2/3 * 5/6 = 5.56 kills
  // Fight back: each surviving model has 1 weapon, 1 attack, 3+ / 2+: 0.556 kills a model -> (10 - 5.56) * 0.556 = 2.47
  const mine = { name: 'M', keywords: [], groups: [group({ count: 10 })], mods: {} };
  const tgt = { name: 'T', keywords: [], groups: [group({ count: 10 })], mods: {} };
  const w = (o = {}) => weapon({ count: 10, melee: true, S: 8, ...o });
  const fight = { phase: 'fight', attackers: [{ name: 'M', mods: { charged: true }, weapons: [w()] }], defender: tgt };
  const back = { phase: 'fight', attackers: [{ name: 'T', mods: {}, weapons: [w()] }], defender: mine };
  const r = E.simulateChain({ shoot: null, fight, back, charge: { gap: 2 }, trials: TRIALS, seed: 5 });
  near(r.meanFight, 10 * (2 / 3) * (5 / 6), 0.03, 'my fight');
  near(r.own.meanBack, (10 - 10 * (2 / 3) * (5 / 6)) * (2 / 3) * (5 / 6), 0.04, 'the fight back comes from the survivors only');
  near(r.own.meanLost, r.own.meanBack, 1e-9, 'no overwatch, no Deadly Demise: all losses are from the fight back');
  assert.equal(r.own.totalModels, 10);
  near(r.own.lost.reduce((a, b) => a + b, 0), 1, 1e-9, 'distribution of my losses sums to 1');
  // without `back` nothing is reported for my unit (as before 1.103)
  assert.equal(E.simulateChain({ shoot: null, fight, charge: { gap: 2 }, trials: 2000, seed: 5 }).own, null);
  // a target wiped out by the charge does not strike: 60 attacks at 10 models
  const wipe = E.simulateChain({ shoot: null, fight: { ...fight, attackers: [{ name: 'M', mods: {}, weapons: [w({ count: 60, kw: { torrent: true } })] }] }, back, charge: { gap: 2 }, trials: 5000, seed: 5 });
  assert.ok(wipe.pWipe > 0.999 && wipe.own.meanBack < 0.01, `${wipe.pWipe} / ${wipe.own.meanBack}`);
  // a failed charge: no fight, no fight back
  const far = E.simulateChain({ shoot: null, fight, back, charge: { gap: 20 }, trials: 2000, seed: 5 });
  assert.deepEqual([far.pCharge, far.meanFight, far.own.meanLost], [0, 0, 0]);
});

test('exchange: Fire Overwatch comes first (15.08) - the models it removes do not attack', () => {
  const mine = { name: 'M', keywords: [], groups: [group({ count: 10 })], mods: {} };
  const tgt = { name: 'T', keywords: [], groups: [group({ count: 10 })], mods: {} };
  const fight = { phase: 'fight', attackers: [{ name: 'M', mods: { charged: true }, weapons: [weapon({ count: 10, melee: true, S: 8 })] }], defender: tgt };
  // overwatch: 36 shots, hitting on unmodified 6s only, wounding on 2+: 36 * 1/6 * 5/6 = 5 of my 10 models
  const overwatch = { phase: 'shooting', attackers: [{ name: 'T', mods: { overwatch: true }, weapons: [weapon({ count: 36, S: 8 })] }], defender: mine };
  const r = E.simulateChain({ shoot: null, fight, overwatch, charge: { gap: 2 }, trials: TRIALS, seed: 9 });
  near(r.own.meanOverwatch, 36 * (1 / 6) * (5 / 6), 0.04, 'overwatch kills');
  // my fight is made by the survivors: (10 - 5) * 2/3 * 5/6 = 2.78 instead of 5.56
  near(r.meanFight, (10 - 5) * (2 / 3) * (5 / 6), 0.05, 'half the unit, half the attacks');
  // torrent overwatch that wipes the unit stops the charge
  const stop = E.simulateChain({ shoot: null, fight, overwatch: { ...overwatch, attackers: [{ name: 'T', mods: { overwatch: true }, weapons: [weapon({ count: 60, S: 8, kw: { torrent: true } })] }] }, charge: { gap: 2 }, trials: 3000, seed: 9 });
  assert.ok(stop.own.pWipe > 0.999 && stop.pCharge < 0.001 && stop.own.pStoppedByOverwatch > 0.999, JSON.stringify([stop.own.pWipe, stop.pCharge]));
  // attached leaders keep their weapons while the bodyguard dies: 5 bodyguard models + 1 character
  const led = { name: 'M', keywords: [], groups: [group({ count: 5, name: 'body' }), group({ count: 1, name: 'boss', character: true })], mods: {} };
  const ledFight = { phase: 'fight', attackers: [{ name: 'M', mods: {}, weapons: [weapon({ count: 5, melee: true, S: 8, kw: { torrent: true } }), weapon({ name: 'boss', count: 1, melee: true, A: '6', S: 8, kw: { torrent: true }, lead: true })] }], defender: { ...tgt, groups: [group({ count: 40 })] } };
  // overwatch that kills the 5 bodyguard models and stops there (5 mortal-wound-like hits: 5 torrent S8 attacks at 2+)
  const ow5 = { phase: 'shooting', attackers: [{ name: 'T', mods: { overwatch: true }, weapons: [weapon({ count: 30, S: 8, kw: { torrent: true } })] }], defender: { ...led, groups: [group({ count: 5, name: 'body' }), group({ count: 1, name: 'boss', character: true, W: 99 })] } };
  const lr = E.simulateChain({ shoot: null, fight: ledFight, overwatch: ow5, charge: { gap: 2 }, trials: 3000, seed: 9 });
  near(lr.meanFight, 6 * (5 / 6), 0.1, 'the bodyguard is gone, the character still makes its 6 attacks');
});

test('exchange: Deadly Demise (24.08) - a D6 for each model destroyed next to my unit; on a 6, X mortal wounds', () => {
  const mine = { name: 'M', keywords: [], groups: [group({ count: 10 })], mods: {} };
  const tank = { name: 'T', keywords: ['VEHICLE'], groups: [group({ count: 1, W: 1 })], mods: {} };
  const fight = { phase: 'fight', attackers: [{ name: 'M', mods: {}, weapons: [weapon({ count: 30, melee: true, S: 8, kw: { torrent: true } })] }], defender: tank };
  const back = { phase: 'fight', attackers: [{ name: 'T', mods: {}, weapons: [weapon({ count: 1, melee: true })] }], defender: mine };
  const r = E.simulateChain({ shoot: null, fight, back, demise: '3', charge: { gap: 2 }, trials: TRIALS, seed: 4 });
  assert.ok(r.pWipe > 0.999);
  near(r.own.meanDemise, 3 / 6, 0.02, 'one model destroyed: 1 in 6 that 3 mortal wounds remove 3 one-wound models');
  near(r.own.meanBack, 0, 1e-9, 'the destroyed tank does not fight back');
  near(E.simulateChain({ shoot: null, fight, back, demise: 'D3', charge: { gap: 2 }, trials: TRIALS, seed: 4 }).own.meanDemise, 2 / 6, 0.02, 'Deadly Demise D3');
});

test('cover per attacker (13.08): two units, the target has cover against one of them only', () => {
  // 20 shots at BS3+ each: 2/3 hit in the open, 1/2 against cover -> 13.333 + 10 = 23.333 hits
  const atk = (cover) => ({ name: 'A', mods: {}, weapons: [weapon({ count: 20 })], ...(cover == null ? {} : { cover }) });
  const r = run({ attackers: [atk(false), atk(true)], groups: pool(), dmods: { cover: false } });
  near(r.steps.hits, 23.333, 0.1, 'one open, one in cover');
  // an attacker's own setting wins over the defender's either way
  const r2 = run({ attackers: [atk(false), atk(null)], groups: pool(), dmods: { cover: true } });
  near(r2.steps.hits, 23.333, 0.1, 'defender in cover, the first attacker sees it in the open');
});
