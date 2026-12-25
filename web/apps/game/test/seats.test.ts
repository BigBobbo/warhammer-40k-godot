// MainMenu's per-seat Human / AI and play-and-pass names (W12-4): the local mode for the two seat types, the seat types
// a mode shows, GameState.get_player_display_name, and the remembered picks in the stored settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiSeatsOf, humanSeatsOf, modeForSeatTypes, seatDisplayName, seatTypesForMode } from '../src/core/seats.ts';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/core/settings.ts';

test('two seat types make the local mode; a human can be P2 against an AI P1', () => {
  assert.deepEqual(modeForSeatTypes('human', 'human'), { mode: 'hotseat' });
  assert.deepEqual(modeForSeatTypes('human', 'ai'), { mode: 'vs_ai', aiSeat: 2 });
  assert.deepEqual(modeForSeatTypes('ai', 'human'), { mode: 'vs_ai', aiSeat: 1 });
  assert.deepEqual(modeForSeatTypes('ai', 'ai'), { mode: 'watch' });
  // and the game's seats follow (play.ts aiSeats / humanSeats)
  assert.deepEqual(aiSeatsOf('vs_ai', 1), [1]);
  assert.deepEqual(humanSeatsOf('vs_ai', 1), [2]);
});

test('a mode shows its seat types (vs AI: the remembered AI seat; online: both human)', () => {
  assert.deepEqual(seatTypesForMode('hotseat'), { 1: 'human', 2: 'human' });
  assert.deepEqual(seatTypesForMode('vs_ai'), { 1: 'human', 2: 'ai' });
  assert.deepEqual(seatTypesForMode('vs_ai', 1), { 1: 'ai', 2: 'human' });
  assert.deepEqual(seatTypesForMode('watch'), { 1: 'ai', 2: 'ai' });
  assert.deepEqual(seatTypesForMode('host'), { 1: 'human', 2: 'human' });
});

test('get_player_display_name: the seat name, else "Player N"', () => {
  const st = { meta: { game_config: { player1_name: '  Alice ', player2_name: '' } } };
  assert.equal(seatDisplayName(st, 1), 'Alice');
  assert.equal(seatDisplayName(st, 2), 'Player 2');
  assert.equal(seatDisplayName(null, 1), 'Player 1');
});

test('the stored new-game picks keep the AI seat and the names (20 characters, trimmed); old records get the defaults', () => {
  assert.equal(DEFAULT_SETTINGS.newGame.aiSeat, 2);
  assert.deepEqual(DEFAULT_SETTINGS.newGame.names, { 1: '', 2: '' });
  const s = normalizeSettings({ newGame: { aiSeat: 1, names: { 1: '  A very long commander name indeed ', 2: 'Bob' } } });
  assert.equal(s.newGame.aiSeat, 1);
  assert.deepEqual(s.newGame.names, { 1: 'A very long commande', 2: 'Bob' });
  const old = normalizeSettings({ newGame: { mode: 'vs_ai' } });
  assert.equal(old.newGame.aiSeat, 2);
  assert.deepEqual(old.newGame.names, { 1: '', 2: '' });
});
