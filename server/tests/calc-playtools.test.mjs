// Table tools of the Play view: pace clock, chess clock, command points,
// per-turn score log, undo (public/calc/playtools.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const T = await import(new URL('../public/calc/playtools.mjs', import.meta.url).href);
const MIN = 60000;
const game = () => T.ensureGame({ round: 1, next: null, A: { hand: [], used: [], primary: 0, secondary: 0, destroyed: [] }, B: { hand: [], used: [], primary: 0, secondary: 0, destroyed: [] } }, { fresh: true });

test('milestones: the GW Grand Tournament ones for a 3-hour round, scaled for other lengths', () => {
  const m = T.milestones(180);
  assert.deepEqual(m.filter(x => x.round).map(x => [x.round, T.fmtHm(x.left)]), [[1, '1:55'], [2, '1:15'], [3, '0:45'], [4, '0:25'], [5, '0:00']]);
  assert.equal(T.fmtHm(m[1].left), '2:35', 'deployment done with 2:35 left');
  // a 2.5-hour round: the same share of the time
  assert.deepEqual(T.milestones(150).filter(x => x.round).map(x => x.left), [96, 63, 38, 21, 0]);
});

test('pace: on pace before the milestone, behind after it', () => {
  // battle round 2 of a 3-hour round should be done with 1:15 left
  const ok = T.paceStatus(180, 100 * MIN, 2);
  assert.equal(ok.target, 75);
  assert.equal(ok.behind, 0);
  assert.equal(Math.round(ok.dueIn), 25, '25 minutes until the milestone');
  const late = T.paceStatus(180, 60 * MIN, 2);
  assert.equal(late.behind, 15, 'still in round 2 with 1:00 left: 15 minutes behind');
  assert.equal(T.paceStatus(180, 4 * MIN, 4).noNewRound, true, 'under 5 minutes: no new battle round without a judge');
  assert.equal(T.paceStatus(180, 4 * MIN, 5).noNewRound, false, 'the last round is already under way');
});

test('clock text', () => {
  assert.equal(T.fmtClock(3 * 3600000), '3:00:00');
  assert.equal(T.fmtClock(85 * MIN), '1:25:00');
  assert.equal(T.fmtClock(59999), '1:00', 'rounds up to the second shown');
  assert.equal(T.fmtClock(7000), '0:07');
  assert.equal(T.fmtClock(-5000), '0:00', 'never negative');
});

test('round timer: start, pause, resume, set by hand, reset — from timestamps, so it survives a reload', () => {
  const c = T.newClock();
  let now = 1_000_000;
  assert.equal(T.roundLeft(c, now), 180 * MIN);
  assert.equal(T.roundStarted(c), false);
  T.roundStart(c, now);
  now += 30 * MIN;
  assert.equal(T.roundLeft(c, now), 150 * MIN);
  // what is stored is enough to rebuild the clock (a reload keeps it running)
  const again = JSON.parse(JSON.stringify(c));
  assert.equal(T.roundLeft(again, now + MIN), 149 * MIN);
  T.roundPause(c, now);
  now += 10 * MIN;
  assert.equal(T.roundLeft(c, now), 150 * MIN, 'paused: time does not pass');
  assert.equal(T.roundRunning(c), false);
  T.roundStart(c, now);
  now += 5 * MIN;
  assert.equal(T.roundLeft(c, now), 145 * MIN);
  T.roundSetLeft(c, 100, now);
  assert.equal(T.roundLeft(c, now + MIN), 99 * MIN, 'a judge\'s time call');
  now += 500 * MIN;
  assert.equal(T.roundLeft(c, now), 0, 'stops at zero');
  T.roundReset(c);
  assert.equal(T.roundLeft(c, now), 180 * MIN);
});

