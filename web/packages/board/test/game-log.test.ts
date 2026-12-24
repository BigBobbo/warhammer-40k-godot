// The web Game Log (Godot GameEventLog / GameLogPanel): the combat lines (add_combat_header / detail / result: the
// engine's game_log_entry events) beside the player entries, in event order; a networked session keeps the lines of
// EVERY room result, the AI's and the opponent's included (Godot's log shows both sides).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gameLogLines } from '../src/flows.ts';
import { NetBoardSession } from '../src/index.ts';
import type { NetMessage } from '../src/index.ts';
import { engineTables } from './support/cf-g01.ts';

const shot = [
  { type: 'game_log', player: 1, text: 'Lootas shoots at Custodian Guard' },
  { type: 'action_taken', actionType: 'RESOLVE_SHOOTING' },
  { type: 'game_log_entry', entry: 'combat_detail', text: '  To Hit: needed 4+ — rolled [5, 2, 6] — 2/3 hit' },
  { type: 'game_log_entry', entry: 'combat_detail', text: '  Custodian Guard Saves vs Deffgun: Armour Save 3+ (AP -1) — rolled [1, 4] — 1 passed, 1 failed' },
  { type: 'game_log_entry', entry: 'combat_result', text: '  Result: 1 model destroyed (1/2 saves passed)' },
];

test('gameLogLines: combat lines (game_log_entry) keep their text and kind, in order with the player entries', () => {
  assert.deepEqual(gameLogLines(shot), [
    { player: 1, text: 'Lootas shoots at Custodian Guard' },
    { player: 0, text: '  To Hit: needed 4+ — rolled [5, 2, 6] — 2/3 hit', entry: 'combat_detail' },
    { player: 0, text: '  Custodian Guard Saves vs Deffgun: Armour Save 3+ (AP -1) — rolled [1, 4] — 1 passed, 1 failed', entry: 'combat_detail' },
    { player: 0, text: '  Result: 1 model destroyed (1/2 saves passed)', entry: 'combat_result' },
  ]);
});

test("NetBoardSession.gameLog: every room result's lines, any seat's, oldest first", () => {
  const client = { state: { meta: {}, units: {}, board: {} }, decisions: new Map(), submit() {}, decide() {} };
  const net = new NetBoardSession(client, engineTables(), 1);
  net.received({ t: 'result', seq: 1, action: { type: 'SHOOT' }, by: 1, events: shot } as NetMessage);
  // the AI's (seat 2) result: the board's own dispatches never see it
  net.received({ t: 'result', seq: 2, action: { type: 'SHOOT' }, by: 2, events: [{ type: 'game_log_entry', entry: 'combat_result', text: '  Result: No models destroyed (2/2 saves passed)' }] } as NetMessage);
  net.received({ t: 'rejected', actionType: 'SHOOT', reason: 'x' } as NetMessage);
  assert.deepEqual(net.gameLog.map((l) => l.text), [
    'Lootas shoots at Custodian Guard',
    '  To Hit: needed 4+ — rolled [5, 2, 6] — 2/3 hit',
    '  Custodian Guard Saves vs Deffgun: Armour Save 3+ (AP -1) — rolled [1, 4] — 1 passed, 1 failed',
    '  Result: 1 model destroyed (1/2 saves passed)',
    '  Result: No models destroyed (2/2 saves passed)',
  ]);
});

