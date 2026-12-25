// The window framework's state (BasePhase.gd:35-60): the Godot member fields
// live in state.phase_state.base (types and defaults: src/phases/state.generated.ts,
// BASE_DEFAULT), written through diffs. Per-action locals Godot kept as members
// (_window_sync_diffs, _window_result_extra, _ev_depth, _ev_baseline) live in
// a per-dispatch WindowRun keyed by the Tx (never serialised; they do not
// outlive the action in Godot either — see README for _ev_baseline).

import { owned } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import type { Tx } from '../../core/tx.ts';
import type { EngineContext } from '../context.ts';
import type { Action, ProcessResult, State } from '../../core/registry.ts';
import { BASE_DEFAULT } from '../../phases/state.generated.ts';
import type { BasePhaseLocal } from '../../phases/state.generated.ts';
import { cloneForState } from '../../core/structured-clone.ts';

export type Dict = { [key: string]: any };

/** One queued window: {player, window_id, ctx[, katah_only]}. */
export interface WindowEntry {
  player: number;
  window_id: string;
  ctx: Dict;
  katah_only?: boolean;
}

/** {player, window_id, offers, ctx} while a human decides. */
export interface PendingWindow {
  player: number;
  window_id: string;
  offers: Dict[];
  ctx: Dict;
}

/**
 * What a phase supplies to the framework (the BasePhase virtuals a subclass
 * overrides, plus the resume methods Godot called by name).
 */
export interface WindowPhaseSpec {
  /** GameStateData.Phase int (BasePhase.phase_type). */
  phaseType: number;
  /** resume methods by Godot name: called as `method(ctx, window_last_result)` when the queue drains. */
  resume?: { [method: string]: (w: WindowCtx, resumeCtx: Dict, lastResult: Dict) => ProcessResult };
  /** BasePhase._execute_window_followup override: true = the follow-up paused the phase. Default: Godot's loud refusal (logged, effect skipped). */
  executeFollowup?(w: WindowCtx, player: number, windowId: string, followup: Dict, useCtx: Dict): boolean;
  /** BasePhase._window_attacking_unit_id override (Shooting / Fight: the active shooter / fighter). */
  attackingUnitId?(w: WindowCtx): string;
  /** BasePhase._window_action_attacker_id override. */
  actionAttackerId?(action: Action): string;
  /** BasePhase._phase_resolves_deadly_demise override (Shooting / Fight). */
  resolvesDeadlyDemise?: boolean;
  /** BasePhase._resolve_deadly_demise_if_applicable override. Default: the generic version (needs 2.5 Deadly Demise). */
  resolveDeadlyDemise?(w: WindowCtx, unitId: string): void;
  /** BasePhase._window_exempt_action override (ShootingPhase.gd:1449): true = `type` stays legal while a window is pending. */
  windowExempt?(ctx: EngineContext, state: State, type: string): boolean;
}

/** Per-dispatch locals (Godot members that never survive an action). */
export interface WindowRun {
  syncDiffs: Change[];
  resultExtra: Dict;
  evDepth: number;
  evBaseline: { alive: { [id: string]: true }; shocked: { [id: string]: true } } | null;
}

const runs = new WeakMap<Tx, WindowRun>();

/** Everything a framework call needs. */
export interface WindowCtx {
  ctx: EngineContext;
  state: State;
  tx: Tx;
  phase: WindowPhaseSpec;
  run: WindowRun;
}

export function windowCtx(ctx: EngineContext, state: State, tx: Tx, phase: WindowPhaseSpec): WindowCtx {
  let run = runs.get(tx);
  if (run === undefined) {
    run = { syncDiffs: [], resultExtra: {}, evDepth: 0, evBaseline: null };
    runs.set(tx, run);
  }
  return { ctx, state, tx, phase, run };
}

const BASE = 'phase_state.base';

/** state.phase_state.base with BASE_DEFAULT for every missing field (read-only). */
export function base(state: State): BasePhaseLocal {
  const b = (state.phase_state?.base ?? {}) as Partial<BasePhaseLocal>;
  return { ...BASE_DEFAULT, ...b } as BasePhaseLocal;
}

/** Write one BasePhase member (a diff, applied now). */
export function setBase<K extends keyof BasePhaseLocal>(w: WindowCtx, field: K, value: BasePhaseLocal[K]): void {
  w.tx.apply('window', [{ op: 'set', path: `${BASE}.${String(field)}`, value: owned(cloneForState(value)) }]);
}

/** Fresh BasePhase members for a phase being entered (a new Godot Node). */
export function resetBaseDiffs(): Change[] {
  return [{ op: 'set', path: BASE, value: owned(cloneForState(BASE_DEFAULT)) }];
}

export const queue = (s: State): WindowEntry[] => base(s)._window_queue as WindowEntry[];
export const pending = (s: State): PendingWindow | Dict => base(s)._window_pending;

/** BasePhase.has_pending_stratagem_window. */
export function hasPendingStratagemWindow(state: State): boolean {
  return Object.keys(base(state)._window_pending ?? {}).length > 0;
}

/** BasePhase.get_pending_stratagem_window. */
export function getPendingStratagemWindow(state: State): Dict {
  return base(state)._window_pending;
}

/** BasePhase.get_pending_stratagem_window_decider: the pending window's owner, 0 when none. */
export function getPendingStratagemWindowDecider(state: State): number {
  return Math.trunc(Number(base(state)._window_pending?.player ?? 0)) || 0;
}

/** BasePhase._window_blocks_phase_completion. */
export function windowBlocksPhaseCompletion(state: State): boolean {
  return hasPendingStratagemWindow(state) || base(state)._window_followup_pending || getPendingStratagemWindowDecider(state) > 0;
}

/** BasePhase.allows_cross_turn_action: the decider of the pending window/follow-up may act out of turn. */
export function allowsCrossTurnAction(state: State, action: Action): boolean {
  const claimed = Math.trunc(Number(action.player ?? -1));
  return claimed > 0 && getPendingStratagemWindowDecider(state) === claimed;
}
