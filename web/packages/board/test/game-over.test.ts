// Main._show_game_over_dialog / GameOverDialog on the board: the winner line (VICTORY! / DEFEAT for a networked seat,
// "<faction> Wins!", DRAW), the reason, the final score and the rounds; null while the game goes on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gameOverHtml, gameOverView } from '../src/hud.ts';

const st = (meta: Record<string, unknown>) => ({ meta: { battle_round: 5, ...meta }, factions: { '1': { name: 'Adeptus Custodes' }, '2': { name: 'Orks' } }, players: { '1': { vp: 42, primary_vp: 30, secondary_vp: 12 }, '2': { vp: 10, primary_vp: 10, secondary_vp: 0 } } });

test('gameOverView: Godot GameOverDialog lines', () => {
  assert.equal(gameOverView(st({})), null, 'round 5, not ended: the game goes on');
  const g = gameOverView(st({ game_ended: true, winner: 1 }))!;
  assert.equal(g.title, 'Adeptus Custodes Wins!');
  assert.equal(g.reason, 'All 5 battle rounds completed');
  assert.deepEqual(g.players.map((p) => `${p.name}: ${p.vp} VP  (Primary ${p.primary} + Secondary ${p.secondary})`), ['Adeptus Custodes: 42 VP  (Primary 30 + Secondary 12)', 'Orks: 10 VP  (Primary 10 + Secondary 0)']);
  assert.equal(g.rounds, 'Battle Rounds: 5 / 5');
  assert.equal(gameOverView(st({ game_ended: true, winner: 1 }), 1)!.title, 'VICTORY!');
  assert.equal(gameOverView(st({ game_ended: true, winner: 1 }), 2)!.title, 'DEFEAT');
  assert.equal(gameOverView(st({ game_ended: true, winner: 0 }))!.title, 'DRAW');
  assert.equal(gameOverView(st({ battle_round: 6, winner: 2 }))!.rounds, 'Battle Rounds: 5 / 5', 'past round 5 is over too; shown as 5 / 5');
  assert.equal(gameOverView(st({ game_ended: true, winner: 2, game_end_reason: 'tabled' }))!.reason, 'Player 1 has no models remaining');
  const html = gameOverHtml(g);
  assert.ok(html.includes('id="board-game-over"') && html.includes('class="game-over-title p1"') && html.includes('FINAL SCORE'));
});

test('gameOverView: a room ended the game outside the engine (turn timeout, concede) while the state still plays on', () => {
  const live = st({ battle_round: 3 });
  assert.equal(gameOverView(live), null);
  const g = gameOverView(live, 2, { winner: 1, reason: 'concede' })!;
  assert.equal(g.title, 'DEFEAT', 'the seat that conceded');
  assert.equal(g.reason, 'Player 2 surrendered');
  assert.equal(g.rounds, 'Battle Rounds: 3 / 5');
  assert.equal(gameOverView(live, 1, { winner: 1, reason: 'turn_timeout' })!.reason, 'Player 2 ran out of time');
});

test('NetBoardSession.gameOver mirrors the client (the room game_over / snapshot)', async () => {
  const { NetBoardSession } = await import('../src/net-session.ts');
  const client = { state: { meta: { phase: 11, battle_round: 3 } }, decisions: new Map(), submit() {}, decide() {}, gameOver: null as { winner: number; reason: string } | null };
  const s = new NetBoardSession(client as never, {} as never, 2);
  assert.equal(s.gameOver(), null);
  client.gameOver = { winner: 1, reason: 'concede' };
  assert.deepEqual(s.gameOver(), { winner: 1, reason: 'concede' });
});
