// What every MovementPhase function gets: the engine context, the live state,
// the dispatch's Tx and the stratagem-window context (BasePhase members).

import type { Change } from '../../core/diff.ts';
import type { Action, EngineContext, ProcessResult, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { logText } from '../../engine/context.ts';
import type { LogMessage } from '../../engine/context.ts';
import { windowCtx } from '../../engine/windows/state.ts';
import type { WindowCtx } from '../../engine/windows/state.ts';
import { MOVEMENT_WINDOW_SPEC } from './spec.ts';

export interface MCtx {
  ctx: EngineContext;
  state: State;
  tx: Tx;
  w: WindowCtx;
}

export function mctx(ctx: EngineContext, state: State, tx: Tx): MCtx {
  return { ctx, state, tx, w: windowCtx(ctx, state, tx, MOVEMENT_WINDOW_SPEC) };
}

export function fromWindow(w: WindowCtx): MCtx {
  return { ctx: w.ctx, state: w.state, tx: w.tx, w };
}

/** BasePhase.create_result(success, changes, error, extra). */
export function result(success: boolean, changes: Change[] = [], error = '', extra: { [k: string]: unknown } = {}): ProcessResult {
  const r: ProcessResult = success ? { success: true, changes } : { success: false, error };
  for (const k of Object.keys(extra)) if (!(k in r)) r[k] = extra[k];
  return r;
}

/** BasePhase.log_phase_message: "[<phase_type>][INFO] msg" to the debug log. */
export function logPhase(m: MCtx | EngineContext, message: LogMessage, level = 'INFO'): void {
  const ctx = 'ctx' in m ? m.ctx : m;
  ctx.logger.info(() => `[7][${level}] ${logText(message)}`);
}

export type { Action, Change, ProcessResult };