test('chess clock: only the running side loses time; passing and pausing', () => {
  const c = T.newClock();
  let now = 5_000;
  assert.equal(T.chessLeft(c, 'A', now), 85 * MIN, 'UKTC: 1:25 each');
  T.chessRun(c, 'A', now);
  now += 10 * MIN;
  assert.equal(T.chessLeft(c, 'A', now), 75 * MIN);
  assert.equal(T.chessLeft(c, 'B', now), 85 * MIN);
  T.chessRun(c, 'B', now);        // pass the clock
  now += 4 * MIN;
  assert.equal(T.chessLeft(c, 'A', now), 75 * MIN);
  assert.equal(T.chessLeft(c, 'B', now), 81 * MIN);
  T.chessPause(c, now);
  now += 60 * MIN;
  assert.deepEqual([T.chessLeft(c, 'A', now), T.chessLeft(c, 'B', now)], [75 * MIN, 81 * MIN], 'paused');
  T.chessRun(c, 'B', now);
  now += 200 * MIN;
  assert.equal(T.chessLeft(c, 'B', now), 0, 'a clock stops at zero');
  T.chessReset(c);
  assert.equal(T.chessStarted(c), false);
});

test('command points: 1CP each in every Command phase; one extra CP per battle round', () => {
  const g = game();
  assert.deepEqual([g.A.cp, g.B.cp], [1, 1], 'from the first Command phase');
  T.endTurn(g, 'A');              // A's turn done -> B's Command phase
  assert.deepEqual([g.A.cp, g.B.cp, g.round, g.next], [2, 2, 1, 'B']);
  T.endTurn(g, 'A');              // B's turn done -> round 2, A's Command phase
  assert.deepEqual([g.A.cp, g.B.cp, g.round, g.next], [3, 3, 2, 'A']);
  // a discard for CP: once per battle round
  assert.equal(T.canExtraCp(g, 'A'), true);
  assert.equal(T.extraCp(g, 'A').ok, true);
  assert.equal(g.A.cp, 4);
  const again = T.extraCp(g, 'A');
  assert.equal(again.ok, false);
  assert.match(again.why, /already gained the one extra CP of battle round 2/);
  assert.equal(g.A.cp, 4);
  assert.equal(T.extraCp(g, 'B').ok, true, 'each player has their own');
  T.endTurn(g, 'A'); T.endTurn(g, 'A');   // -> round 3
  assert.equal(g.round, 3);
  assert.equal(T.extraCp(g, 'A').ok, true, 'a new battle round');
});

test('turns: A then B, the next battle round after the second turn, and the battle ends after round 5', () => {
  const g = game();
  const seq = [];
  let res;
  for (let i = 0; i < 10; i++) { seq.push(`${g.round}${g.next ?? 'A'}`); res = T.endTurn(g, 'A'); }
  assert.deepEqual(seq, ['1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B', '5A', '5B']);
  assert.deepEqual([res.ended, g.over, g.round], [true, true, 5], 'no round 6');
  assert.equal(g.turnsDone, 10);
  assert.deepEqual([g.A.cp, g.B.cp], [10, 10], '1CP each in each of the 10 Command phases');
  // the player who goes second
  const h = game();
  T.endTurn(h, 'B');
  assert.deepEqual([h.round, h.next], [1, 'A']);
  T.endTurn(h, 'B');
  assert.deepEqual([h.round, h.next], [2, 'B']);
});

test('score sheet: what each player scored in each battle round, from the totals entered turn by turn', () => {
  const g = game();
  // round 1: A scores 5 secondary in its turn; B scores 4 primary + 5 secondary in its turn, A 2 more secondary
  g.A.secondary += 5;
  assert.deepEqual(T.turnDelta(g).A, { primary: 0, secondary: 5 });
  T.endTurn(g, 'A');
  g.B.primary += 4; g.B.secondary += 5; g.A.secondary += 2;
  T.endTurn(g, 'A');
  // round 2, A's turn (in progress): A 10 primary
  g.A.primary += 10;
  const s = T.scoreSheet(g);
  assert.deepEqual(s.rows[0], { round: 1, A: { primary: 0, secondary: 7 }, B: { primary: 4, secondary: 5 } });
  assert.deepEqual(s.rows[1].A, { primary: 10, secondary: 0 }, 'the turn in progress counts in its round');
  assert.deepEqual(s.total, { A: { primary: 10, secondary: 7 }, B: { primary: 4, secondary: 5 } });
  assert.equal(s.hasBefore, false);
  // a correction (minus) lands in the round it was made in
  g.A.primary -= 2;
  assert.deepEqual(T.scoreSheet(g).rows[1].A, { primary: 8, secondary: 0 });
  // changing the round by hand files what was scored under the round it was scored in
  T.flushTurn(g, 'A');
  g.round = 4;
  g.A.primary += 5;
  const s2 = T.scoreSheet(g);
  assert.deepEqual([s2.rows[1].A.primary, s2.rows[3].A.primary], [8, 5]);
  // sums always equal the totals
  for (const X of ['A', 'B']) for (const k of ['primary', 'secondary']) assert.equal(s2.rows.reduce((a, r) => a + r[X][k], 0), s2.total[X][k]);
});

