// Review a game (1.226.0): the game as played as a board plan to branch from, and what each branch is compared with.
// Run: node --test server/tests/calc-review.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const R = await import(new URL('../public/calc/review.mjs', import.meta.url).href);
const { resolveSteps, optionsAt, choiceLabel } = await import(new URL('../public/calc/plantree.mjs', import.meta.url).href);

// a finished game: A (me) went first; 10 player turns; A scored 5 primary in each of its turns from round 2,
// B 4 primary in each of its turns and a secondary in round 3; B's Beastboss lost in round 2, A's Scouts in round 3
const tracker = () => ({
  round: 5, over: true, turnsDone: 10, next: 'B',
  A: { primary: 20, secondary: 0, destroyed: ['Scout Squad'], hand: [], used: [] },
  B: { primary: 20, secondary: 5, destroyed: ['Beastboss'], hand: [], used: ['behind-enemy-lines'] },
  mark: { A: { primary: 20, secondary: 0 }, B: { primary: 20, secondary: 5 } },
  log: [
    { round: 1, turn: 'B', A: { primary: 0, secondary: 0 }, B: { primary: 4, secondary: 0 } },
    { round: 2, turn: 'A', A: { primary: 5, secondary: 0 }, B: { primary: 0, secondary: 0 } },
    { round: 2, turn: 'B', A: { primary: 0, secondary: 0 }, B: { primary: 4, secondary: 0 } },
    { round: 3, turn: 'A', A: { primary: 5, secondary: 0 }, B: { primary: 0, secondary: 0 } },
    { round: 3, turn: 'B', A: { primary: 0, secondary: 0 }, B: { primary: 4, secondary: 5 } },
    { round: 4, turn: 'A', A: { primary: 5, secondary: 0 }, B: { primary: 0, secondary: 0 } },
    { round: 4, turn: 'B', A: { primary: 0, secondary: 0 }, B: { primary: 4, secondary: 0 } },
    { round: 5, turn: 'A', A: { primary: 5, secondary: 0 }, B: { primary: 0, secondary: 0 } },
    { round: 5, turn: 'B', A: { primary: 0, secondary: 0 }, B: { primary: 4, secondary: 0 } },
  ],
  lossLog: { A: { sc1: { 'sc1:0': { 3: { lost: 4 } }, 'sc1:1': { 3: { lost: 1 } } } }, B: { bb: { 'bb:0': { 2: { lost: 1 } } } } },
  cardLog: [{ side: 'B', round: 3, turn: 'B', id: 'behind-enemy-lines', vp: 5 }],
});
const units = { A: [{ key: 'gh', name: 'Grey Hunters' }, { key: 'sc1', name: 'Scout Squad' }], B: [{ key: 'bb', name: 'Beastboss' }, { key: 'mn', name: 'Meganobz' }] };
const groups = { A: { gh: { 'gh:0': 9, 'gh:1': 1 }, sc1: { 'sc1:0': 4, 'sc1:1': 1 } }, B: { bb: { 'bb:0': 1 }, mn: { 'mn:0': 3 } } };
const tok = (x, y) => ({ x, y });
const played = () => ({
  name: 'Live table', live: true, liveFrom: 'Main', stamp: { round: 5, turn: 'B' },
  steps: [0, 1, 2, 3, 4, 5].map(r => ({ name: r ? `Turn ${r}` : 'Deploy', tokens: { 'A:gh': tok(10 + r, 10), 'A:sc1': tok(20, 10 + r), 'B:bb': tok(22, 40 - r), 'B:mn': tok(30, 40) } })),
  snaps: [1, 2, 3, 4, 5].flatMap(r => [{ round: r, turn: 'A', tokens: {} }, { round: r, turn: 'B', tokens: {} }]),
});

test('player turns: index and back, A first and B first', () => {
  assert.equal(R.turnIndex(1, 'A', 'A'), 0);
  assert.equal(R.turnIndex(1, 'B', 'A'), 1);
  assert.equal(R.turnIndex(3, 'A', 'B'), 5);
  assert.deepEqual(R.turnAt(5, 'B'), { round: 3, turn: 'A' });
  assert.deepEqual(R.turnAt(4, 'A'), { round: 3, turn: 'A' });
  assert.deepEqual(R.totalsOf({ A: { primary: 20, secondary: 3 }, B: { primary: 1, secondary: 0 } }, { A: true, B: false }), { A: 33, B: 1 });
});

