// phase_log / history (GameState.gd 1435-1469), as diffs instead of direct writes.

import { PHASE_LOG_STRIP_KEYS } from '../state/serializer.ts';
import type { Change } from './diff.ts';
import type { Action, EngineContext, State } from './registry.ts';
import type { Tx } from './tx.ts';

/** GameState.add_action_to_phase_log: a shallow copy without the heavy keys, appended to phase_log. */
export function addActionToPhaseLog(state: State, tx: Tx, action: Action): void {
  const slim: { [key: string]: unknown } = { ...action };
  for (const k of PHASE_LOG_STRIP_KEYS) delete slim[k];
  const changes: Change[] = [];
  if (!Array.isArray(state.phase_log)) changes.push({ op: 'set', path: 'phase_log', value: [] });
  changes.push({ op: 'add', path: 'phase_log', value: slim });
  tx.apply('phase_log', changes);
}

/** GameState.commit_phase_log_to_history: move phase_log into history (bounded, oldest first out). */
export function commitPhaseLogToHistory(ctx: EngineContext, state: State, tx: Tx): void {
  const log = state.phase_log;
  if (!Array.isArray(log) || log.length === 0) return;
  const changes: Change[] = [];
  if (!Array.isArray(state.history)) changes.push({ op: 'set', path: 'history', value: [] });
  changes.push({
    op: 'add',
    path: 'history',
    value: { turn: state.meta.battle_round ?? 1, phase: state.meta.phase, actions: log.slice() },
  });
  const size = (Array.isArray(state.history) ? state.history.length : 0) + 1;
  for (let i = ctx.options.maxHistoryEntries; i < size; i++) changes.push({ op: 'remove', path: 'history', index: 0 });
  changes.push({ op: 'set', path: 'phase_log', value: [] });
  tx.apply('phase_log', changes);
}