test('a game from an older version (no log): its score is shown as "before", nothing is lost', () => {
  const old = { round: 3, next: 'A', A: { hand: [], used: [], primary: 12, secondary: 5, destroyed: [] }, B: { hand: [], used: [], primary: 9, secondary: 3, destroyed: [] } };
  T.ensureGame(old);
  assert.deepEqual([old.A.cp, old.B.cp], [0, 0], 'CP unknown: the player sets it');
  old.A.primary += 5;
  const s = T.scoreSheet(old);
  assert.deepEqual(s.rows[2].A, { primary: 5, secondary: 0 });
  assert.equal(s.hasBefore, true, 'what was scored before the sheet existed is in no battle round');
  assert.deepEqual(s.before, { A: { primary: 12, secondary: 5 }, B: { primary: 9, secondary: 3 } });
  assert.equal(s.total.A.primary, 17);
  assert.equal(s.rows.reduce((a, r) => a + r.A.primary, 0) + s.before.A.primary, s.total.A.primary, 'rounds + before = total');
});

test('undo: the tracker before each change, newest first, at most 30 steps', () => {
  const g = game();
  const stack = [];
  T.pushUndo(stack, g, 'score');
  g.A.primary = 5;
  T.pushUndo(stack, g, 'turn done');
  T.endTurn(g, 'A');
  T.pushUndo(stack, g, 'nothing');
  T.pushUndo(stack, g, 'nothing again');
  assert.equal(stack.length, 3, 'an unchanged tracker is not stored twice');
  stack.pop();
  let u = T.popUndo(stack);
  assert.equal(u.label, 'turn done');
  assert.deepEqual([u.game.round, u.game.next, u.game.A.primary, u.game.A.cp], [1, null, 5, 1]);
  u = T.popUndo(stack);
  assert.equal(u.game.A.primary, 0);
  assert.equal(T.popUndo(stack), null);
  for (let i = 0; i < 50; i++) { g.A.primary = i; T.pushUndo(stack, g, 'x'); }
  assert.equal(stack.length, T.UNDO_MAX);
});

test('event: layouts cycle A, B, C; the record counts wins, losses, draws and VP of the rounds with a result', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(T.cycleLayout), [1, 2, 3, 1, 2, 3], 'GW GT pack 4.2: A, B, C, then the cycle again');
  const rounds = [{ score: { me: 87, opp: 62 } }, { score: { me: 55, opp: 70 } }, { score: { me: 71, opp: 71 } }, { score: { me: 90, opp: null } }, { layout: 2 }];
  assert.deepEqual(T.eventRecord(rounds), { played: 3, wins: 1, losses: 1, draws: 1, vpFor: 213, vpAgainst: 203 });
  assert.equal(T.roundPlayed(rounds[3]), false, 'half a result is not a result');
  assert.deepEqual(T.eventRecord([]), { played: 0, wins: 0, losses: 0, draws: 0, vpFor: 0, vpAgainst: 0 });
});

