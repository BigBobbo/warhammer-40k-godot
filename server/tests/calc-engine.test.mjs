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

test('saves: invulnerable uses the unmodified roll, armour takes AP', () => {
  // AP-3 vs Sv3 InSv4 -> 4+ invuln: fail 1/2
  const r = run({ weapons: [weapon({ count: 60, S: 8, AP: -3, kw: { torrent: true } })], groups: pool({ Sv: 3, InSv: 4 }) });
  near(r.steps.unsaved / 60, (5 / 6) * 0.5, 0.005, 'unsaved');
  // natural 1 always fails even with a +1 save modifier on a 2+
  const r2 = run({ weapons: [weapon({ count: 60, S: 8, kw: { torrent: true } })], groups: pool({ Sv: 2 }), dmods: { saveMod: 1 } });
  near(r2.steps.unsaved / 60, (5 / 6) / 6, 0.004, 'nat 1');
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
  // Precision: damage goes to the character first
  const r2 = run({ weapons: [{ ...w, kw: { torrent: true, precision: true } }], groups, trials: 20000 });
  near(r2.groupKills[1].mean, 0.4019, 0.01, 'leader killed (P(5 of 5 wound) = (5/6)^5)');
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
