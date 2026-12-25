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

/** One Game Log line: a player entry (add_player_entry: P<player>), or with `entry` a combat / info line (no player). */
export interface GameLogLine {
  player: number;
  text: string;
  /** add_combat_header / add_combat_detail / add_combat_result / add_info_entry: shown as written, no "P<n>:". */
  entry?: GameLogEntryType;
  /** add_ability_entry (gameLogAbility): a passive-ability line, GameLogPanel's 'Abilities' filter (hidden by default). */
  ability?: true;
}

const isObj = (v: unknown): v is { [k: string]: unknown } => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * THE Game Log builder (Godot has one GameEventLog): a run's events -> its Game Log lines, in the order Godot writes
 * them. Every view of the log reads it (the board's #game-log, the HUD's Log tab), so they list the same lines:
 * the 'game_log' player entries (gameLog above), the 'game_log_entry' combat / info lines (gameLogEntry), and the
 * charge phase's own add_player_entry calls (its 'game_event_log' phase signal).
 */
export function gameLogLinesOf(events: readonly unknown[] | undefined): GameLogLine[] {
  const out: GameLogLine[] = [];
  for (const e of events ?? []) {
    if (!isObj(e)) continue;
    if (typeof e.text === 'string' && e.text === '') continue;
    if (e.type === 'game_log' && typeof e.text === 'string') out.push(e.entry_type === 'ability' ? { player: Number(e.player ?? 0), text: e.text, ability: true } : { player: Number(e.player ?? 0), text: e.text });
    else if (e.type === 'game_log_entry' && typeof e.text === 'string') out.push({ player: 0, text: e.text, entry: (e.entry ?? 'info') as GameLogEntryType });
    else if (e.type === 'phase_signal' && e.name === 'game_event_log' && isObj(e.data) && typeof e.data.text === 'string') out.push({ player: Number(e.data.player ?? 0), text: e.data.text });
  }
  return out;
}

/** How a line reads in the log: "P<n>: text" for a player entry, the text as written for a combat / info line. */
export function gameLogLineText(l: GameLogLine): string {
  return l.entry !== undefined ? l.text : `P${l.player}: ${l.text}`;
}

/** GameEventLog.add_ability_entry(player, text): a passive / always-on ability line (Godot entry type 'ability', which
 *  GameLogPanel files under its 'Abilities' filter, hidden by default). The logger line is Godot's _add_entry
 *  DebugLogger line ("GameEventLog: P<player>: <text>"); the event is a game_log event with entry_type 'ability'. */
export function gameLogAbility(ctx: Pick<EngineContext, 'logger'>, player: number, text: string): void {
  ctx.logger.info(() => `GameEventLog: P${player}: ${text}`);
  const tx = SINKS[SINKS.length - 1];
  if (tx !== undefined) tx.emit({ type: 'game_log', player, text, entry_type: 'ability' });
}
