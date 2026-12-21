// Combat Calc mission forecast — 11e primary / secondary scoring, caps, deck.
// Run: node --test server/tests/calc-forecast.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const F = await import(new URL('../public/calc/forecast.mjs', import.meta.url).href);
const M = await import(new URL('../public/calc/missions-11e.mjs', import.meta.url).href);

const u = (name, o = {}) => ({ name, models: 5, ...o });
const ARMY_A = F.armyProfile([u('GH', { models: 10 }), u('Termies', { models: 12, characters: 2, charactersW4: 2 }), u('Caladius', { models: 1, w10: 1 }), u('Outriders', { fast: true }), u('Scouts', { reserves: true })]);
const ARMY_B = F.armyProfile([u('Boyz', { models: 21, bodyguardModels: 20, characters: 1, charactersW4: 1 }), u('Meganobz', { models: 3 }), u('Flash Gitz')]);
const OBJS = [{ id: 'hA', cls: 'home', side: 'A' }, { id: 'eA', cls: 'exp', side: 'A' }, { id: 'c', cls: 'central', side: null }, { id: 'eB', cls: 'exp', side: 'B' }, { id: 'hB', cls: 'home', side: 'B' }];
const planAll = (cells) => Object.fromEntries([1, 2, 3, 4, 5].map(r => [r, typeof cells === 'function' ? cells(r) : cells]));
// fixed mode with no cards = no secondaries; killRate 0 = no kills: primary only
// a typical 13-unit tournament list (for the statistical tests: small test armies wipe each other out)
const big = (name, pts, o = {}) => ({ name, models: 5, points: pts, ...o });
const BIG = () => F.armyProfile([
  big('Warlord', 110, { models: 1, characters: 1, charactersW4: 1 }), big('Leader + squad', 260, { models: 11, characters: 1, charactersW4: 1, bodyguardModels: 10 }),
  big('Battleline 1', 160, { models: 10 }), big('Battleline 2', 160, { models: 10 }), big('Horde', 200, { models: 20, bodyguardModels: 20 }),
  big('Elite 1', 190), big('Elite 2', 190), big('Fast 1', 120, { fast: true }), big('Fast 2', 120, { fast: true }),
  big('Tank 1', 190, { models: 1, w10: 1 }), big('Tank 2', 180, { models: 1, w10: 1 }), big('Scouts', 70, { reserves: true }), big('Cheap', 50),
]);
const quiet = (mission, army) => ({ mission, army, mode: 'fixed', fixed: [], killRate: 0, battleReady: false });
const SURE = { home: 1, other: 1 }; // the plan happens exactly

test('data: 18 secondaries (4 usable as Fixed) and 25 primaries; 11e caps', () => {
  assert.equal(M.SECONDARIES.length, 18);
  assert.deepEqual(M.FIXED_IDS.sort(), ['a-grievous-blow', 'assassination', 'bring-it-down', 'engage-on-all-fronts']);
  assert.equal(Object.keys(M.PRIMARIES).length, 25);
  assert.deepEqual([M.RULES.primaryCap, M.RULES.primaryRoundCap, M.RULES.secondaryCap, M.RULES.secondaryRoundCap, M.RULES.battleReady], [45, 15, 45, 15, 10]);
});

test('Battlefield Dominance: exact VP from a fixed plan, 15 per round and 45 total caps', () => {
  // A holds home + both expansions + centre... (4); B holds its home (1)
  const plan = planAll({ hA: 'A', eA: 'A', c: 'A', eB: 'A', hB: 'B' });
  const r = F.forecast({ players: { A: quiet('Battlefield Dominance', ARMY_A), B: quiet('Battlefield Dominance', ARMY_B) }, objectives: OBJS, plan, first: 'A', trials: 20, confidence: SURE });
  // A: R1 2 (more); R2 3*4 + 2*3 = 18 + 2 -> capped 15; R3, R4 18 -> 15, 15 (=47 -> total cap 45)
  assert.deepEqual(r.A.prim.map(Math.round), [2, 15, 15, 13, 0]);
  // B: home only: R2-R5 3 VP each (no non-home bonus)
  assert.deepEqual(r.B.prim.map(Math.round), [0, 3, 3, 3, 3]);
  assert.equal(r.A.mean, 45);
  assert.equal(r.pWinA, 1);
});

test('Outmanoeuvre: 10 VP for the enemy home every turn, per-objective VP by round', () => {
  const plan = planAll({ hA: 'A', eA: 'A', c: 'B', eB: 'B', hB: 'A' });
  const r = F.forecast({ players: { A: quiet('Outmanoeuvre', ARMY_A), B: quiet('Outmanoeuvre', ARMY_B) }, objectives: OBJS, plan, first: 'B', trials: 10, confidence: SURE });
  // A non-home: eA + hB = 2. R1: 10 + 4*2 = 18 -> 15; R2-3: 10 + 5*2 -> 15; R4-5: 10 + 6*2 -> 15 (total cap 45)
  assert.deepEqual(r.A.prim.map(Math.round), [15, 15, 15, 0, 0]);
  // B non-home: c + eB = 2: R1 8, R2 10, R3 10, R4 12 -> 40, R5 12 -> capped at 45: 5
  assert.deepEqual(r.B.prim.map(Math.round), [8, 10, 10, 12, 5]);
});

test('Immovable Object: central for 3 VP every turn, 5 VP per non-home objective from round 2', () => {
  const plan = planAll({ hA: 'A', eA: 'B', c: 'A', eB: 'B', hB: 'B' });
  const r = F.forecast({ players: { A: quiet('Immovable Object', ARMY_A), B: quiet('Battlefield Dominance', ARMY_B) }, objectives: OBJS, plan, trials: 10, confidence: SURE });
  assert.deepEqual(r.A.prim.map(Math.round), [3, 8, 8, 8, 8]);
});

test('Gather Intel: an objective is extracted from once (the operation marker stays), the opponent\'s home objective too', () => {
  // Extract Intelligence: "UNITS: One unit within range of one objective (excluding your home objective) that does not
  // have any of your operation markers within range of it." "EFFECT: Place one of your operation markers within range
  // of that objective." FAQ: "If it doesn't [say how], you cannot remove operation markers."
  const run = (cells) => F.forecast({ players: { A: { ...quiet('Gather Intel', ARMY_A), actionP: 1 }, B: { ...quiet('Gather Intel', ARMY_B), actionP: 0 } }, objectives: OBJS,
    plan: planAll({ hA: 'B', eA: 'B', c: 'B', eB: 'B', hB: 'B', ...cells }), first: 'A', trials: 20, confidence: SURE }).A;
  // home + expansion + centre: R1 6 (centre); R2 4 + 7 + 7 = 18 -> 15; then 4 a round (both are marked). Two markers: no end-of-battle VP
  const three = run({ hA: 'A', eA: 'A', c: 'A' });
  assert.deepEqual(three.prim.map(Math.round), [6, 15, 4, 4, 4], 'it was 6 / 15 / 15 / 9 / 0: 7 VP for the same objectives turn after turn');
  assert.equal(Math.round(three.primEnd), 0);
  // the centre alone: one extraction in the whole battle
  assert.deepEqual(run({ c: 'A' }).prim.map(Math.round), [6, 11, 4, 4, 4]);
  // their home objective is not my home objective: it can be extracted from, and its marker pays 5 VP at the end
  const deep = run({ hB: 'A' });
  assert.deepEqual(deep.prim.map(Math.round), [0, 11, 4, 4, 4]);
  assert.equal(Math.round(deep.primEnd), 5, '"One of your operation markers is within range of your opponent\'s home objective. 5VP"');
  // three markers by the end: "Three or more of your operation markers are on the battlefield. 5VP" (and 5 for their home)
  const wide = run({ eA: 'A', c: 'A', hB: 'A' });
  assert.deepEqual(wide.prim.map(Math.round), [6, 15, 4, 4, 4]);
  assert.equal(Math.round(wide.primEnd), 10);
  // my own home objective is never extracted from
  assert.deepEqual(run({ hA: 'A' }).prim.map(Math.round), [0, 0, 0, 0, 0]);
});

