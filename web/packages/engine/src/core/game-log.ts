// The player-facing Game Log (Godot: GameEventLog.add_player_entry(player, text), a global
// autoload the UI's log panel reads). Not game state: nothing here is written to the state, the
// replay hash or the recordings.
//
// gameLog(ctx, player, text, line?) does what the codex ports did so far, the debug logger line
// (by default "[GameEventLog P<player>] <text>"; pass the module's own `line` to keep its debug
// log byte-identical), and ALSO emits {type: 'game_log', player, text} into the events of the
// pipeline run in progress (dispatch / startPhase / endOfFrame: DispatchResult.events, in order
// with the run's other events), so the UI can show it. Godot's log is global: a line written by
// code that a run calls (a hook, a query) goes to that run; a nested run (an AI lookahead
// dispatch) has its own events. Outside any run only the logger line is written.

import type { LogMessage } from '../engine/context.ts';
import type { EngineContext } from './registry.ts';
import type { Tx } from './tx.ts';
import type { GameLogEntryType } from '../engine/events.ts';

const SINKS: Tx[] = [];

/** Run `fn` with `tx` receiving the game-log events (the pipeline's entry points). */
export function withGameLogSink<T>(tx: Tx, fn: () => T): T {
  SINKS.push(tx);
  try {
    return fn();
  } finally {
    SINKS.pop();
  }
}

/** GameEventLog.add_player_entry(player, text): the logger line, plus a game_log event for the run in progress. */
export function gameLog(ctx: Pick<EngineContext, 'logger'>, player: number, text: string, line?: LogMessage): void {
  ctx.logger.info(line ?? (() => `[GameEventLog P${player}] ${text}`));
  const tx = SINKS[SINKS.length - 1];
  if (tx !== undefined) tx.emit({ type: 'game_log', player, text });
}

/**
 * GameEventLog.add_combat_header / add_combat_detail / add_combat_result / add_info_entry(text): a Game Log line with
 * no player prefix (the text exactly as Godot adds it, its leading spaces included). The logger line is
 * GameEventLog._add_entry's DebugLogger line; a game_log_entry event goes to the run in progress.
 */
export function gameLogEntry(ctx: Pick<EngineContext, 'logger'>, entry: GameLogEntryType, text: string): void {
  ctx.logger.info(() => `GameEventLog: ${text}`);
  const tx = SINKS[SINKS.length - 1];
  if (tx !== undefined) tx.emit({ type: 'game_log_entry', entry, text });
}