test('more than 15VP of primary or of secondary in one battle round is flagged (Event Companion)', () => {
  const g = game();
  g.A.primary += 15;
  assert.deepEqual(T.capWarnings(g), [], '15 is the limit, not over it');
  g.A.primary += 2; g.B.secondary += 16;
  assert.deepEqual(T.capWarnings(g), [
    { side: 'A', round: 1, kind: 'primary', vp: 17, over: 2, last: false },
    { side: 'B', round: 1, kind: 'secondary', vp: 16, over: 1, last: false },
  ]);
  // the next battle round starts from zero
  T.endTurn(g, 'A'); T.endTurn(g, 'A');
  g.A.primary += 10;
  assert.deepEqual(T.capWarnings(g).map(w => `${w.side}${w.round}${w.kind}`), ['A1primary', 'B1secondary'], 'round 2 is within the limit');
  // the last round: the warning says that end-of-battle VP are outside the limit
  const h = game();
  for (let i = 0; i < 8; i++) T.endTurn(h, 'A');
  h.A.primary += 20;
  assert.deepEqual(T.capWarnings(h), [{ side: 'A', round: 5, kind: 'primary', vp: 20, over: 5, last: true }]);
});

test('Fixed Missions: what a card pays at a time, 20VP a card, and the secondary VP follow', () => {
  assert.deepEqual(T.fixedSteps('4 VP per enemy unit with Starting Strength 13+ destroyed (max 20 per game).'), [4]);
  assert.deepEqual(T.fixedSteps('3 VP per enemy CHARACTER model destroyed, +1 each with W4+ (max 20 per game).'), [3, 4]);
  assert.deepEqual(T.fixedSteps('2 VP for three quarters, 4 VP for four (max 20 per game).'), [2, 4]);
  const g = game();
  assert.equal(T.scoreFixed(g, 'A', 'assassination', 4), 4);
  assert.deepEqual([g.A.fixedVp.assassination, g.A.secondary], [4, 4]);
  for (let i = 0; i < 5; i++) T.scoreFixed(g, 'A', 'assassination', 4);
  assert.deepEqual([g.A.fixedVp.assassination, g.A.secondary], [20, 20], 'a card stops at 20VP');
  assert.equal(T.scoreFixed(g, 'A', 'assassination', 3), 0);
  // a mistake taken back
  assert.equal(T.scoreFixed(g, 'A', 'assassination', -1), -1);
  assert.deepEqual([g.A.fixedVp.assassination, g.A.secondary], [19, 19]);
  // the second card: the secondary total stops at 45
  g.A.secondary = 43;
  assert.equal(T.scoreFixed(g, 'A', 'bring-it-down', 4), 2);
  assert.deepEqual([g.A.fixedVp['bring-it-down'], g.A.secondary], [2, 45]);
  assert.equal(T.scoreFixed(g, 'B', 'engage-on-all-fronts', -1), 0, 'nothing to take back');
});

test('chess clock: the pause is locked unless switched off; under 5 minutes a player may pause (UKTC)', () => {
  const c = T.newClock();
  let now = 1000;
  assert.equal(T.chessLocked(c), true);
  assert.equal(T.chessLocked({ ...c, lock: undefined }), true, 'a clock saved before the lock existed is locked');
  T.chessRun(c, 'A', now);
  now += 10 * MIN;
  assert.equal(T.chessMayPause(c, now), false, '1:15 and 1:25 left: only a referee pauses');
  now += 71 * MIN;
  assert.equal(T.chessLeft(c, 'A', now), 4 * MIN);
  assert.equal(T.chessMayPause(c, now), true, 'A has under 5 minutes: may pause to call a referee');
  c.lock = false;
  assert.equal(T.chessLocked(c), false);
  assert.equal(T.chessMayPause(T.chessRun(T.newClock(), 'A', 0) && { ...T.newClock(), lock: false }, 0), true);
});