test('end-of-battle VP are not under the 15 VP per round limit (Event Companion FAQ), only the 45 VP maximum', () => {
  // Punishment: 4 VP for a non-home objective + 5 VP for more objectives = 9 a round from R2; end of battle 8 VP for their home
  const all = planAll({ hA: 'A', eA: 'A', c: 'A', eB: 'A', hB: 'A' });
  const r = F.forecast({ players: { A: quiet('Punishment', ARMY_A), B: quiet('Punishment', ARMY_B) }, objectives: OBJS, plan: all, first: 'A', trials: 10, confidence: SURE });
  assert.deepEqual(r.A.prim.map(Math.round), [0, 9, 9, 9, 9], 'per-round VP');
  assert.equal(Math.round(r.A.primEnd), 8, 'the 8 VP end-of-battle bonus is not cut by the round limit');
  assert.equal(r.A.mean, 44);
  // Outmanoeuvre is at 15 a round and 45 by round 3: nothing can go over 45
  const o = F.forecast({ players: { A: quiet('Vanguard Operation', ARMY_A), B: quiet('Vanguard Operation', ARMY_B) }, objectives: OBJS, plan: all, first: 'A', trials: 200, confidence: SURE });
  assert.ok(o.A.mean <= 45 + 1e-9, `primary maximum holds: ${o.A.mean}`);
});

test('kills drive kill primaries and secondaries; caps hold for every game', () => {
  const pl = (army) => ({ mission: 'Meatgrinder', army, killRate: 2, mode: 'tactical' });
  const r = F.forecast({ players: { A: pl(ARMY_A), B: pl(ARMY_B) }, objectives: OBJS, plan: planAll({ hA: 'A', hB: 'B', eA: 'c', eB: 'c', c: 'c' }), trials: 1500 });
  for (const X of ['A', 'B']) {
    assert.ok(r[X].prim.every(v => v <= 15 + 1e-9) && r[X].sec.every(v => v <= 15 + 1e-9), 'per-round caps');
    assert.ok(r[X].hist.findLastIndex(p => p > 0) <= 100, 'never above 100 VP');
    assert.ok(r[X].prim[0] > 1.5, `round-1 kills score (${r[X].prim[0]})`);
  }
  for (const l of r.lead) assert.ok(Math.abs(l.A + l.B + l.tie - 1) < 1e-9);
  assert.ok(Math.abs(r.pWinA + r.pWinB + r.pDraw - 1) < 1e-9);
});

test('dead cards: no targets in the enemy army -> card is dead and never scores', () => {
  assert.equal(F.cardDead('bring-it-down', ARMY_B), true, 'no W10+ Orks here');
  assert.equal(F.cardDead('bring-it-down', ARMY_A), false);
  assert.equal(F.cardDead('a-grievous-blow', ARMY_B), false, '20 Boyz');
  assert.equal(F.cardDead('a-grievous-blow', ARMY_A), true);
  const r = F.forecast({ players: { A: { mission: 'Meatgrinder', army: ARMY_A, killRate: 2 }, B: { mission: 'Meatgrinder', army: ARMY_B, killRate: 2 } }, objectives: OBJS, plan: planAll({}), trials: 800 });
  assert.equal(r.A.cards['bring-it-down'], undefined, 'A never holds a dead Bring It Down');
  assert.ok((r.B.cards['bring-it-down']?.perDraw ?? 0) > 1, 'B can kill the Caladius');
});

test('deck: next-draw odds and a known hand / used pile carried into the forecast', () => {
  const odds = F.nextDrawOdds(['a', 'b', 'c', 'd']);
  assert.equal(odds.a, 0.5);
  const start = { hand: ['secure-no-mans-land'], used: ['no-prisoners', 'assassination'], primary: 10, secondary: 8 };
  const plan = planAll({ hA: 'A', eA: 'A', c: 'A', eB: 'B', hB: 'B' });
  const r = F.forecast({ players: { A: { mission: 'Battlefield Dominance', army: ARMY_A, killRate: 1, start }, B: { mission: 'Battlefield Dominance', army: ARMY_B, killRate: 1 } }, objectives: OBJS, plan, startRound: 3, trials: 600 });
  assert.equal(r.A.cards['assassination'], undefined, 'used cards are out of the deck');
  assert.ok(r.A.mean >= 10 + 8 + 10, 'the current score carries over');
  assert.deepEqual(r.A.prim.slice(0, 2), [0, 0], 'rounds already played are not re-simulated');
  // (1.155.0) the score the turns start from: the tracker's VP plus Battle Ready; a turn's VP = its score less the one before
  assert.deepEqual(r.startVp, { A: 10 + 8 + 10, B: 10 });
  const t = r.turns.filter(Boolean);
  assert.equal(t[0].round, 3);
  for (const [i, x] of t.entries()) for (const X of ['A', 'B']) assert.ok(x[X] - (i ? t[i - 1][X] : r.startVp[X]) >= -1e-9, `${X} loses VP in turn ${i}`);
  assert.ok(Math.abs(t.at(-1).A - r.A.mean) < 1e-9, 'the last turn ends on the final score');
});

test('plan uncertainty: planned objectives are sometimes lost, so one extra objective helps but does not decide everything', () => {
  // two equal armies: the plan is what differs
  const plan = planAll(r => ({ hA: 'A', hB: 'B', eA: r >= 2 ? 'A' : 'c', eB: r >= 2 ? 'B' : 'c', c: 'c' }));
  const more = planAll(r => ({ hA: 'A', hB: 'B', eA: r >= 2 ? 'A' : 'c', eB: r >= 2 ? 'B' : 'c', c: r >= 2 ? 'A' : 'c' }));
  const pl = () => ({ mission: 'Immovable Object', army: BIG(), killRate: 1.3 });
  const base = F.forecast({ players: { A: pl(), B: pl() }, objectives: OBJS, plan, trials: 3000 });
  const up = F.forecast({ players: { A: pl(), B: pl() }, objectives: OBJS, plan: more, trials: 3000 });
  assert.ok(Math.abs(base.pWinA - 0.5) < 0.05, `equal armies, mirrored plan: ${base.pWinA}`);
  assert.ok(up.pWinA > base.pWinA + 0.08, `${base.pWinA} -> ${up.pWinA}`);
  assert.ok(up.pWinA < 0.9, `not a certainty: ${up.pWinA}`);
  assert.ok(up.A.primMean > base.A.primMean + 2 && up.B.primMean < base.B.primMean - 1, `more primary for A, less for B: ${base.A.primMean}/${base.B.primMean} -> ${up.A.primMean}/${up.B.primMean}`);
});

test('deterministic for a seed', () => {
  const P = { players: { A: { mission: 'Meatgrinder', army: ARMY_A }, B: { mission: 'Punishment', army: ARMY_B } }, objectives: OBJS, plan: planAll({}), trials: 300, seed: 7 };
  assert.deepEqual(F.forecast(P).A.hist, F.forecast(P).A.hist);
});

