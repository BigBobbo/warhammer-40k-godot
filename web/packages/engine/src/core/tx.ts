// One dispatch's record: every batch applied (in order, with where it came
// from), the reverse ops for undo, the events, and applier issues.

import { applyChanges, applyStrictOps } from './diff.ts';
import type { Change, DiffIssue, ReverseOp, StrictOp } from './diff.ts';
import type { EngineEvent } from './events.ts';

/** Where a batch came from (mirrors the Godot call site). */
export type BatchSource =
  | 'result' // phase process_action result.changes (BasePhase.execute_action)
  | 'mid_action' // apply_state_changes inside a phase's process_action
  | 'action_hook' // CoreHooks.onActionApplied
  | 'phase_log' // GameState.add_action_to_phase_log / commit_phase_log_to_history
  | 'turn_order' // TurnManager seat changes, first-turn player
  | 'phase_exit' // phase exit, revival hooks, phase-scoped flag clear
  | 'phase_transition' // codex on_phase_transition hooks, meta.phase, turn advance
  | 'phase_enter' // the new phase's enter_phase side effects
  | 'game_end' // PhaseManager._handle_game_end
  | 'turn_ending_hook'
  | 'phase_completed' // PhaseManager.phase_completed listeners (CoreHooks.onPhaseCompleted)
  | 'turn_ending' // PhaseManager.turn_ending listeners (CoreHooks.onTurnEnding)
  | string;

export interface AppliedBatch {
  source: BatchSource;
  /** meta.phase when the batch was applied. */
  phase: number;
  changes: Change[];
  /** Strict key/index writes (applyStrict); `changes` is empty for such a batch. */
  strict?: StrictOp[];
}

/** Read-only taps for tools (replayer, recorders). They must not modify state. */
export interface TxObserver {
  /** Right after action_taken: the point where Godot's replay bundles record state_hash_after. */
  actionTaken?(state: { [key: string]: any }, action: { type: string; [key: string]: unknown }): void;
  /** Right after phase_changed and its TurnManager listener (Godot's bundle phase_events hash point). */
  phaseChanged?(state: { [key: string]: any }, phase: number): void;
  /**
   * Where BasePhase emits action_taken but nothing in PhaseManager hears it: the action
   * completed its phase inside process_action (the outgoing instance's action_taken was
   * disconnected), or the game had ended. Bundles from exporter 2.1.0
   * (records_phase_completions) record state_hash_after here (phase_completing actions).
   */
  unroutedActionTaken?(state: { [key: string]: any }, action: { type: string; [key: string]: unknown }): void;
}

export class Tx {
  readonly state: { [key: string]: any };
  readonly batches: AppliedBatch[] = [];
  readonly reverse: ReverseOp[] = [];
  readonly events: EngineEvent[] = [];
  readonly issues: Array<DiffIssue & { source: BatchSource }> = [];
  /** Phases whose enter() asked for a call_deferred completion (run after the cascade). */
  readonly deferredCompletions: number[] = [];
  /** Read-only taps for tools (see DispatchObserver). */
  readonly observer: TxObserver;

  constructor(state: { [key: string]: any }, observer: TxObserver = {}) {
    this.state = state;
    this.observer = observer;
  }

  /** Apply strict key/index writes (StrictOp) and record them as a batch of their own. */
  applyStrict(source: BatchSource, ops: ReadonlyArray<StrictOp> | undefined | null): void {
    if (!ops || ops.length === 0) return;
    const phase = Number(this.state?.meta?.phase ?? -1);
    for (const rev of applyStrictOps(this.state, ops)) this.reverse.push(rev);
    this.batches.push({ source, phase, changes: [], strict: ops.slice() });
  }

  /** Apply a batch now (GameState.apply_state_changes) and record it. Empty batches are not recorded. */
  apply(source: BatchSource, changes: ReadonlyArray<Change> | undefined | null): void {
    if (!changes || changes.length === 0) return;
    const phase = Number(this.state?.meta?.phase ?? -1);
    const r = applyChanges(this.state, changes);
    this.batches.push({ source, phase, changes: changes.slice() });
    for (const rev of r.reverse) this.reverse.push(rev);
    for (const issue of r.issues) this.issues.push({ ...issue, source });
  }

  /**
   * Record a batch the engine already wrote in place (Godot-faithful in-place writes: a lazily stamped loadout, a
   * CAREEN! move), so replays and the net carry it; nothing is applied again. No reverse ops: undo cannot take
   * such a write back (it never could). Empty batches are not recorded.
   */
  recordApplied(source: BatchSource, changes: ReadonlyArray<Change> | undefined | null): void {
    if (!changes || changes.length === 0) return;
    this.batches.push({ source, phase: Number(this.state?.meta?.phase ?? -1), changes: changes.slice() });
  }

  emit(event: EngineEvent): void {
    this.events.push(event);
  }

  /** All applied changes, flattened in application order. */
  allChanges(): Change[] {
    return this.batches.flatMap((b) => b.changes);
  }
}