test('a stratagem\'s RESTRICTIONS line is kept by the tracker (15.01): Insane Bravery once per battle, Rapid Ingress not in the first battle round', () => {
  // 15.04 Insane Bravery: "RESTRICTIONS: You cannot use this stratagem more than once per battle."
  const bravery = { name: 'INSANE BRAVERY', cp: 1, restrictions: 'You cannot use this stratagem more than once per battle.' };
  // 15.07 Rapid Ingress: "RESTRICTIONS: You cannot use this stratagem during the first battle round."
  const ingress = { name: 'RAPID INGRESS', cp: 1, restrictions: 'You cannot use this stratagem during the first battle round.' };
  const g = game();
  g.A.cp = 5; g.B.cp = 5;
  assert.equal(T.stratBarred(g, 'A', bravery), '');
  assert.equal(T.useStrat(g, 'A', bravery, 'A').ok, true);
  assert.equal(T.stratUses(g, 'A', 'Insane Bravery'), 1, 'by name, whatever the case');
  // a later battle round, another phase: still once per battle - and no CP is spent on the refused use
  g.round = 3; g.phase = 'command';
  const again = T.useStrat(g, 'A', bravery, 'A');
  assert.equal(again.ok, false);
  assert.match(again.why, /already used in this battle: once per battle$/);
  assert.equal(g.A.cp, 4);
  assert.equal(T.stratBarred(g, 'B', bravery), '', 'the other player has not used theirs');
  // Rapid Ingress: not in battle round 1, from round 2 on it is
  g.round = 1;
  assert.match(T.useStrat(g, 'B', ingress, 'A').why, /cannot be used during the first battle round/);
  assert.equal(g.B.cp, 5);
  g.round = 2;
  assert.equal(T.useStrat(g, 'B', ingress, 'A').ok, true);
  // codex wordings: once (ever), once per battle round, a named pair of battle rounds
  const once = { name: 'X', cp: 0, restrictions: 'You can only use this Stratagem once.' };
  const perRound = { name: 'Y', cp: 0, restrictions: 'You can only use this Stratagem once per battle round.' };
  const late = { name: 'Z', cp: 0, restrictions: 'You cannot use this Stratagem during the first or second battle rounds.' };
  g.phase = 'movement';
  assert.equal(T.useStrat(g, 'A', once, 'A').ok, true); assert.equal(T.useStrat(g, 'A', perRound, 'A').ok, true);
  assert.match(T.stratBarred(g, 'A', late), /first or second battle rounds/);
  g.round = 3; g.phase = 'shooting';
  assert.notEqual(T.stratBarred(g, 'A', once), '');
  assert.equal(T.stratBarred(g, 'A', perRound), '', 'a new battle round');
  assert.equal(T.stratBarred(g, 'A', late), '');
  // a limit per target, per turn or per phase is not a limit on the stratagem in the battle: left to the players
  for (const text of ['You cannot use this stratagem on the same ADEPTUS CUSTODES CHARACTER model more than once per battle.', 'Each model can only be targeted with this Stratagem once per battle.',
    'You cannot select the same unit as the target of this Stratagem more than once per battle round.', 'You can only use this Stratagem once per turn.', '']) {
    const st = { name: 'W', cp: 0, restrictions: text };
    g.phase = 'charge'; assert.equal(T.useStrat(g, 'A', st, 'A').ok, true);
    g.phase = 'fight'; assert.equal(T.stratBarred(g, 'A', st), '', text);
    g.strats = g.strats.filter(s => s.name !== 'W');
  }
});

test('battle-shock as the tracker words it: a roll for a battle-shocked unit too, and it lasts until a roll is passed (08.03)', () => {
  // 08.03: "one battle-shock roll (01.07) for each unit in their army that fulfils one or both of the following conditions:
  // That unit is currently battle-shocked. That unit is at, or below, half-strength. If a unit was battle-shocked at the
  // start of this step and its battle-shock roll during this step succeeds, it is no longer battle-shocked."
  assert.match(T.BATTLE_SHOCK_STEP, /08\.03/);
  assert.match(T.BATTLE_SHOCK_STEP, /battle-shocked or at or below half-strength/, 'both conditions (it named half strength only)');
  assert.match(T.BATTLE_SHOCK_STEP_NOTE, /passes is no longer battle-shocked/);
  assert.match(T.BATTLE_SHOCK_STEP_NOTE, /fails stays battle-shocked/);
  // the ⚡ chip of the live table: not "until its next Command phase" (10th edition), and what "Turn done" does to the flag
  assert.match(T.BATTLE_SHOCK_FLAG, /until it passes a battle-shock roll in its Command phase \(08\.03\)/);
  assert.doesNotMatch(T.BATTLE_SHOCK_FLAG, /until its next Command phase/);
  assert.match(T.BATTLE_SHOCK_FLAG, /tick it again if that roll fails/);
});

