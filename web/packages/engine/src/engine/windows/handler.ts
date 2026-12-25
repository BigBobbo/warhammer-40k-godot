// BasePhase.execute_action's window parts (BasePhase.gd:76-123, 203-330) as a
// PhaseHandler wrapper, so every phase gets the window framework the way every
// Godot phase inherited it:
//   * USE_WINDOW_STRATAGEM / DECLINE_WINDOW_STRATAGEM are handled before the
//     phase's own validation;
//   * while a window waits for a human, every other action is refused;
//   * the action's changes are applied, then (outermost action) the event
//     windows it caused open (unit_destroyed / unit_battle_shocked /
//     enemy_unit_has_attacked);
//   * phase completion is held while a window or follow-up is pending;
//   * entering a phase starts fresh BasePhase members and opens the event
//     windows raised by phase-start rules.
//
// Differences from Godot, on purpose:
//   * The phase's result changes are applied here (batch "result") instead of
//     by the pipeline, because the event flush must see them; the pipeline then
//     gets `changes: []`. Godot's SMCodex11e.on_action_applied (core hook
//     onActionApplied, MORTIS SNARES) therefore runs after the flush, not
//     before it (codex only).
//   * Diffs of synchronous (AI) window uses are applied once, when the use
//     happens; Godot re-recorded them in the result (_replay_diffs). They are
//     returned as `window_sync_diffs` for tools that record actions.

import type { Action, EngineContext, PhaseHandler, ProcessResult, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow, resetBaseDiffs, windowBlocksPhaseCompletion, windowCtx } from './state.ts';
import type { WindowPhaseSpec } from './state.ts';
import { WINDOW_ACTION_TYPES, consumeWindowDiffs, openStratagemWindows, processWindowAction, validateWindowAction } from './queue.ts';
import type { WindowEntry } from './state.ts';
import { evSnapshot, windowEventsBegin, windowEventsEnd, windowEventsFlush } from './events.ts';
import { PHASE_END_RESUME, cus11eOpenPhaseEndWindow, cus11eResumeAfterPhaseEnd } from './phase-end.ts';
import { cloneStructured } from '../../core/structured-clone.ts';

/** Actions that stay legal while a window is pending (BasePhase._window_exempt_action). */
const exempt = (type: string): boolean => type.startsWith('DEBUG_');

/** Wrap a phase handler with the stratagem-window framework. */
export function withStratagemWindows(handler: PhaseHandler, phaseSpec: WindowPhaseSpec): PhaseHandler {
  // BasePhase's own resume methods every phase inherits (the Custodes phase_end window, phase-end.ts).
  const spec: WindowPhaseSpec = { ...phaseSpec, resume: { [PHASE_END_RESUME]: (w) => cus11eResumeAfterPhaseEnd(w), ...(phaseSpec.resume ?? {}) } };
  const types = new Set(handler.actionTypes);
  for (const t of WINDOW_ACTION_TYPES) types.add(t);
  return {
    phase: handler.phase,
    actionTypes: types,
    enter(ctx: EngineContext, state: State, tx: Tx) {
      tx.apply('phase_enter', resetBaseDiffs());
      const w = windowCtx(ctx, state, tx, spec);
      w.run.evBaseline = evSnapshot(state);
      const r = handler.enter?.(ctx, state, tx);
      windowEventsFlush(w, null);
      // BasePhase._cus11e_open_phase_start_window (BasePhase.gd:107-110, 589-597): Codex: Adeptus
      // Custodes "at the start of any phase" enhancements, a rule-only window opened only when
      // someone has an offer, and only if this phase is still current (an entry that ended the
      // phase skips it).
      if (Number(state.meta.phase) === handler.phase && ctx.codex.has('enh')) {
        const enh = ctx.codex.first('enh', { ctx, state }) as { phase_start_window_entries?: () => WindowEntry[] } | null;
        const entries = enh?.phase_start_window_entries?.() ?? [];
        if (entries.length > 0) {
          ctx.logger.info(`[StratagemWindow] start of phase ${handler.phase} — Codex: Adeptus Custodes enhancement window(s) for ${JSON.stringify(entries.map((e) => e.player))}`);
          openStratagemWindows(w, entries, '', {});
        }
      }
      consumeWindowDiffs(w);
      return r;
    },
    exit(ctx: EngineContext, state: State, tx: Tx) {
      const r = handler.exit?.(ctx, state, tx);
      if (state.phase_state && Object.prototype.hasOwnProperty.call(state.phase_state, 'base')) tx.apply('phase_exit', [{ op: 'remove', path: 'phase_state.base' }]);
      return r;
    },
    validate(ctx: EngineContext, state: State, action: Action) {
      const type = String(action.type ?? '');
      if (WINDOW_ACTION_TYPES.includes(type)) return validateWindowAction(state, action);
      if (hasPendingStratagemWindow(state) && !exempt(type) && !(phaseSpec.windowExempt?.(ctx, state, type) ?? false)) {
        const msg = `Waiting for Player ${Number(getPendingStratagemWindow(state).player ?? 0)} to decide on a stratagem`;
        return { valid: false, errors: [msg], reason: msg };
      }
      return handler.validate(ctx, state, action);
    },
    process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
      const w = windowCtx(ctx, state, tx, spec);
      windowEventsBegin(w, action);
      const type = String(action.type ?? '');
      const result = WINDOW_ACTION_TYPES.includes(type) ? processWindowAction(w, action) : handler.process(ctx, state, action, tx);
      const outer = windowEventsEnd(w);
      if (!result.success) return result;
      tx.apply('result', result.changes ?? []);
      result.changes = [];
      if (outer) windowEventsFlush(w, result);
      const sync = result.changes;
      if (sync.length > 0) result.window_sync_diffs = sync;
      result.changes = [];
      if (hasPendingStratagemWindow(state)) result.stratagem_window_opened = cloneStructured(getPendingStratagemWindow(state));
      return result;
    },
    shouldComplete: handler.shouldComplete,
    unrecordedCompletion: handler.unrecordedCompletion,
    endOfFrame: handler.endOfFrame,
    completionHold(ctx: EngineContext, state: State, tx?: Tx) {
      if (windowBlocksPhaseCompletion(state)) return 'stratagem_window';
      const own = handler.completionHold?.(ctx, state, tx) ?? null;
      if (own !== null) return own;
      // PhaseManager._on_phase_completed -> BasePhase.cus11e_open_phase_end_window (PhaseManager.gd:440-452)
      if (tx !== undefined && cus11eOpenPhaseEndWindow(windowCtx(ctx, state, tx, spec))) return 'phase_end_window';
      return null;
    },
  };
}