test('your estimate of a card: the forecast gives it exactly that VP if drawn (it pays its max with estimate / max odds)', () => {
  assert.ok(M.SECONDARIES.every(c => c.max === 5), 'every 11e tactical secondary pays at most 5 VP when it scores');
  const pl = (army, vpEst, killRate = 0) => ({ mission: 'Battlefield Dominance', army, killRate, vpEst });
  const plan = planAll({ hA: 'A', hB: 'B', eA: 'A', eB: 'B', c: 'c' });
  // no losses: exactly the estimate
  const r = F.forecast({ players: { A: pl(ARMY_A, { assassination: 3, 'no-prisoners': 0 }), B: pl(ARMY_B) }, objectives: OBJS, plan, trials: 4000 });
  const a = r.A.cards.assassination;
  assert.ok(Math.abs(a.perDraw - 3) < 0.2, `Assassination ${a.perDraw}`);
  assert.ok(Math.abs(a.quickRate - 0.6) < 0.04, `scores at its first chance in 3/5 of draws: ${a.quickRate}`);
  assert.equal(r.A.cards['no-prisoners']?.perDraw ?? 0, 0, 'estimate 0 = never scores');
  // in a real game (units are destroyed): still close to the estimate; a little less, because
  // a card drawn after your army is gone cannot be scored
  const g = F.forecast({ players: { A: pl(BIG(), { 'behind-enemy-lines': 3 }, 1.3), B: pl(BIG(), {}, 1.3) }, objectives: OBJS, plan, trials: 4000 });
  const b = g.A.cards['behind-enemy-lines'];
  assert.ok(b.perDraw > 2.6 && b.perDraw <= 3.1, `Behind Enemy Lines with losses: ${b.perDraw}`);
  // what a card pays (perDraw) is not cut by the 15-per-round / 45 VP limits; what it adds (perDrawNet) is
  assert.ok(b.perDrawNet <= b.perDraw + 1e-9, `${b.perDrawNet} <= ${b.perDraw}`);
});

test('kills from the calculator: same pace as the calibrated rate, tough units last, a what-if multiplier', () => {
  const names = BIG().units.map(x => x.name);
  const table = (f) => Object.fromEntries(names.map(a => [a, Object.fromEntries(names.map(d => [d, typeof f === 'function' ? f(a, d) : f]))]));
  const plan = planAll(r => ({ hA: 'A', hB: 'B', eA: r >= 2 ? 'A' : 'c', eB: r >= 2 ? 'B' : 'c', c: 'c' }));
  const pl = (o = {}) => ({ mission: 'Battlefield Dominance', army: BIG(), killRate: null, ...o });
  const run = (fa, fb, o = {}) => F.forecast({ players: { A: pl(o.A), B: pl(o.B) }, objectives: OBJS, plan, trials: 3000, seed: 11, fracs: { A: table(fa), B: table(fb) } });
  // every unit removes a third of its best target: 13 x 1/3 x 0.3 delivered = 1.3 units a turn
  const calc = run(1 / 3, 1 / 3);
  const rate = F.forecast({ players: { A: pl({ killRate: 1.3 }), B: pl({ killRate: 1.3 }) }, objectives: OBJS, plan, trials: 3000, seed: 11 });
  assert.ok(Math.abs(calc.A.mean - rate.A.mean) < 3, `mean VP ${calc.A.mean} vs ${rate.A.mean}`);
  assert.ok(Math.abs(calc.A.unitsLeft[4] - rate.A.unitsLeft[4]) < 0.8, `units left ${calc.A.unitsLeft[4]} vs ${rate.A.unitsLeft[4]}`);
  // B's two tanks are almost immune (2% a hit): A scores Bring It Down far less often
  const toughTanks = run((a, d) => (d.startsWith('Tank') ? 0.02 : 1 / 3), 1 / 3);
  assert.ok(toughTanks.A.cards['bring-it-down'].scoreRate < calc.A.cards['bring-it-down'].scoreRate / 2, `${toughTanks.A.cards['bring-it-down'].scoreRate} vs ${calc.A.cards['bring-it-down'].scoreRate}`);
  // an army that cannot hurt the enemy at all loses its units and the game
  const harmless = run(0, 1 / 3);
  assert.ok(harmless.pWinA < 0.1 && harmless.B.unitsLeft[4] > 12.9, `${harmless.pWinA}, B keeps ${harmless.B.unitsLeft[4]} units`);
  // "trade harder": 50% more damage raises the win chance
  const harder = run(1 / 3, 1 / 3, { A: { killMul: 1.5 } });
  assert.ok(harder.pWinA > calc.pWinA + 0.08, `${calc.pWinA} -> ${harder.pWinA}`);
});

test('real-game card rates: used for position cards by battle round, your own rating replaces them', () => {
  assert.deepEqual(M.REAL_RATES['behind-enemy-lines'].by, [0.14, 0.55, 0.63, 0.63, 0.69]);
  assert.deepEqual(F.defaultCardRate('behind-enemy-lines', 3), { p: 0.63, from: 'real' });
  assert.deepEqual(F.defaultCardRate('beacon', 3), { p: 0.5, from: 'none' }, 'no equivalent 10th edition card');
  const plan = planAll({ hA: 'A', hB: 'B', eA: 'A', eB: 'B', c: 'c' });
  const pl = (rate) => ({ mission: 'Battlefield Dominance', army: BIG(), killRate: 0, rate });
  const dflt = F.forecast({ players: { A: pl({}), B: pl({}) }, objectives: OBJS, plan, trials: 3000 });
  const never = F.forecast({ players: { A: pl({ 'behind-enemy-lines': 0 }), B: pl({}) }, objectives: OBJS, plan, trials: 3000 });
  assert.ok(dflt.A.cards['behind-enemy-lines'].scoreRate > 0.75, `kept until scored: ${dflt.A.cards['behind-enemy-lines'].scoreRate}`);
  assert.equal(never.A.cards['behind-enemy-lines']?.perDraw ?? 0, 0, 'your rating 0 = never');
});

test('cards in hand: followed from the current turn (how often each still scores, and for how much)', () => {
  const plan = planAll({ hA: 'A', hB: 'B', eA: 'A', eB: 'B', c: 'c' });
  const pl = (o = {}) => ({ mission: 'Battlefield Dominance', army: BIG(), killRate: 1.3, ...o });
  const run = (startA, { P: _p, ...extra } = {}) => F.forecast({ players: { A: pl({ start: { hand: ['bring-it-down', 'behind-enemy-lines'], used: [], primary: 12, secondary: 5, ...startA }, ...extra }), B: pl() }, objectives: OBJS, plan, first: 'A', startRound: 3, startTurn: 0, trials: 3000, ...(_p ?? {}) });
  const r = run({});
  const bid = r.A.cards['bring-it-down'], bel = r.A.cards['behind-enemy-lines'];
  assert.equal(bid.drawRate, 1, 'a card in hand counts as drawn in every game');
  assert.ok(bid.scoreRate > 0.3 && bid.scoreRate < 1, `two tanks to kill in three rounds: ${bid.scoreRate}`);
  assert.ok(Math.abs(bid.perDraw - 5 * bid.scoreRate) < 1e-9, 'Bring It Down pays 5 VP when it scores');
  assert.ok(bel.scoreRate > 0.3 && bel.scoreRate <= 1, `Behind Enemy Lines from round 3: ${bel.scoreRate}`);
  // both tanks are already destroyed: the card in hand has no targets and never scores
  const P2 = F.forecast({ players: { A: pl({ start: { hand: ['bring-it-down'], used: [], primary: 12, secondary: 5 } }), B: pl({ start: { destroyed: ['Tank 1', 'Tank 2'] } }) }, objectives: OBJS, plan, first: 'A', startRound: 3, startTurn: 0, trials: 800 });
  assert.equal(P2.A.cards['bring-it-down'].scoreRate, 0, 'no W10+ model left');
  assert.equal(P2.A.cards['bring-it-down'].drawRate, 1);
  // the two cards in hand ARE this turn's draw: the forecast does not draw two more this turn
  const drew = run({}, { P: { startDrawn: 2 } });
  const cardsSeen = (res) => Object.values(res.A.cards).reduce((a, c) => a + c.drawRate, 0);
  assert.ok(Math.abs((cardsSeen(r) - cardsSeen(drew)) - 2) < 0.25, `two fewer cards come up: ${cardsSeen(r)} vs ${cardsSeen(drew)}`);
  assert.ok(drew.A.secMean < r.A.secMean - 1, `so fewer secondary VP: ${drew.A.secMean} vs ${r.A.secMean}`);
  // my own estimate applies to a card that is already in my hand
  const sure = run({}, { vpEst: { 'behind-enemy-lines': 5, 'bring-it-down': 0 } });
  assert.ok(sure.A.cards['behind-enemy-lines'].scoreRate > 0.97, `estimate = max: ${sure.A.cards['behind-enemy-lines'].scoreRate}`);
  assert.equal(sure.A.cards['bring-it-down'].scoreRate, 0, 'estimate 0 = never');
  assert.ok(sure.A.secMean > run({}, { vpEst: { 'behind-enemy-lines': 0, 'bring-it-down': 0 } }).A.secMean + 3, 'and it moves the forecast');
});