test('Heroic Intervention: the Coach says which of its two modes it names (15.11)', () => {
  // "+1CP - Into the Fray: When making the charge roll, if the result is greater than 6 (after modifiers), change it to 6.
  //  When selecting charge targets, you can select any enemy units that are within 6" of your unit and within the maximum distance."
  assert.match(T.HEROIC_NOTE, /15\.11/);
  assert.match(T.HEROIC_NOTE, /Leap to Defend: a charge at a unit that made a charge move/);
  assert.match(T.HEROIC_NOTE, /Into the Fray \(\+1 CP: a charge at any enemy unit within 6", the charge roll counted as 6 at most\), is not named/);
});

test('the views use these sentences (the old wordings are gone from the Board and the Play tab)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = (n) => readFileSync(new URL(`../public/calc/${n}`, import.meta.url), 'utf8');
  const board = src('boardview.mjs'), play = src('missionview.mjs');
  assert.ok(board.includes('ctx.esc(BATTLE_SHOCK_FLAG)') && !board.includes('until its next Command phase'), 'the ⚡ chip of the live table');
  assert.ok(play.includes('PT.BATTLE_SHOCK_STEP') && !play.includes('Battle-shock tests: units at or below half strength'), 'the Command-phase checklist');
  assert.ok(board.includes('esc(HEROIC_NOTE)'), 'the Coach\'s "Not counted" list');
  assert.ok(board.includes("stratUses(g, me, 'Insane Bravery')") && board.includes('Insane Bravery (1 CP) passes it, once per battle (15.04)'), 'the Coach offers Insane Bravery once per battle');
  assert.ok(play.includes('PT.stratBarred(g, X, s)') && play.includes('<b>Restrictions:</b>'), 'Stratagems now: the Restrictions line, and Use is off when it bars the stratagem');
  assert.ok(src('briefview.mjs').includes('<b>Restrictions:</b>'), 'the brief: what they can do in your turn');
});

test('(1.220.0) Score: each secondary card scored, by battle round, and a Fixed card taken back', () => {
  const g = game();
  T.logCard(g, 'A', 'assassination', 5, 'A');
  T.logCard(g, 'A', 'no-prisoners', 0, 'A');            // nothing counted: not logged
  g.round = 2;
  T.logCard(g, 'A', 'bring-it-down', 4, 'A');
  T.logCard(g, 'A', 'bring-it-down', 4, 'B');           // the same card twice in a round: one line
  T.logCard(g, 'B', 'a-grievous-blow', 4, 'B');
  T.logCard(g, 'B', 'a-grievous-blow', -4, 'B');        // a Fixed card's mistake taken back
  const by = T.cardsByRound(g, 5);
  assert.deepEqual(by.A[0], [{ id: 'assassination', vp: 5 }]);
  assert.deepEqual(by.A[1], [{ id: 'bring-it-down', vp: 8 }]);
  assert.deepEqual(by.B[1], [], 'taken back to 0: not listed');
  assert.equal(g.cardLog.length, 5);
  // an old save has no card log
  const old = { round: 1, A: { hand: [], used: [], primary: 0, secondary: 0, destroyed: [] }, B: { hand: [], used: [], primary: 0, secondary: 0, destroyed: [] } };
  assert.deepEqual(T.cardsByRound(old, 5).A[0], []);
  assert.deepEqual(T.ensureGame(old).cardLog, []);
});

test('(1.220.0) CP log: the Command phase CP, a discard, a stratagem', () => {
  const g = game();
  T.endTurn(g, 'A', 5);                                  // A's turn done: B's Command phase, 1CP each
  assert.deepEqual(g.cpLog.map(e => [e.side, e.delta, e.why]), [['A', 1, "B's Command phase"], ['B', 1, "B's Command phase"]]);
  T.extraCp(g, 'B');
  T.useStrat(g, 'B', { name: 'Fire Overwatch', cp: 1, phase: 'movement', turn: 'opponent' }, 'B');
  assert.deepEqual(g.cpLog.slice(2).map(e => [e.side, e.delta, e.why]), [['B', 1, 'card discarded'], ['B', -1, 'Fire Overwatch']]);
  T.logCp(g, 'A', 0, 'nothing');
  assert.equal(g.cpLog.length, 4, 'a change of 0 is not logged');
});
