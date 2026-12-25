// The live table -> the what-if's start (src/whatif-table.mjs liveTableFor): sides (army in the Godot army format,
// engine player = the side's deployment zone, each combat unit's members as game unit ids), the tracker's round /
// turn / first player / VP / CP, the board's tokens as given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';

const A = await import(new URL('../src/adapter.mjs', import.meta.url).href);
const W = await import(new URL('../src/whatif-table.mjs', import.meta.url).href);
const list = (n) => readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8');
const load = (n) => { const army = A.importArmy(list(n)); A.setAttachments(army, A.suggestAttachments(army)); return army; };
const day = new Date(2026, 0, 1);

test('liveTableFor: sides, engine players from the zones, game unit ids per member, the tracker, the tokens', () => {
  const armies = { A: load('gw-orks-1000.txt'), B: load('nr-custodes-1995.txt') };
  const tokens = { 'A:u1': { x: 10, y: 50, rot: 0, models: [{ dx: 0, dy: 0, label: 'x', leader: false, rot: 0 }] } };
  const input = { layout: 'take_and_hold_mirror_1', deployment: 'take_and_hold', zoneA: 2, tokens, out: ['B:u9'], shock: [] };
  const game = { round: 2, turn: 'B', first: 'A', vp: { A: 5, B: 7 }, cp: { A: 1, B: 2 } };
  const { table, problems } = W.liveTableFor(input, { armies, game, armyToGame: A.armyToGame, today: day });
  assert.equal(table.sides.A.player, 2, 'side A deploys in zone 2: engine player 2');
  assert.equal(table.sides.B.player, 1);
  assert.equal(table.round, 2);
  assert.equal(table.active, 'B');
  assert.equal(table.firstTurn, 'A');
  assert.deepEqual(table.vp, { A: 5, B: 7 });
  assert.deepEqual(table.cp, { A: 1, B: 2 });
  assert.equal(table.tokens, tokens, 'the board tokens are handed over as they are');
  assert.deepEqual(table.out, ['B:u9']);
  assert.equal(table.layout, 'take_and_hold_mirror_1');
  for (const X of ['A', 'B']) {
    const s = table.sides[X], army = armies[X];
    assert.equal(s.units.length, army.units.length, `${X}: one entry per combat unit`);
    assert.deepEqual(s.units.map(u => u.key), army.units.map(u => u.key));
    const game = A.armyToGame(army, day).game;
    assert.deepEqual(Object.keys(s.army.units).sort(), Object.keys(game.units).sort(), `${X}: the Godot army of armyToGame`);
    const ids = s.units.flatMap(u => u.members.map(m => m.gameId)).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, `${X}: every game unit at most once`);
    for (const id of ids) assert.ok(game.units[id], `${X}: ${id} is a unit of the Godot army`);
    // a leader member is marked, and its game unit is a character of the army
    for (const u of s.units) for (const m of u.members.filter(m => m.leader)) assert.ok(m.gameId, `${X}: leader ${m.name} has a game unit`);
  }
  assert.ok(problems.every(p => /has no engine unit/.test(p)), problems.join('; '));
  assert.ok(problems.length <= 1, `at most one unresolved member on these lists: ${problems.join('; ')}`);
});

test('liveTableFor: defaults (round 1, side A to move, no first player), and a side with no army is a problem', () => {
  const armies = { A: load('gw-orks-1000.txt'), B: { units: [] } };
  const { table, problems } = W.liveTableFor({ layout: 'l', deployment: 'd', zoneA: 1, tokens: {} }, { armies, game: {}, armyToGame: A.armyToGame, today: day });
  assert.equal(table.round, 1);
  assert.equal(table.active, 'A');
  assert.equal('firstTurn' in table, false);
  assert.equal(table.sides.A.player, 1);
  assert.deepEqual(problems, ['side B has no army']);
});

test('gameIds: roster index -> the game unit id each roster prefix adds', () => {
  const army = load('gw-orks-1000.txt');
  const ids = W.gameIds(army, A.armyToGame, day);
  const all = Object.keys(A.armyToGame(army, day).game.units);
  assert.deepEqual(Object.values(ids).sort(), [...all].sort(), 'every game unit is some roster entry\'s');
});

test('liveTableLabel: factions, round and who is to move', () => {
  assert.equal(W.liveTableLabel({ A: { faction: 'Orks' }, B: { faction: 'Adeptus Custodes' } }, { round: 2, turn: 'B' }), 'Calc live table · Orks vs Adeptus Custodes · round 2, Adeptus Custodes to move');
});

// C1 x SIM merge: SIM's Play › Table "🔀 What if…" chip and C1's map 🔮 Simulate button both used data-action
// "board-whatif"; with two `case 'board-whatif'` labels in boardAction's one switch the first won, so 🔮 Simulate opened
// SIM's what-if (and returned early without a live table) and C1's overlay could not be reached. Each button has its
// own action and every label in that switch appears once.
test('boardAction: one case per action (no shadowed label); What if… and 🔮 Simulate route to their own openers', () => {
  const src = readFileSync(new URL('../src/boardview.mjs', import.meta.url), 'utf8');
  const i = src.indexOf('export function boardAction(');
  assert.ok(i >= 0, 'boardAction is defined');
  const body = src.slice(i, src.indexOf('\n}\n', i));
  const labels = [...body.matchAll(/^\s*case\s+'([^']+)'\s*:/gm)].map(m => m[1]);
  assert.ok(labels.length > 100, `the switch's labels are read (${labels.length})`);
  const dup = labels.filter((l, k) => labels.indexOf(l) !== k);
  assert.deepEqual(dup, [], 'a repeated case label is unreachable (the first one wins)');
  const caseBody = (name) => { const k = body.indexOf(`case '${name}':`); assert.ok(k >= 0, `case '${name}'`); return body.slice(k, body.indexOf('case ', k + 6)); };
  assert.match(caseBody('board-whatif-table'), /openWhatIf\(\)/, 'Play › Table "What if…" opens the table what-if (whatif.mjs)');
  assert.match(caseBody('board-whatif'), /openWhatIfOverlay\(\)/, '🔮 Simulate opens the Simulate overlay (whatiftab.mjs)');
  assert.match(src, /data-action="board-whatif-table" id="board-whatif-open"/, 'the live bar chip sends board-whatif-table');
  assert.match(src, /data-action="board-whatif" id="board-whatif"/, 'the map button sends board-whatif');
});