test('Fixed or Tactical: Fixed cards are active all battle, pay per kill and stop at 20 VP each', () => {
  const plan = planAll({ hA: 'A', hB: 'B', eA: 'A', eB: 'B', c: 'c' });
  const pl = (o = {}) => ({ mission: 'Battlefield Dominance', army: BIG(), killRate: 1.3, ...o });
  const run = (modeA) => F.forecast({ players: { A: pl(modeA), B: pl() }, objectives: OBJS, plan, trials: 3000 });
  const tac = run({ mode: 'tactical' });
  // BIG has 2 CHARACTER models with W4+ (4 VP each) and 2 models with W10+ (4 VP each): 16 VP at most
  const fix = run({ mode: 'fixed', fixed: ['assassination', 'bring-it-down'] });
  assert.ok(fix.A.secMean > 3 && fix.A.secMean <= 16, `Fixed kill cards: ${fix.A.secMean}`);
  assert.ok(fix.A.p90 - fix.A.prim.reduce((a, b) => a + b, 0) <= 45, 'never above the limits');
  assert.ok(tac.A.secMean > fix.A.secMean + 5, `Tactical scores more against an army with few targets: ${tac.A.secMean} vs ${fix.A.secMean}`);
  // a tank company: Bring It Down as Fixed pays 4 VP a tank, but never more than 20
  const tanks = F.armyProfile(Array.from({ length: 9 }, (_, i) => big(`Tank ${i}`, 180, { models: 1, w10: 1 })));
  const many = F.forecast({ players: { A: pl({ mode: 'fixed', fixed: ['bring-it-down', 'assassination'], killRate: 3 }), B: { mission: 'Battlefield Dominance', army: tanks, killRate: 0.3 } }, objectives: OBJS, plan, trials: 600 });
  assert.ok(many.A.secMean > 12 && many.A.secMean <= 20 + 1e-9, `9 tanks: ${many.A.secMean}`);
  assert.equal(many.A.cards.assassination?.perDraw ?? 0, 0, 'no characters to kill');
});

test('Assassination: with every enemy CHARACTER destroyed it scores 5 VP (no "when drawn" discard); Bring It Down with no target is redrawn', () => {
  const plan = planAll({ hA: 'A', hB: 'B', eA: 'A', eB: 'B', c: 'c' });
  const pl = (o = {}) => ({ mission: 'Battlefield Dominance', army: BIG(), killRate: 0, ...o });
  // round 4, no more kills; both of B's CHARACTER units and both tanks are already destroyed
  const lost = { destroyed: ['Warlord', 'Leader + squad', 'Tank 1', 'Tank 2'] };
  const held = F.forecast({ players: { A: pl({ start: { hand: ['assassination'], used: [], primary: 20, secondary: 10 } }), B: pl({ start: lost }) }, objectives: OBJS, plan, first: 'A', startRound: 4, startTurn: 0, trials: 400 });
  assert.equal(held.A.cards.assassination.scoreRate, 1, 'in hand: scored at the end of the turn in every game');
  assert.equal(held.A.cards.assassination.perDraw, 5);
  const fresh = F.forecast({ players: { A: pl({ start: { hand: [], used: [], primary: 20, secondary: 10 } }), B: pl({ start: lost }) }, objectives: OBJS, plan, first: 'A', startRound: 4, startTurn: 0, trials: 3000 });
  assert.ok(fresh.A.cards.assassination.drawRate > 0.15, `still drawn: ${fresh.A.cards.assassination?.drawRate}`);
  assert.equal(fresh.A.cards.assassination.scoreRate, 1, 'drawn later: also 5 VP');
  assert.equal(fresh.A.cards['bring-it-down'], undefined, 'no W10+ model left: discarded when drawn, a new card is drawn');
});

test('battle over (start after round 5): the forecast is the final score, nothing more is simulated', () => {
  const plan = planAll({ hA: 'A', hB: 'B', eA: 'A', eB: 'B', c: 'c' });
  const pl = (start) => ({ mission: 'Battlefield Dominance', army: BIG(), killRate: 1.3, start });
  const r = F.forecast({ players: { A: pl({ hand: ['assassination'], used: [], primary: 40, secondary: 32 }), B: pl({ hand: [], used: [], primary: 35, secondary: 30 }) }, objectives: OBJS, plan, first: 'A', startRound: 6, startTurn: 0, trials: 200 });
  assert.deepEqual([r.A.mean, r.A.p10, r.A.p90, r.B.mean], [82, 82, 82, 75], 'scores + 10 for a Battle Ready army');
  assert.deepEqual([r.pWinA, r.pWinB, r.pDraw], [1, 0, 0]);
  assert.ok(Number.isFinite(r.margin.p50) && r.margin.p50 === 7);
});

// ---- round 3 fixes (1.101): the card texts read again

test('A Grievous Blow: the starting strength of an attached unit counts its leaders (12 models + Warboss = 13)', () => {
  const p = F.armyProfile([u('Boyz + Warboss', { models: 13, bodyguardModels: 12, characters: 1 }), u('Squad', { models: 12, bodyguardModels: 12 })]);
  assert.deepEqual(p.units.map(x => x.ss13), [true, false]);
});

test('Delaying Action: the 4 VP are for an objective that is not a home objective - the enemy home does not count', () => {
  // A holds its own home and the ENEMY home only; then also the centre
  const run = (cells) => F.forecast({ players: { A: quiet('Delaying Action', ARMY_A), B: quiet('Delaying Action', ARMY_B) }, objectives: OBJS, plan: planAll(cells), first: 'A', trials: 20, confidence: SURE }).A.prim.map(Math.round);
  assert.deepEqual(run({ hA: 'A', eA: 'B', c: 'B', eB: 'B', hB: 'A' }), [0, 0, 0, 0, 0], 'own home + enemy home: no VP (the app gave 4 a round)');
  assert.deepEqual(run({ hA: 'A', eA: 'B', c: 'A', eB: 'B', hB: 'B' }), [0, 4, 4, 4, 4], 'the centre: 4 VP in each Command phase from round 2');
});