test('the game as played: the live table, else the newest plan kept from one; never a review', () => {
  assert.equal(R.playedIndex([{ name: 'Main', steps: [] }, { name: 'Live table', live: true, steps: [] }]), 1);
  assert.equal(R.playedIndex([{ name: 'Main', steps: [] }, { name: 'Last game', snaps: [{}], steps: [] }, { name: 'Last game 2', stamp: {}, steps: [] }]), 2);
  assert.equal(R.playedIndex([{ name: 'Main', steps: [] }, { name: 'As played', review: {}, snaps: [{}], steps: [] }]), -1);
  assert.equal(R.playedIndex([{ name: 'Branch', parent: 'x', snaps: [{}], steps: [] }]), -1);
  assert.equal(R.playedIndex(null), -1);
});

test('deathRounds: the round a unit lost its last model (models lost add up over the rounds)', () => {
  const d = R.deathRounds(tracker().lossLog, groups);
  assert.deepEqual(d, { 'A:sc1': 3, 'B:bb': 2 });
  // lost over two rounds; a unit with a model left is not dead
  const d2 = R.deathRounds({ A: { gh: { 'gh:0': { 1: { lost: 5 } , 4: { lost: 4 } }, 'gh:1': { 4: { lost: 1 } } } }, B: { mn: { 'mn:0': { 2: { lost: 2 } } } } }, groups);
  assert.deepEqual(d2, { 'A:gh': 4 });
  assert.deepEqual(R.deathRounds(null, groups), {});
});

test('vpTimeline: the score after each player turn, from the turns logged on the tracker', () => {
  const tl = R.vpTimeline(tracker(), 'A');
  assert.equal(tl.turns.length, 10);
  assert.deepEqual(tl.turns.map(t => `${t.round}${t.turn}`), ['1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B', '5A', '5B']);
  assert.deepEqual(tl.turns[1].vp, { A: { primary: 0, secondary: 0 }, B: { primary: 4, secondary: 0 } });
  assert.deepEqual(tl.turns[4].vp, { A: { primary: 10, secondary: 0 }, B: { primary: 8, secondary: 0 } });
  assert.deepEqual(tl.turns[9].vp, { A: { primary: 20, secondary: 0 }, B: { primary: 20, secondary: 5 } });
  assert.equal(tl.unlogged, 0);
  // B first: the same entries fall in other turn numbers
  const tb = R.vpTimeline({ ...tracker(), log: [{ round: 1, turn: 'B', A: { primary: 0, secondary: 0 }, B: { primary: 3, secondary: 0 } }], A: { primary: 0, secondary: 0 }, B: { primary: 3, secondary: 0 }, mark: null, turnsDone: 2 }, 'B');
  assert.deepEqual(tb.turns.map(t => [t.n, t.turn, t.vp.B.primary]), [[0, 'B', 3], [1, 'A', 3]]);
  // scores typed in without a turn (an older version): counted from the start; the turn in progress is not a turn played
  const old = R.vpTimeline({ turnsDone: 1, log: [{ round: 1, turn: 'A', A: { primary: 2, secondary: 0 }, B: { primary: 0, secondary: 0 } }], A: { primary: 9, secondary: 0 }, B: { primary: 0, secondary: 0 }, mark: { A: { primary: 7, secondary: 0 }, B: { primary: 0, secondary: 0 } } }, 'A');
  assert.equal(old.unlogged, 5);
  assert.deepEqual(old.turns.map(t => t.vp.A.primary), [7]);
  assert.deepEqual(R.vpTimeline({}, 'A').turns, []);
});

test('namedDeaths: units ticked destroyed with no models-lost record: when, from the prediction record, else the last round', () => {
  const log = { turns: [
    { round: 1, turn: 'A', units: [{ tk: 'B:mn', left: 3 }, { tk: 'A:gh', left: 10 }] },
    { round: 1, turn: 'B', units: [{ tk: 'B:mn', left: 3 }, { tk: 'A:gh', left: 10 }] },
    { round: 2, turn: 'A', units: [{ tk: 'A:gh', left: 10 }] },
  ] };
  const nd = R.namedDeaths({ destroyed: { A: ['Grey Hunters', 'Scout Squad'], B: ['Meganobz'] }, known: { 'A:sc1': 3 }, units, log, rounds: 5 });
  assert.deepEqual(nd.dead, { 'A:gh': 5, 'B:mn': 2 });
  assert.deepEqual(nd.unknown, ['A:gh']);
  // two units of the same name: one each
  const two = R.namedDeaths({ destroyed: { A: ['Scouts', 'Scouts'] }, units: { A: [{ key: 's1', name: 'Scouts' }, { key: 's2', name: 'Scouts' }] }, rounds: 3 });
  assert.deepEqual(two.dead, { 'A:s1': 3, 'A:s2': 3 });
});

