// core/game-log.ts gameLog: GameEventLog.add_player_entry as the logger line it always was plus a
// {type: 'game_log', player, text} event in the events of the pipeline run in progress (not state).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, dispatch, gameLog, PhaseRegistry, startPhase } from '../src/core/index.ts';
import type { Action, EngineContext, PhaseHandler, State } from '../src/core/index.ts';
import type { LogMessage } from '../src/engine/context.ts';
import { Phase } from '../src/state/schema.ts';

function baseState(): State {
  return {
    meta: { phase: Phase.COMMAND, active_player: 1, battle_round: 1, turn_number: 1, first_turn_player: 1, defender: 1, game_config: { player1_type: 'HUMAN', player2_type: 'AI' } },
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    factions: {},
    units: {},
    board: {},
    phase_log: [],
    history: [],
  };
}

function setup(process: (ctx: EngineContext, state: State, action: Action) => void, enter?: (ctx: EngineContext) => void): { ctx: EngineContext; lines: string[] } {
  const lines: string[] = [];
  const push = (m: LogMessage): void => void lines.push(typeof m === 'function' ? m() : m);
  const handlers: PhaseHandler[] = Object.values(Phase).map((p) => ({
    phase: p,
    actionTypes: new Set(['ACT']),
    enter: enter ? (c) => enter(c) : undefined,
    validate: () => ({ valid: true }),
    process: (c, s, a) => {
      process(c, s, a);
      return { success: true, changes: [] };
    },
  }));
  const ctx = createContext({ registry: new PhaseRegistry(handlers), logger: { debug: push, info: push, warn: push, error: push } });
  return { ctx, lines };
}

test('gameLog inside a dispatch: a game_log event in the result, the logger line as before, the state untouched', () => {
  const { ctx, lines } = setup((c) => {
    gameLog(c, 2, 'Neutronium Cascade Mine: rolls 5');
    gameLog(c, 1, 'second', 'GameEventLog P1: second'); // a module's own line format, kept byte-identical
  });
  const state = baseState();
  const before = JSON.stringify(state);
  const r = dispatch(ctx, state, { type: 'ACT', player: 1 });
  assert.equal(r.success, true);
  const logs = r.events.filter((e) => e.type === 'game_log');
  assert.deepEqual(logs, [
    { type: 'game_log', player: 2, text: 'Neutronium Cascade Mine: rolls 5' },
    { type: 'game_log', player: 1, text: 'second' },
  ]);
  assert.ok(lines.includes('[GameEventLog P2] Neutronium Cascade Mine: rolls 5'));
  assert.ok(lines.includes('GameEventLog P1: second'));
  // Only the pipeline's own phase_log entry changed the state, as without the log line.
  const after = JSON.parse(JSON.stringify(state));
  after.phase_log = [];
  assert.equal(JSON.stringify(after), JSON.stringify({ ...JSON.parse(before), phase_log: [] }));
});

test('gameLog in startPhase (phase entry) goes to its events; outside any run only the logger line is written', () => {
  const { ctx, lines } = setup(() => {}, (c) => gameLog(c, 1, 'entered'));
  const r = startPhase(ctx, baseState());
  assert.deepEqual(r.events.filter((e) => e.type === 'game_log'), [{ type: 'game_log', player: 1, text: 'entered' }]);
  gameLog(ctx, 2, 'outside');
  assert.ok(lines.includes('[GameEventLog P2] outside'));
});

test('a nested dispatch (AI lookahead) keeps its own game_log events', () => {
  let inner: ReturnType<typeof dispatch> | null = null;
  const { ctx } = setup((c, _s, a) => {
    if (a.nested === true) {
      gameLog(c, 1, 'inner');
      return;
    }
    gameLog(c, 1, 'outer-before');
    inner = dispatch(c, baseState(), { type: 'ACT', player: 1, nested: true });
    gameLog(c, 1, 'outer-after');
  });
  const r = dispatch(ctx, baseState(), { type: 'ACT', player: 1 });
  assert.deepEqual(r.events.filter((e) => e.type === 'game_log').map((e) => (e as { text: string }).text), ['outer-before', 'outer-after']);
  assert.deepEqual(inner!.events.filter((e) => e.type === 'game_log').map((e) => (e as { text: string }).text), ['inner']);
});