test('Punishment: "End of a turn" - the 5 VP are scored in the opponent\'s turn too', () => {
  // A holds its home objective only, so every primary VP of A is the 5 VP for a condemned unit destroyed
  const players = (killA, killB) => ({ A: { ...quiet('Punishment', BIG()), killRate: killA }, B: { ...quiet('Punishment', BIG()), killRate: killB } });
  const base = { objectives: OBJS, plan: planAll({ hA: 'A', eA: 'B', c: 'B', eB: 'B', hB: 'B' }), first: 'A', trials: 1500, seed: 11, confidence: SURE };
  const none = F.forecast({ ...base, players: players(0, 0) });
  assert.equal(none.A.primMean, 0, 'no kills, no objectives beyond home: nothing');
  const both = F.forecast({ ...base, players: players(1.3, 1.3) });
  // the same game without the fight back: every kill is in the player's own turn
  const ownOnly = F.forecast({ ...base, players: players(1.3, 1.3), model: { ...F.MODEL, fightBack: 0 } });
  assert.ok(both.A.primMean > ownOnly.A.primMean + 0.5, `with kills in the opponent's turn ${both.A.primMean.toFixed(2)} VP, own turns only ${ownOnly.A.primMean.toFixed(2)} VP`);
});

test('board plan, 14.02: equal Objective Control means nobody controls the objective (it was a coin flip)', () => {
  const army = (names) => F.armyProfile(names.map(n => ({ name: n, models: 5, points: 100 })));
  const objs = [{ id: 'o1', cls: 'central', side: null }];
  const f = (oc) => ({ objs: ['o1'], objOc: { o1: oc }, oc, inEnemyDZ: false, inMyDZ: true, inEnemyDZany: false, outsideDZ: false, outsideTerritory: false, quarter: -1, edges: [], centre3: true, centre6: true, whollyNML: true, terrainOutside: false });
  const plan = (ocA, ocB) => { const rounds = {}; for (let r = 0; r <= 5; r++) rounds[r] = { A: [{ name: 'a1', f: f(ocA) }], B: [{ name: 'b1', f: f(ocB) }] }; return { rounds, threats: {} }; };
  const P = (ocA, ocB) => ({ players: { A: quiet('Immovable Object', army(['a1'])), B: quiet('Immovable Object', army(['b1'])) }, objectives: objs, plan: {}, first: 'A', trials: 200, seed: 3, boardPlan: plan(ocA, ocB), confidence: SURE });
  const tie = F.forecast(P(10, 10));
  assert.deepEqual([tie.A.primMean, tie.B.primMean], [0, 0], 'a tie: neither player scores for the centre');
  const win = F.forecast(P(10, 4));
  assert.ok(win.A.primMean > 20 && win.B.primMean === 0, `A holds it with more OC: ${win.A.primMean}`);
  // objOc decides: a unit "in range" with only 2 OC of its 10 on the objective loses it to 4
  const part = F.forecast({ ...P(10, 4), boardPlan: (() => { const b = plan(10, 4); for (const r of Object.values(b.rounds)) r.A[0].f.objOc = { o1: 2 }; return b; })() });
  assert.ok(part.B.primMean > 20 && part.A.primMean === 0, 'the models in range count, not the unit');
});

test('Fixed Missions in a game in progress: a card that has already paid its 20VP pays nothing more', () => {
  const plan = planAll({ hA: 'A', eA: 'A', c: 'c', eB: 'B', hB: 'B' });
  // A plays Fixed with Assassination + Bring It Down against a list with characters and W10+ models, and kills a lot
  const fixed = (start) => ({ mission: 'Battlefield Dominance', army: BIG(), mode: 'fixed', fixed: ['assassination', 'bring-it-down'], killRate: 2.5, battleReady: false, start });
  const run = (start) => F.forecast({ players: { A: fixed(start), B: { ...quiet('Battlefield Dominance', BIG()), killRate: 0 } }, objectives: OBJS, plan, first: 'A', startRound: 2, trials: 300, seed: 7, confidence: SURE });
  const base = { hand: [], used: [], primary: 0, secondary: 0, destroyed: [] };
  const fresh = run({ ...base });
  const secOf = (r) => r.A.sec.reduce((a, b) => a + b, 0);
  assert.ok(secOf(fresh) > 3, `with nothing scored yet the two cards pay in rounds 2-5: ${secOf(fresh)}`);
  // both cards already at 20VP (40 secondary VP on the tracker): nothing more comes from them
  const done = run({ ...base, secondary: 40, fixedVp: { assassination: 20, 'bring-it-down': 20 } });
  assert.equal(secOf(done), 0, 'both cards are full');
  // one card full: only the other one still pays, and never past 20
  const half = run({ ...base, secondary: 20, fixedVp: { assassination: 20 } });
  assert.ok(secOf(half) > 0 && secOf(half) <= 20 && secOf(half) < secOf(fresh), `${secOf(half)} of ${secOf(fresh)}`);
});

test('by player turn: the score after each of the 10 player turns, ending on the final score; turns over when the forecast starts are null', () => {
  const plan = planAll({ hA: 'A', eA: 'A', c: 'A', eB: 'B', hB: 'B' });
  const pl = (o = {}) => ({ mission: 'Battlefield Dominance', army: BIG(), ...o });
  const r = F.forecast({ players: { A: pl(), B: pl() }, objectives: OBJS, plan, first: 'A', trials: 400 });
  assert.equal(r.turns.length, 10);
  assert.ok(r.turns.every(t => t && t.A >= 0 && t.B >= 0 && t.leadA + t.leadB <= 1 + 1e-9));
  assert.deepEqual(r.turns.map(t => `${t.round}${t.half}`), ['10', '11', '20', '21', '30', '31', '40', '41', '50', '51']);
  for (let k = 1; k < 10; k++) for (const X of ['A', 'B']) assert.ok(r.turns[k][X] >= r.turns[k - 1][X] - 1e-9, `${X}'s score falls at turn ${k}`);
  // the last player turn is the end of the game: the final averages and the win chances
  assert.ok(Math.abs(r.turns[9].A - r.A.mean) < 1e-6 && Math.abs(r.turns[9].B - r.B.mean) < 1e-6, `${r.turns[9].A} vs ${r.A.mean}`);
  assert.ok(Math.abs(r.turns[9].leadA - r.pWinA) < 1e-9 && Math.abs(r.turns[9].leadB - r.pWinB) < 1e-9);
  // A has the first turn of every round: it is the mover of the even turns
  assert.ok(r.turns.every((t, k) => t.moverA === (k % 2 === 0 ? 1 : 0)));
  // the end of each battle round agrees with the per-round lead
  for (let rd = 1; rd <= 5; rd++) assert.ok(Math.abs(r.turns[rd * 2 - 1].leadA - r.lead[rd - 1].A) < (rd === 5 ? 1e-9 : 0.02), `round ${rd}: ${r.turns[rd * 2 - 1].leadA} vs ${r.lead[rd - 1].A}`);
  // units are lost as the game goes on
  assert.ok(r.turns[9].unitsA < r.turns[0].unitsA && r.turns[9].unitsB <= r.turns[0].unitsB);
  // from the second player's turn of round 3: the five turns before it are over
  const mid = F.forecast({ players: { A: pl({ start: { hand: [], used: [], primary: 12, secondary: 5 } }), B: pl({ start: { hand: [], used: [], primary: 10, secondary: 4 } }) }, objectives: OBJS, plan, first: 'A', startRound: 3, startTurn: 1, trials: 200 });
  assert.deepEqual(mid.turns.map(t => !!t), [false, false, false, false, false, true, true, true, true, true]);
  assert.ok(mid.turns[5].A >= 17 && mid.turns[5].B >= 14, 'the score so far is in');
});