test('matchLog / gameForRecord: the prediction record and the saved game of the same game', () => {
  const rec = (o) => ({ format: 'combat-calc-gamelog', v: 1, me: 'A', factions: { A: 'Space Wolves', B: 'Orks' }, layout: 'L1', turns: [{ round: 1, turn: 'A', at: 1000 }], final: { A: 30, B: 35, at: 5000 }, ...o });
  const recs = [rec({ final: { A: 30, B: 35, at: 1e9 } }), rec({}), rec({ factions: { A: 'Orks', B: 'Orks' } }), rec({ final: { A: 31, B: 35, at: 5000 } }), { format: 'other' }];
  assert.equal(R.matchLog(recs, { factions: { A: 'Space Wolves', B: 'Orks' }, me: 'A', layout: 'L1', final: { A: 30, B: 35 }, at: 6000 }), recs[1]);
  assert.equal(R.matchLog(recs, { factions: { A: 'Space Wolves', B: 'Orks' }, me: 'B', final: null }), null);
  // an unfinished game: any record of the pairing, the nearest in time
  assert.equal(R.matchLog(recs, { factions: { A: 'Space Wolves', B: 'Orks' }, me: 'A', final: null, at: 1e9 }), recs[0]);
  const game = (id, saved, A, B, over = true) => ({ id, saved, armies: { A: 'Space Wolves', B: 'Orks' }, mission: { me: 'A', battleReady: { A: true, B: true }, game: { over, A: { primary: A - 10, secondary: 0 }, B: { primary: B - 10, secondary: 0 } } } });
  const games = [game('g1', new Date(4000).toISOString(), 30, 35), game('g2', new Date(900000).toISOString(), 30, 35), game('g3', new Date(5000).toISOString(), 30, 35, false), game('g4', new Date(5000).toISOString(), 31, 35)];
  assert.equal(R.gameForRecord(games, rec({})), 'g1');
  assert.equal(R.gameForRecord(games, rec({ final: null })), null);
});

test('playedSteps: one step per battle round from the live table; snaps, then the prediction record, then the round before', () => {
  const p = played();
  const s = R.playedSteps(p, 5);
  assert.deepEqual(s.steps.map(x => x.name), ['Deploy', 'Turn 1', 'Turn 2', 'Turn 3', 'Turn 4', 'Turn 5']);
  assert.deepEqual(s.recorded, [1, 2, 3, 4, 5]);
  assert.deepEqual(s.missing, []);
  assert.notEqual(s.steps[2].tokens, p.steps[2].tokens, 'a copy, not the live table\'s own tokens');
  assert.deepEqual(s.steps[3].tokens['A:gh'], { x: 13, y: 10 });
  // a live table with steps up to round 2: round 3 from its last snap, round 4 from the record, round 5 from round 4
  const q = { steps: p.steps.slice(0, 3), snaps: [{ round: 3, turn: 'A', tokens: { 'A:gh': tok(1, 1) } }, { round: 3, turn: 'B', tokens: { 'A:gh': tok(2, 2) } }] };
  const log = { turns: [{ round: 4, turn: 'B', units: [{ tk: 'A:gh', x: 7, y: 8, left: 10 }] }] };
  const s2 = R.playedSteps(q, 5, log);
  assert.deepEqual(s2.steps[3].tokens, { 'A:gh': { x: 2, y: 2 } });
  assert.deepEqual(s2.steps[4].tokens, { 'A:gh': { x: 7, y: 8 } });
  assert.deepEqual(s2.steps[5].tokens, { 'A:gh': { x: 7, y: 8 } });
  assert.deepEqual(s2.missing, [5]);
});

test('buildReview: "As played" from a finished game, with the score of every player turn and what the forecast said', () => {
  const log = { format: 'combat-calc-gamelog', started: 123, turns: [{ round: 1, turn: 'A', units: [], forecast: { win: 0.48, margin: -2 } }, { round: 2, turn: 'B', units: [], forecast: { win: 0.4, margin: -6 } }] };
  const res = R.buildReview({ id: 'g1', name: 'SW v Orks', me: 'A', first: 'A', game: tracker(), ready: { A: true, B: true }, played: played(), units, lossDead: R.deathRounds(tracker().lossLog, groups), log, now: new Date(0) });
  assert.equal(res.ok, true);
  assert.equal(res.steps.length, 6);
  const rv = res.review;
  assert.equal(rv.game, 'g1');
  assert.equal(rv.first, 'A');
  assert.equal(rv.over, true);
  assert.equal(rv.rounds, 5);
  assert.deepEqual(rv.final, { A: 30, B: 35 });
  assert.equal(rv.turns.length, 10);
  assert.deepEqual(rv.turns[0].said, { win: 0.48, margin: -2 });
  assert.deepEqual(rv.turns[3].said, { win: 0.4, margin: -6 });
  assert.equal(rv.turns[1].said, null);
  assert.deepEqual(rv.dead, {}, 'both destroyed units have a models-lost record');
  assert.deepEqual(rv.cards, [{ side: 'B', round: 3, turn: 'B', id: 'behind-enemy-lines', vp: 5 }]);
  assert.deepEqual(rv.lossLog, tracker().lossLog);
  assert.deepEqual(res.notes, []);
  assert.ok(JSON.stringify(rv).length < 4000, 'the record is small');
});

test('buildReview: what it cannot do, and what it says it skipped', () => {
  assert.match(R.buildReview({ game: { turnsDone: 0 }, played: played() }).why, /nothing to review/);
  assert.match(R.buildReview({ game: tracker(), played: null }).why, /without the Board’s live table/);
  const g = { ...tracker(), over: false, round: 3, turnsDone: 5, A: { ...tracker().A, destroyed: ['Grey Hunters'] } };
  const p = played();
  p.steps = p.steps.slice(0, 4);
  p.snaps = p.snaps.filter(s => s.round >= 2 && s.round <= 3);
  p.out = { 'B:mn': true };
  const res = R.buildReview({ id: 'g2', game: g, first: null, played: p, units, lossDead: {}, log: null });
  assert.equal(res.ok, true);
  assert.equal(res.steps.length, 4, 'Deploy to the round in progress');
  assert.equal(res.review.first, 'A');
  assert.equal(res.review.final, null);
  const notes = res.notes.join(' | ');
  assert.match(notes, /first turn was not recorded: taken as A/);
  assert.match(notes, /Turn 1: no positions were kept/);
  assert.match(notes, /not over \(battle round 3\)/);
  assert.match(notes, /when was not recorded: Grey Hunters, Beastboss \(taken as destroyed in battle round 3\)/);
  assert.match(notes, /not in this game/);
  assert.deepEqual(res.review.dead, { 'A:gh': 3, 'B:bb': 3 });
});

test('reviewPath: the start of a branch: my decision in my turn, a chance in the attacker\'s, the rest of its round as it happened', () => {
  const vs = [{ id: 'r', name: 'As played', review: { me: 'A', first: 'B' }, steps: [{}, {}, {}, {}], splits: { 1: { kind: 'decision' }, 2: { kind: 'chance', auto: { atk: 'B:mn', def: 'A:gh' } } } },
    { id: 'x', parent: 'r', from: 1, steps: [null, null, {}] }, { id: 'y', parent: 'r', from: 2, steps: [null, null, null, {}] }, { id: 'z', parent: 'x', from: 2, steps: [null, null, null, {}] }, { id: 'm', name: 'Main', steps: [{}] }];
  assert.deepEqual(R.reviewPath(vs, 0), { ri: 0, vi: 0, meta: vs[0].review, root: true });
  assert.equal(R.reviewPath(vs, 4), null);
  // after Turn 1 (at 1), my decision, B went first: my turn of round 2 is the second; their turn 2 already happened
  const x = R.reviewPath(vs, 1);
  assert.deepEqual([x.at, x.side, x.startRound, x.startTurn, x.kind], [1, 'A', 2, 1, 'decision']);
  assert.deepEqual(x.cap, { A: 2, B: 1 }, 'my models lost in their turn of round 2 count; theirs lost in my turn do not');
  // after Turn 2, a chance (their Meganobz destroy my Grey Hunters): their turn of round 3, the first
  const y = R.reviewPath(vs, 2);
  assert.deepEqual([y.at, y.side, y.startRound, y.startTurn, y.kind], [2, 'B', 3, 0, 'chance']);
  assert.deepEqual(y.cap, { A: 2, B: 2 });
  // a branch of a branch: from where its line leaves "As played"
  assert.equal(R.reviewPath(vs, 3).at, 1);
  assert.equal(R.refKey(x, 2), 'rev0:1:1:2');
});