test('a primary scored by a mission action: the Coach and the forecast say what they leave out', async () => {
  // the Coach weighs objectives and kills (coach.primaryParts: action chance 0) - for these missions it says so
  for (const name of ['Sabotage', 'Gather Intel', 'Secure Asset', 'Vanguard Operation', 'Triangulation', 'Smoke and Mirrors', 'Death Trap', 'Vital Link', 'Surveil the Foe', 'Extract Relic', 'Consecrate']) {
    const note = M.coachActionNote(name);
    assert.match(note, new RegExp(`^Not weighed: what ${name} pays for its mission action or its markers`), name);
    // 16.01: "If a unit starts an action, until the end of the turn: It is not eligible to shoot (excluding TITANIC units). It is not eligible to declare a charge."
    assert.match(note, /A unit that starts an action is not eligible to shoot \(unless it is TITANIC\) or to declare a charge until the end of that turn \(16\.01\)/);
  }
  for (const name of ['Battlefield Dominance', 'Unstoppable Force', 'Meatgrinder', 'Outmanoeuvre', undefined, 'No Such Mission']) assert.equal(M.coachActionNote(name), '', String(name));
  assert.match(M.COACH_NO_ACTIONS, /mission actions and markers of your primary mission/);
  // "What this forecast is built from": exact by the cards, but a mission action is a chance, not a played-out move
  assert.match(M.scoringBasis(['Battlefield Dominance', 'Meatgrinder']), /Battle Ready\. Exact\.$/);
  assert.match(M.scoringBasis(['Gather Intel', 'Gather Intel']), /Exact, but for the mission actions and markers of Gather Intel: those are a chance each turn \(Assumptions\), not played out\.$/);
  assert.match(M.scoringBasis(['Sabotage', 'Meatgrinder']), /of Sabotage:/);
  assert.match(M.scoringBasis(), /Exact\.$/);
  // ... and both views use them
  const { readFileSync } = await import('node:fs');
  const src = (n) => readFileSync(new URL(`../public/calc/${n}`, import.meta.url), 'utf8');
  assert.ok(src('boardview.mjs').includes('coachActionNote(was.c.mission)') && src('boardview.mjs').includes('esc(COACH_NO_ACTIONS)'));
  assert.ok(src('missionview.mjs').includes('scoringBasis(Object.values(boardContext().missions ?? {}))'));
});

// ---- 1.225.0: a branch that destroys a unit; each side's losses
const F0 = { objs: [], oc: 5, inEnemyDZ: false, inMyDZ: true, inEnemyDZany: false, outsideDZ: false, outsideTerritory: false, quarter: -1, edges: [], centre3: false, centre6: false, whollyNML: false, terrainOutside: false };
// A: a1 + a2, B: b1 + b2 (100 pts each), all on the board plan; a1 hits b1, a2 hits b2; B attacks nothing on the board
function branchP({ offFrom = 99, fates = null, bThreat = null } = {}) {
  const army = (names) => F.armyProfile(names.map(n => ({ name: n, models: 5, points: 100 })));
  const rounds = {}, threats = {};
  for (let r = 0; r <= 5; r++) {
    const A = ['a1', 'a2'].filter(n => !(n === 'a1' && r >= offFrom)).map(n => ({ name: n, f: F0 }));
    rounds[r] = { A, B: ['b1', 'b2'].map(n => ({ name: n, f: F0 })) };
    const atk = A.map(u => ({ a: u.name, opts: [{ t: u.name === 'a1' ? 'b1' : 'b2', mu: u.name === 'a1' ? 6 : 2, v: 1, w: u.name === 'a1' ? 0.4 : 0.05, W: 10 }] }));
    const bt = bThreat ? bThreat(r) : [];
    if (r >= 1) threats[r] = { A: { cur: atk, prev: atk }, B: { cur: bt, prev: bt } };
  }
  const boardPlan = { rounds, threats, ...(fates ? { fates } : {}) };
  return { players: { A: { mission: 'Meatgrinder', army: army(['a1', 'a2']), mode: 'fixed', fixed: [] }, B: { mission: 'Meatgrinder', army: army(['b1', 'b2']), mode: 'fixed', fixed: [] } },
    objectives: [{ id: 'o1', cls: 'central', side: null }], plan: {}, trials: 1500, seed: 20261116, first: 'A', boardPlan,
    fracs: { A: { a1: { b1: 0.6, b2: 0.6 }, a2: { b1: 0.1, b2: 0.1 } }, B: { b1: { a1: 0.3, a2: 0.3 }, b2: { a1: 0.3, a2: 0.3 } } } };
}
// a board plan as missionview builds it from the Board's steps (only names matter for planFates)
const stepsOf = (offFrom, n = 5) => Array.from({ length: n + 1 }, (_, k) => ({ A: ['a1', 'a2'].filter(x => !(x === 'a1' && k >= offFrom)).map(name => ({ name })), B: [{ name: 'b1' }, { name: 'b2' }], embarked: { A: [], B: [] } }));

test('planFates: a unit taken off the board for good is destroyed by the other player in that battle round; a branch fate wins', () => {
  assert.deepEqual(F.planFates({ steps: stepsOf(3) }), [{ side: 'A', name: 'a1', round: 3, by: 'B', dies: true, inferred: true }]);
  assert.deepEqual(F.planFates({ steps: stepsOf(99) }), [], 'on the board to the last step: nothing');
  // off the board for one step only, then back: not destroyed
  const back = stepsOf(99); back[2].A = back[2].A.filter(u => u.name !== 'a1');
  assert.deepEqual(F.planFates({ steps: back }), []);
  // in a transport counts as on the battlefield
  const inside = stepsOf(3); for (let k = 3; k <= 5; k++) inside[k].embarked.A.push({ name: 'a1' });
  assert.deepEqual(F.planFates({ steps: inside }), []);
  // (the live table: only the steps up to `until` are known)
  assert.deepEqual(F.planFates({ steps: stepsOf(3) }, 2), []);
  // a side whose positions the plan does not give (the enemy from the objective plan): no inference
  assert.deepEqual(F.planFates({ steps: stepsOf(3) }, Infinity, (st, X) => X === 'B'), []);
  // the "destroyed" branch's own fate (its attacker's side) is kept, not doubled
  const own = [{ side: 'A', name: 'a1', round: 3, by: 'B', dies: true, how: 'charge' }];
  assert.deepEqual(F.planFates({ steps: stepsOf(3), fates: own }), own);
});

test('a branch that destroys a unit: the forecast loses it from that round, counts it as their kill; before 1.225 it stayed in', () => {
  const keep = F.forecast(branchP());
  // (before 1.225.0 the unit taken off the board stayed in the forecast's army: A's units left did not drop)
  const offOnly = F.forecast(branchP({ offFrom: 3 }));
  assert.ok(offOnly.A.unitsLeft[4] > 1.7, `pin of the old gap, no fate given: ${offOnly.A.unitsLeft}`);
  const P = branchP({ offFrom: 3 });
  P.boardPlan.fates = F.planFates({ steps: stepsOf(3) });
  const gone = F.forecast(P);
  assert.equal(gone.A.lost.byUnit.a1.p, 1, 'a1 is destroyed in every game');
  assert.equal(gone.A.lost.byUnit.a1.byRound[2], 1, '... by the end of battle round 3');
  assert.ok(gone.A.lost.byUnit.a1.byRound[1] < 0.2, 'not before (only when the dice took it earlier)');
  assert.ok(gone.A.unitsLeft[2] < 1.05 && keep.A.unitsLeft[2] > 1.8, `${gone.A.unitsLeft} vs ${keep.A.unitsLeft}`);
  assert.ok(gone.A.lost.points.mean >= 100 && gone.A.lost.points.p10 >= 100, JSON.stringify(gone.A.lost.points));
  // their kill: Meatgrinder pays B for a unit destroyed in its turn (3 VP); B scores nothing else here
  assert.ok(gone.B.mean > keep.B.mean + 2, `B VP ${gone.B.mean} vs ${keep.B.mean}`);
  assert.ok(gone.pWinA < keep.pWinA - 0.1, `A wins ${gone.pWinA} vs ${keep.pWinA}`);
  // already over when the forecast starts: gone from the start, no kill VP for it
  const late = F.forecast({ ...P, startRound: 4 });
  assert.equal(late.A.lost.byUnit.a1.p, 1);
  assert.deepEqual(late.A.lost.byUnit.a1.byRound.slice(1, 3), [0, 1], 'destroyed in battle round 3');
});