test('lossCap / branchSide: who loses models in which turn', () => {
  // A first: a unit of A is lost in B's turn (the second), a unit of B in A's (the first)
  assert.equal(R.lossCap('A', 3, 0, 'A'), 2);
  assert.equal(R.lossCap('B', 3, 0, 'A'), 2);
  assert.equal(R.lossCap('A', 3, 1, 'A'), 2);
  assert.equal(R.lossCap('B', 3, 1, 'A'), 3);
  assert.equal(R.branchSide({ kind: 'decision' }, 'B'), 'B');
  assert.equal(R.branchSide({ kind: 'chance' }, 'B'), 'A');
  assert.equal(R.branchSide({ kind: 'chance', auto: { atk: 'B:x' } }, 'B'), 'B');
  assert.equal(R.branchSide(null, 'A'), 'A');
});

test('startState: the score of the turn before the start, the cards already scored, the units already gone', () => {
  const rv = R.buildReview({ id: 'g1', me: 'A', first: 'A', game: tracker(), ready: { A: true, B: true }, played: played(), units, lossDead: {} }).review;
  // my turn of round 3 (A first: index 4): after B's turn of round 2
  const s = R.startState(rv, 3, 0, { B: ['Beastboss'] });
  assert.deepEqual([s.A.primary, s.A.secondary, s.B.primary, s.B.secondary], [5, 0, 8, 0]);
  assert.deepEqual(s.B.destroyed, ['Beastboss']);
  assert.deepEqual(s.A.destroyed, []);
  assert.deepEqual(s.B.used, []);
  // B's turn of round 4: the card B scored in round 3 is out of its deck
  const s4 = R.startState(rv, 4, 1, {});
  assert.deepEqual([s4.A.primary, s4.B.primary, s4.B.secondary], [15, 12, 5]);
  assert.deepEqual(s4.B.used, ['behind-enemy-lines']);
  assert.deepEqual(s4.B.fixedVp, { 'behind-enemy-lines': 5 });
  // the start of the game: nothing scored
  assert.deepEqual(R.startState(rv, 1, 0).A, { primary: 0, secondary: 0, destroyed: [], used: [], hand: [], fixedVp: {} });
});

test('outcome: the real result and the points each side lost, in the whole game or from a turn on', () => {
  const rv = R.buildReview({ id: 'g1', me: 'A', first: 'A', game: tracker(), ready: { A: true, B: true }, played: played(), units, lossDead: {} }).review;
  const o = R.outcome(rv, { points: { 'A:sc1': 65, 'B:bb': 85, 'A:gh': 180 }, dead: { 'A:sc1': 3, 'B:bb': 2 } });
  assert.deepEqual([o.result, o.score.me, o.score.them, o.margin, o.lostMe, o.lostThem, o.unitsMe, o.unitsThem], ['loss', 30, 35, -5, 65, 85, 1, 1]);
  // from my turn of round 3 on (index 4): the Beastboss went in my turn of round 2 (before), my Scouts in their turn of round 3 (after)
  const o3 = R.outcome(rv, { points: { 'A:sc1': 65, 'B:bb': 85 }, dead: { 'A:sc1': 3, 'B:bb': 2 } }, 4);
  assert.deepEqual([o3.lostMe, o3.lostThem], [65, 0]);
  // not over: the score as it stands, no result
  const o2 = R.outcome({ ...rv, over: false, final: null, turns: rv.turns.slice(0, 5) }, {});
  assert.deepEqual([o2.result, o2.score.me, o2.score.them], [null, 20, 18]);
});

test('reviewBranch: the alternative keeps only the turn that changes; "As played" names the path it leaves', () => {
  const steps = [0, 1, 2, 3, 4, 5].map(r => ({ name: r ? `Turn ${r}` : 'Deploy', tokens: { 'A:gh': tok(r, r) } }));
  const vs = [{ id: 'r', name: 'As played', review: { me: 'A', first: 'A' }, steps, cur: 2 }];
  const nb = R.reviewBranch(vs, 0, 1);
  assert.equal(nb.parent, 'r');
  assert.equal(nb.from, 1);
  assert.equal(nb.cur, 2);
  assert.equal(nb.steps.length, 3);
  assert.deepEqual(resolveSteps(vs, 1).map(s => s.name), ['Deploy', 'Turn 1', 'Turn 2']);
  assert.notEqual(resolveSteps(vs, 1)[2], steps[2], 'its Turn 2 is its own copy');
  assert.equal(resolveSteps(vs, 1)[1], steps[1], 'Turn 1 is shared');
  assert.deepEqual(vs[0].steps.length, 6, '"As played" keeps every turn');
  assert.equal(vs[0].splits[1].label, 'As played');
  assert.equal(nb.branch.label, 'Instead (Turn 2)');
  const nb2 = R.reviewBranch(vs, 0, 1);
  assert.equal(nb2.branch.label, 'Instead 2 (Turn 2)');
  assert.deepEqual(optionsAt(vs, 0, 1).map(o => o.label), ['As played', 'Instead (Turn 2)', 'Instead 2 (Turn 2)']);
  assert.equal(choiceLabel(vs, 2), 'As played ▸ Instead 2 (Turn 2)');
  const r = R.reviewPath(vs, 2);
  assert.deepEqual([r.at, r.startRound, r.startTurn], [1, 2, 0]);
  // an alternative of an alternative: it leaves "No change"; its forecast still starts where the first one left the game
  vs[1].steps.push({ name: 'Turn 3', tokens: { 'A:gh': tok(9, 9) } });
  const nb3 = R.reviewBranch(vs, 1, 2);
  assert.equal(vs[1].splits[2].label, 'No change');
  assert.equal(nb3.branch.label, 'Instead (Turn 3)');
  const r3 = R.reviewPath(vs, vs.indexOf(nb3));
  assert.deepEqual([r3.at, r3.startRound, r3.root], [1, 2, false]);
});

// ---- 1.227.0: luck vs decisions
const finished = (first = 'A') => R.buildReview({ id: 'g1', me: 'A', first, game: tracker(), ready: { A: true, B: true }, played: played(), units, lossDead: {} }).review;

test('luckSpecs: the deployment, then before and after every player turn; a first-half "after" is the next "before"', () => {
  const sp = R.luckSpecs(finished('B'));
  assert.equal(sp.N, 10);
  assert.equal(sp.first, 'B');
  assert.equal(sp.partial, false);
  assert.equal(sp.D, 't0:0');
  assert.deepEqual(sp.B, ['t0:1', 't1:1', 't2:2', 't3:2', 't4:3', 't5:3', 't6:4', 't7:4', 't8:5', 't9:5']);
  // A_n: from the start of turn n + 1, the positions of round(n) only; the last turn of a finished game: the real result
  assert.deepEqual(sp.A, ['t1:1', 't2:1', 't3:2', 't4:2', 't5:3', 't6:3', 't7:4', 't8:4', 't9:5', null]);
  for (let n = 0; n < 9; n += 2) assert.equal(sp.A[n], sp.B[n + 1], `A_${n} is B_${n + 1}`);
  assert.equal(sp.specs.length, 15, 'D, ten "before", four "after" of a second half (the fifth is the result)');
  const s = Object.fromEntries(sp.specs.map(x => [x.key, x]));
  assert.deepEqual(s['t5:3'], { key: 't5:3', start: 5, startRound: 3, startTurn: 1, side: 'A', last: 3 });
  assert.deepEqual(s['t4:2'], { key: 't4:2', start: 4, startRound: 3, startTurn: 0, side: 'B', last: 2 });
  // a game not over (5 player turns): partial, and the last "after" is a forecast from the next turn
  const half = { ...finished('A'), over: false, final: null, rounds: 3, turns: finished('A').turns.slice(0, 5) };
  const hp = R.luckSpecs(half);
  assert.equal(hp.N, 5);
  assert.equal(hp.partial, true);
  assert.equal(hp.A[4], 't5:3');
  assert.deepEqual(R.luckSpecs({ turns: [] }).specs, []);
  // a luck spec as a review path: the models lost before its start count (lossCap), as for a branch starting there
  const lp = R.luckPath(finished('B'), 0, s['t5:3']);
  assert.deepEqual([lp.root, lp.at, lp.side, lp.startRound, lp.startTurn, lp.cap.A, lp.cap.B], [false, 2, 'A', 3, 1, 3, 2]);
});

test('turnLosses: each unit lost in the other player\'s turn of its battle round; adds up to outcome()', () => {
  const rv = finished('A');
  const deaths = { points: { 'A:sc1': 65, 'B:bb': 85, 'A:gh': 180 }, dead: { 'A:sc1': 3, 'B:bb': 2 } };
  const t = R.turnLosses(rv, deaths);
  // A first: the Beastboss (B) in A's turn of round 2 = index 2; my Scouts in B's turn of round 3 = index 5
  assert.equal(t.them[2], 85);
  assert.equal(t.me[5], 65);
  assert.deepEqual(t.unitsMe[5], ['A:sc1']);
  const o = R.outcome(rv, deaths);
  assert.equal(t.me.reduce((a, v) => a + v, 0), o.lostMe);
  assert.equal(t.them.reduce((a, v) => a + v, 0), o.lostThem);
  assert.equal(R.lossTurn('A', 3, 'A'), 5);
  assert.equal(R.lossTurn('B', 0, 'A'), 0, 'destroyed at the deployment: the first turn');
});