test('the "survives" branch: the unit is not destroyed in that turn', () => {
  // B's b1 kills a1 for sure in B's turn of every round (w = 1)
  const bThreat = () => [{ a: 'b1', opts: [{ t: 'a1', mu: 20, v: 1, w: 1, W: 10 }] }];
  // (A attacks nothing here: b1 is there every round)
  const noFracs = (P) => { for (const r of Object.values(P.boardPlan.threats)) r.A = { cur: [], prev: [] }; return { ...P, first: 'B', fracs: null, players: { A: { ...P.players.A, killRate: 0 }, B: { ...P.players.B, killRate: 0 } } }; };
  const base = F.forecast(noFracs(branchP({ bThreat })));
  assert.equal(base.A.lost.byUnit.a1.byRound[0], 1, 'without a fate: destroyed in round 1');
  const P = noFracs(branchP({ bThreat, fates: [{ side: 'A', name: 'a1', round: 1, by: 'B', dies: false }] }));
  const r = F.forecast(P);
  assert.equal(r.A.lost.byUnit.a1.byRound[0], 0, 'not destroyed in B\'s turn of round 1');
  assert.equal(r.A.lost.byUnit.a1.byRound[1], 1, 'then as before');
});

test('losses on both sides: a stronger army loses fewer points; chances in [0, 1]; the same seed, the same numbers', () => {
  const army = BIG();
  const P = (edge) => ({ players: { A: { mission: 'Purge and Secure', army }, B: { mission: 'Purge and Secure', army: BIG() } }, objectives: OBJS, plan: planAll({ hA: 'A', eA: 'A', c: 'c', eB: 'B', hB: 'B' }), trials: 800, seed: 7, edge });
  const even = F.forecast(P(0)), strong = F.forecast(P(0.5));
  assert.ok(strong.A.lost.points.mean < even.A.lost.points.mean - 50, `${strong.A.lost.points.mean} vs ${even.A.lost.points.mean}`);
  assert.ok(strong.B.lost.points.mean > even.B.lost.points.mean + 50);
  assert.ok(strong.A.lost.units.mean < strong.B.lost.units.mean);
  for (const X of ['A', 'B']) {
    const l = strong[X].lost;
    assert.ok(l.points.p10 <= l.points.p50 && l.points.p50 <= l.points.p90);
    assert.equal(Object.keys(l.byUnit).length, 13);
    for (const u of Object.values(l.byUnit)) { assert.ok(u.p >= 0 && u.p <= 1); for (let k = 1; k < 5; k++) assert.ok(u.byRound[k] >= u.byRound[k - 1]); assert.equal(u.byRound[4], u.p); }
    // the expected units lost = the sum of the units' chances
    assert.ok(Math.abs(l.units.mean - Object.values(l.byUnit).reduce((a, u) => a + u.p, 0)) < 1e-9);
    assert.ok(Math.abs(l.points.mean - Object.values(l.byUnit).reduce((a, u) => a + u.p * u.points, 0)) < 1e-6);
  }
  assert.deepEqual(F.forecast(P(0.5)).A.lost, strong.A.lost, 'deterministic with a seed');
  assert.ok(Math.abs(strong.margin.mean - (strong.A.mean - strong.B.mean)) < 1e-9);
  // units already destroyed at the start: "before", not in the points lost from here
  const started = F.forecast({ ...P(0), players: { ...P(0).players, A: { ...P(0).players.A, start: { destroyed: ['Tank 1', 'Cheap'] } } } });
  assert.deepEqual(started.A.lost.before, { units: 2, points: 240 });
  assert.equal(started.A.lost.byUnit['Tank 1'], undefined);
  assert.equal(started.A.lost.armyPoints, army.units.reduce((a, u) => a + u.points, 0));
});

test('branchMetrics: one result from either side', () => {
  const r = F.forecast(branchP());
  const a = F.branchMetrics(r, 'A'), b = F.branchMetrics(r, 'B');
  assert.equal(a.win, r.pWinA); assert.equal(b.win, r.pWinB);
  assert.ok(Math.abs(a.margin + b.margin) < 1e-9);
  assert.equal(a.marginP10, -b.marginP90);
  assert.equal(a.lostMe.points, b.lostThem.points);
  assert.equal(a.lostThem.units, r.B.lost.units.mean);
  assert.equal(a.unitsMe.a1, r.A.lost.byUnit.a1.p);
  assert.equal(F.branchMetrics(null, 'A'), null);
});

// ---- 1.227.0: the points each side loses in each player turn (luck vs decisions: expected losses turn by turn)
test('lost.byTurn: the mean points lost in each player turn add up to the points lost, round by round as byUnit says', () => {
  const army = BIG();
  const P = { players: { A: { mission: 'Purge and Secure', army }, B: { mission: 'Purge and Secure', army: BIG() } }, objectives: OBJS, plan: planAll({ hA: 'A', eA: 'A', c: 'c', eB: 'B', hB: 'B' }), trials: 600, seed: 11, first: 'A' };
  const r = F.forecast(P);
  for (const X of ['A', 'B']) {
    const l = r[X].lost;
    assert.equal(l.byTurn.length, 10);
    assert.ok(l.byTurn.every(v => v >= 0));
    assert.ok(Math.abs(l.byTurn.reduce((a, v) => a + v, 0) - l.points.mean) < 1e-6, `${X}: ${l.byTurn} vs ${l.points.mean}`);
    // the two player turns of battle round k + 1 = the units destroyed in that round (byUnit.byRound), by points
    for (let k = 0; k < 5; k++) {
      const inRound = Object.values(l.byUnit).reduce((a, u) => a + u.points * (u.byRound[k] - (k ? u.byRound[k - 1] : 0)), 0);
      assert.ok(Math.abs(l.byTurn[2 * k] + l.byTurn[2 * k + 1] - inRound) < 1e-6, `${X} round ${k + 1}: ${l.byTurn[2 * k] + l.byTurn[2 * k + 1]} vs ${inRound}`);
    }
  }
  // A goes first: B's turns (odd) are where A loses most (A's own turns: only what B destroys fighting back)
  const odd = r.A.lost.byTurn.filter((v, k) => k % 2).reduce((a, v) => a + v, 0), even = r.A.lost.byTurn.filter((v, k) => k % 2 === 0).reduce((a, v) => a + v, 0);
  assert.ok(odd > even, `A loses ${odd} in B's turns, ${even} in its own`);
  // a forecast from the middle of the game: nothing in the turns before its start
  const mid = F.forecast({ ...P, startRound: 3, startTurn: 1 });
  for (const X of ['A', 'B']) assert.deepEqual(mid[X].lost.byTurn.slice(0, 5), [0, 0, 0, 0, 0]);
  assert.ok(mid.A.lost.byTurn[5] > 0 || mid.B.lost.byTurn[5] > 0);
  // branchMetrics passes it on, from my side
  const m = F.branchMetrics(r, 'B');
  assert.deepEqual(m.lostMe.byTurn, r.B.lost.byTurn);
  assert.deepEqual(m.lostThem.byTurn, r.A.lost.byTurn);
  // a branch's fate: the unit is lost in the attacker's turn of its round (B's turn of round 3: index 5, B second)
  const fp = branchP({ offFrom: 3 });
  fp.boardPlan.fates = F.planFates({ steps: stepsOf(3) });
  const gone = F.forecast(fp), late = F.forecast({ ...fp, startRound: 4 });
  const a1 = gone.A.lost.byUnit.a1.points;
  assert.ok(Math.abs(late.A.lost.byTurn.reduce((a, v) => a + v, 0) - late.A.lost.points.mean) < 1e-6, 'a fate before the start: still adds up');
  assert.ok(late.A.lost.byTurn[4] + late.A.lost.byTurn[5] >= a1 - 1e-9, `a1 (${a1} pts) lost in battle round 3: ${late.A.lost.byTurn}`);
});