// a forecast value as branchMetrics gives it (my side), with the expected losses by player turn
const fv = (win, margin, lostMe = null, lostThem = null) => ({ win, margin, lostMe: lostMe ? { byTurn: lostMe } : null, lostThem: lostThem ? { byTurn: lostThem } : null });

test('luckSummary: dice by turn and side, moves by round, and they add up to the result less the deployment forecast', () => {
  const rv = finished('B');   // the opponent went first: my turns are the odd ones
  const sp = R.luckSpecs(rv);
  // made-up forecasts: a fixed value per key
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const values = {};
  for (const s of sp.specs) values[s.key] = fv(rnd(), 40 * rnd() - 20, new Array(10).fill(0).map(() => 100 * rnd()), new Array(10).fill(0).map(() => 100 * rnd()));
  const deaths = { points: { 'A:sc1': 65, 'B:bb': 85 }, dead: { 'A:sc1': 3, 'B:bb': 2 } };
  const s = R.luckSummary(rv, { values, losses: R.turnLosses(rv, deaths) });
  assert.equal(s.rows.length, 10);
  assert.equal(s.totals.complete, true);
  assert.deepEqual(s.rows.map(r => r.mover).join(''), 'BABABABABA');
  assert.deepEqual(s.rows.filter(r => r.mine).map(r => r.n), [1, 3, 5, 7, 9]);
  // the last turn ends at the real result: a 30-35 loss
  assert.deepEqual([s.rows[9].actual, s.rows[9].after.win, s.rows[9].after.margin], [true, 0, -5]);
  // the identity: start + all the dice + all the moves = the end (win chance and margin)
  const { start, end, luck, moves } = s.totals;
  assert.ok(Math.abs(start.win + luck.total.win + moves.win - end.win) < 1e-12, JSON.stringify(s.totals));
  assert.ok(Math.abs(start.margin + luck.total.margin + moves.margin - end.margin) < 1e-9);
  assert.ok(Math.abs(luck.mine.win + luck.theirs.win - luck.total.win) < 1e-12);
  // each row: after - before; moves on the first turn of a round only, from the turn before's "after" (D for round 1)
  assert.ok(Math.abs(s.rows[0].moves.win - (values['t0:1'].win - values['t0:0'].win)) < 1e-12);
  assert.ok(Math.abs(s.rows[4].moves.win - (values['t4:3'].win - values['t4:2'].win)) < 1e-12);
  assert.equal(s.rows[3].moves, null);
  assert.ok(Math.abs(s.rows[3].luck.win - (values['t4:2'].win - values['t3:2'].win)) < 1e-12);
  assert.ok(Math.abs(s.rows[2].luck.win - (values['t3:2'].win - values['t2:2'].win)) < 1e-12);
  // expected losses of turn n: B_n's byTurn[n]; actual: the record (Beastboss in my turn of round 2 = 3; Scouts in theirs of round 3 = 4)
  assert.equal(s.rows[6].lost.exp.me, values['t6:4'].lostMe.byTurn[6]);
  assert.equal(s.rows[6].lost.exp.them, values['t6:4'].lostThem.byTurn[6]);
  assert.deepEqual([s.rows[3].lost.act.them, s.rows[4].lost.act.me, s.rows[4].lost.act.them], [85, 65, 0]);
  assert.equal(s.totals.lost.act.me, 65);
  // a forecast missing (not worked out, or out of date): no totals, no verdict
  const some = { ...values };
  delete some['t5:3'];
  const p = R.luckSummary(rv, { values: some });
  assert.equal(p.totals.complete, false);
  assert.equal(p.totals.luck, null);
  assert.equal(p.verdict.kind, null);
  assert.equal(p.rows[5].before, null);
  assert.equal(p.rows[4].after, null);
});

test('luckSummary: decisions - the best alternative at each split against "As played" from the same moment; the verdict', () => {
  const rv = finished('A');
  const sp = R.luckSpecs(rv);
  // a game that slid from 50% to a loss in steps of the dice: -5 points in each of their turns, the moves nothing
  const values = {};
  let w = 0.5;
  values[sp.D] = fv(w, 0);
  for (let n = 0; n < 10; n++) {
    values[sp.B[n]] ??= fv(w, 0);
    if (n % 2 === 1) w -= 0.05;
    if (sp.A[n]) values[sp.A[n]] = fv(w, 0);
  }
  const ref = fv(0.3, -6), alt1 = fv(0.36, -3), alt2 = fv(0.28, -2), alt3 = fv(0.2, -9);
  const decisions = [
    { at: 2, vi: 3, label: 'Instead (Turn 3)', kind: 'decision', ref, alt: alt1 },
    { at: 2, vi: 4, label: 'Instead 2 (Turn 3)', kind: 'decision', ref, alt: alt2 },
    { at: 3, vi: 5, label: 'Instead (Turn 4)', kind: 'decision', ref, alt: alt3 },
    { at: 1, vi: 6, label: 'Their charge fails', kind: 'chance', ref, alt: fv(0.9, 20) },
    { at: 4, vi: 7, label: 'Instead (Turn 5)', kind: 'decision', ref: null, alt: alt1 },
  ];
  const s = R.luckSummary(rv, { values, decisions });
  assert.equal(s.decisions.tested, 4, 'a chance outcome is not a decision');
  assert.equal(s.decisions.missing, 1);
  assert.deepEqual(s.decisions.splits.map(x => [x.round, x.label, +x.win.toFixed(4), +x.margin.toFixed(4), x.n]), [[3, 'Instead (Turn 3)', 0.06, 4, 2], [4, 'Instead (Turn 4)', -0.1, -3, 1]]);
  assert.ok(Math.abs(s.decisions.cost.win - 0.06) < 1e-12);
  assert.ok(Math.abs(s.decisions.cost.margin - 4) < 1e-12);
  assert.equal(s.decisions.best.label, 'Instead (Turn 3)');
  // the dice: the five turns of theirs at -5 each, the last of them ending at the real loss (0)
  assert.ok(Math.abs(s.totals.luck.theirs.win + 0.5) < 1e-9 && Math.abs(s.totals.luck.mine.win) < 1e-9, JSON.stringify(s.totals.luck));
  assert.equal(s.verdict.kind, 'dice');
  assert.match(s.verdict.headline, /Mostly the dice \(against you\)/);
  assert.match(s.verdict.line, /^Dice: −50% \(your turns 0, theirs −50\) · moves vs standing still: 0% · decisions you tested: −6% \(Turn 3: “Instead \(Turn 3\)” \+6%\)$/);
  // nothing explored: the turns that cost most are where to try a What if
  const none = R.luckSummary(rv, { values });
  assert.match(none.verdict.line, /decisions: none tested/);
  assert.match(none.verdict.headline, /no What if tested/);
  assert.ok(none.suggest.length >= 1 && none.suggest.every(x => x.win <= -R.LUCK_NOISE));
  assert.equal(none.suggest[0].kind, 'dice');
});

test('luckVerdict: the thresholds', () => {
  const T = (dice, moves = 0) => ({ complete: true, luck: { total: { win: dice, margin: 0 }, mine: { win: dice / 2, margin: 0 }, theirs: { win: dice / 2, margin: 0 } }, moves: { win: moves, margin: 0 } });
  const D = (cost) => ({ tested: 1, splits: [{ at: 2, round: 3, label: 'X', win: cost, margin: 0 }], cost: { win: Math.max(0, cost), margin: 0 }, best: { at: 2, round: 3, label: 'X', win: cost } });
  assert.equal(R.luckVerdict(T(-0.05), D(0.04)).kind, 'close');
  assert.equal(R.luckVerdict(T(-0.30), D(0.05)).kind, 'dice');
  assert.equal(R.luckVerdict(T(-0.30), D(0.02)).kind, 'dice');
  assert.equal(R.luckVerdict(T(-0.05), D(0.15)).kind, 'decisions');
  assert.equal(R.luckVerdict(T(-0.02), D(0.12)).kind, 'decisions');
  assert.equal(R.luckVerdict(T(-0.20), D(0.15)).kind, 'both');
  assert.match(R.luckVerdict(T(0.25), D(-0.05)).headline, /for you/);
  assert.match(R.luckVerdict(T(0.25), D(-0.05)).line, /decisions you tested: 0% \(Turn 3: “X” −5%, no better\)/);
  assert.equal(R.luckVerdict({ complete: false }, null).kind, null);
});