// ---- 1.226.1: a fate with an attacker is a condition on that one attack, not on the whole turn
// A (a1, a2) attacks B (b1, b2) from the board in round 1 (A goes first); B attacks nothing from the board
function fateP({ aThreat, fates = null, start = null, trials = 3000 } = {}) {
  const army = (names) => F.armyProfile(names.map(n => ({ name: n, models: 5, points: 100 })));
  const rounds = {}, threats = {};
  for (let r = 0; r <= 5; r++) {
    rounds[r] = { A: ['a1', 'a2'].map(n => ({ name: n, f: F0 })), B: ['b1', 'b2'].map(n => ({ name: n, f: F0 })) };
    if (r >= 1) threats[r] = { A: { cur: aThreat, prev: aThreat }, B: { cur: [], prev: [] } };
  }
  return { players: { A: { mission: 'Meatgrinder', army: army(['a1', 'a2']), mode: 'fixed', fixed: [], killRate: 0, ...(start ? { start } : {}) }, B: { mission: 'Meatgrinder', army: army(['b1', 'b2']), mode: 'fixed', fixed: [], killRate: 0 } },
    objectives: [{ id: 'o1', cls: 'central', side: null }], plan: {}, trials, seed: 20261221, first: 'A', model: { swingSd: 0 },
    boardPlan: { rounds, threats, ...(fates ? { fates } : {}) } };
}
const b1Fate = (dies, atk = 'a1', round = 1) => [{ side: 'B', name: 'b1', round, by: 'A', atk, dies }];
const T = (t, w, mu = 6) => ({ t, mu, v: 4, w, W: 10 });

test('"survives" (1.226.1): only the named attack failed - the attacker\'s other units can still destroy the unit', () => {
  const two = [{ a: 'a1', opts: [T('b1', 0.4)] }, { a: 'a2', opts: [T('b1', 0.5, 5)] }];
  const base = F.forecast(fateP({ aThreat: two })).B.lost.byUnit.b1.byRound[0];
  const lives = F.forecast(fateP({ aThreat: two, fates: b1Fate(false) }));
  const pLives = lives.B.lost.byUnit.b1.byRound[0];
  assert.ok(pLives > 0.4 && pLives < base, `a2 can still destroy b1: ${pLives} (base ${base})`);
  assert.equal(lives.fates[0].applied, 1);
  // before 1.226.1 (a fate without its attacker): nothing destroys it in that turn - kept for a unit taken off the board
  assert.equal(F.forecast(fateP({ aThreat: two, fates: b1Fate(false, null) })).B.lost.byUnit.b1.byRound[0], 0);
  // only the attacker on it: survives that turn
  assert.equal(F.forecast(fateP({ aThreat: [{ a: 'a1', opts: [T('b1', 0.4)] }], fates: b1Fate(false) })).B.lost.byUnit.b1.byRound[0], 0);
});

test('the branches of a split, weighted by its chance, add up to the turn without the split', () => {
  const two = [{ a: 'a1', opts: [T('b1', 0.4)] }, { a: 'a2', opts: [T('b1', 0.5, 5)] }];
  const p = 0.4; // a1's own chance to destroy b1 (no swing: swingSd 0)
  const at = (fates) => F.forecast(fateP({ aThreat: two, fates }));
  const base = at(null), dies = at(b1Fate(true)), lives = at(b1Fate(false));
  const b1 = (r) => r.B.lost.byUnit.b1.byRound[0];
  const mix = p * b1(dies) + (1 - p) * b1(lives);
  assert.equal(b1(dies), 1);
  assert.ok(Math.abs(mix - b1(base)) < 0.06, `mix ${mix.toFixed(3)} vs base ${b1(base).toFixed(3)}`);
  const pts = p * dies.B.lost.points.mean + (1 - p) * lives.B.lost.points.mean;
  assert.ok(Math.abs(pts - base.B.lost.points.mean) < 12, `points ${pts.toFixed(1)} vs ${base.B.lost.points.mean.toFixed(1)}`);
});

test('"destroyed" (1.226.1): the attacker spends its attacks on the unit - it does not also attack another', () => {
  const one = [{ a: 'a1', opts: [T('b1', 0.4), T('b2', 0.9, 12)] }];
  const r = F.forecast(fateP({ aThreat: one, fates: b1Fate(true) }));
  assert.equal(r.B.lost.byUnit.b1.byRound[0], 1);
  assert.equal(r.B.lost.byUnit.b2.byRound[0], 0, 'b2 is not attacked by a1 in that turn');
  assert.ok(r.B.lost.byUnit.b2.byRound[1] > 0.5, 'a1 goes for b2 the round after');
});

test('a fate whose attacker is gone does not apply: the game is the same as without it', () => {
  const two = [{ a: 'a1', opts: [T('b1', 0.4)] }, { a: 'a2', opts: [T('b1', 0.5, 5)] }];
  const start = { hand: [], used: [], primary: 0, secondary: 0, destroyed: ['a1'] };
  const none = F.forecast(fateP({ aThreat: two, start }));
  for (const dies of [true, false]) {
    const r = F.forecast(fateP({ aThreat: two, start, fates: b1Fate(dies) }));
    assert.equal(r.fates[0].applied, 0);
    assert.deepEqual(r.B.lost, none.B.lost, `dies: ${dies}`);
    assert.equal(r.pWinA, none.pWinA);
  }
});

test('each simulated game has its own dice: two branches play the same game up to the split', () => {
  const two = [{ a: 'a1', opts: [T('b1', 0.4)] }, { a: 'a2', opts: [T('b2', 0.3, 4)] }];
  const P = (dies) => ({ ...fateP({ aThreat: two, fates: b1Fate(dies, 'a1', 3), trials: 1500 }), players: { ...fateP({ aThreat: two }).players, B: { ...fateP({ aThreat: two }).players.B, killRate: 1.3 } } });
  const d = F.forecast(P(true)), l = F.forecast(P(false));
  // A's turn of round 3 is player turn 4 (A goes first): turns 0-3 are the same games, dice for dice
  assert.deepEqual(d.turns.slice(0, 4), l.turns.slice(0, 4));
  assert.notDeepEqual(d.turns[4], l.turns[4]);
  assert.ok(d.fates[0].applied > 0.1 && d.fates[0].applied < 1 && d.fates[0].applied === l.fates[0].applied, `${d.fates[0].applied} ${l.fates[0].applied}`);
});

test('afterMiss: the damage of an attack that did not destroy the unit', () => {
  const low = F.afterMiss(5, 4, 10), high = F.afterMiss(15, 4, 10);
  assert.ok(low.m > 4.5 && low.m < 5, JSON.stringify(low));
  assert.ok(high.m >= 8 && high.m <= 9 && high.v >= 0, JSON.stringify(high));
  assert.deepEqual(F.afterMiss(0, 1, 10), { m: 0, v: 0 });
  // cut where the normal destroys it as often as the dice do: w = 0.4 with mu 6, sd 2 -> the lower 60%, mean ~4.7
  const cut = F.afterMiss(6, 4, 10, 0.4);
  assert.ok(cut.m > 4.5 && cut.m < 4.9 && cut.v > 1.5 && cut.v < 1.9, JSON.stringify(cut));
});
