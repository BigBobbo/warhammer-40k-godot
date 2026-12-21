// Recorded mode: phase handlers that replay what Godot's phases wrote, so the
// REAL core (pipeline, phase machine, turn order, phase log, game end) runs
// around them and must reproduce every recorded state hash.
//
// The recording holds every GameState write in order. The writes the core
// itself makes are dropped from the replayed batches, so the core has to
// regenerate them:
//   * set_phase batches            -> the phase machine's meta.phase diff
//   * set_active_player batches    -> turn order (deployment alternation, first-turn
//                                     player, deployment start, roll-off seat)
//   * the phase-scoped flag clear  -> PhaseManager._clear_phase_scoped_unit_flags
//   * meta.game_ended / meta.winner -> handleGameEnd (the winner itself comes from
//                                     the recording: it is MissionManager's VP summary)
// Everything else is "phase-owned" and replayed: an action step's batches by
// process(), a phase step's batches before set_phase by the outgoing phase's
// exit(), the ones after it by the new phase's enter(); residual writes last.
//
// Limits: phases that call GameState.set_active_player themselves (Formations,
// Scout, Redeployment in Godot) cannot be told apart from TurnManager by the
// recording; a game that reaches those calls diverges here and the report says
// where. A step with two set_phase batches (a nested synchronous completion)
// is reported as unsupported.

import { Phase } from '../state/schema.ts';
import type { Change } from '../core/diff.ts';
import { createContext, PhaseRegistry, seatsFromState } from '../core/registry.ts';
import type { EngineContext, PhaseHandler, PhaseStepResult } from '../core/registry.ts';
import type { Tx } from '../core/tx.ts';
import type { RecordedBatch, ReplaySource, ReplayStep } from './source.ts';

const MACHINE_SRCS = new Set(['set_phase', 'set_active_player']);

function isFlagClear(b: RecordedBatch): boolean {
  return b.changes.length > 0 && b.changes.every((c) => c.op === 'remove' && /^units\.[^.]+\.flags\.embarked_this_phase$/.test(c.path));
}

function isGameEndBatch(b: RecordedBatch): boolean {
  return b.changes.length === 2 && b.changes[0].path === 'meta.game_ended' && b.changes[1].path === 'meta.winner';
}

/** Batches the phase code wrote (replayed); the core's own writes are dropped so the core must regenerate them. */
function phaseOwned(batches: RecordedBatch[], inTail = false): Change[][] {
  // meta.game_ended/winner is core-owned only in the tail (PhaseManager._handle_game_end);
  // inside an END_SCORING action step it is ScoringPhase's own result.
  return batches.filter((b) => !MACHINE_SRCS.has(b.src) && !isFlagClear(b) && !(inTail && isGameEndBatch(b))).map((b) => b.changes);
}

export class RecordedPlayback {
  readonly source: ReplaySource;
  /** Index of the next step not yet replayed. */
  next = 0;
  /** Step whose pre-set_phase batches were already applied by exit(). */
  #exitDoneFor = -1;
  /** Problems the playback itself detected (unsupported recordings, step mismatches). */
  readonly problems: string[] = [];

  constructor(source: ReplaySource) {
    if (!source.hasRecordedDiffs) throw new Error(`${source.label}: recorded mode needs recorded diffs (diff goldens or bundle v2)`);
    this.source = source;
  }

  peek(): ReplayStep | undefined {
    return this.source.steps[this.next];
  }

  #split(step: ReplayStep): { pre: RecordedBatch[]; post: RecordedBatch[] } {
    const batches = step.batches ?? [];
    const sets = batches.filter((b) => b.src === 'set_phase').length;
    if (sets > 1) this.problems.push(`step ${step.step}: ${sets} set_phase batches (nested completion) are not supported`);
    const i = batches.findIndex((b) => b.src === 'set_phase');
    return i < 0 ? { pre: [], post: batches } : { pre: batches.slice(0, i), post: batches.slice(i + 1) };
  }

  #applyAll(tx: Tx, source: string, batches: RecordedBatch[], inTail = false): void {
    for (const c of phaseOwned(batches, inTail)) tx.apply(source, c);
  }

  /** The outgoing phase's exit(): the next step's writes before set_phase. */
  exit(tx: Tx): void {
    const step = this.peek();
    if (step === undefined || step.kind !== 'phase') {
      this.problems.push(`phase exit with no recorded phase step at ${this.next}`);
      return;
    }
    this.#applyAll(tx, 'phase_exit', this.#split(step).pre);
    this.#exitDoneFor = step.step;
  }

  /** The new phase's enter(): the rest of the phase step, residual last; consumes the step. */
  enter(tx: Tx, phase: number): PhaseStepResult {
    const step = this.peek();
    if (step === undefined || step.kind !== 'phase') {
      this.problems.push(`phase ${phase} entered with no recorded phase step at ${this.next}`);
      return {};
    }
    if (step.phase !== phase) this.problems.push(`step ${step.step}: entered phase ${phase}, recording entered ${step.phase}`);
    const { pre, post } = this.#split(step);
    if (this.#exitDoneFor !== step.step) this.#applyAll(tx, 'phase_exit', pre);
    this.#applyAll(tx, 'phase_enter', post);
    tx.applyStrict('phase_enter', step.residual);
    this.next++;
    // Godot entered the following phase before any further action: the
    // phase completed on entry. The recorded order (this phase's phase_changed
    // before the next one's) is call_deferred's.
    const following = this.peek();
    return following !== undefined && following.kind === 'phase' ? { complete: 'deferred' } : {};
  }

  /** An action's process(): every phase-owned write of the action step, residual last; consumes the step. */
  process(tx: Tx, actionType: string): boolean {
    const step = this.peek();
    if (step === undefined || step.kind !== 'action' || step.action?.type !== actionType) {
      this.problems.push(`action ${actionType} does not match recorded step ${this.next} (${step?.kind} ${step?.action?.type ?? ''})`);
      return false;
    }
    this.#applyAll(tx, 'mid_action', step.batches ?? []);
    tx.applyStrict('mid_action', step.residual);
    this.next++;
    return true;
  }

  /** Did Godot complete the phase right after the step just replayed? (A completed game ends with a completion.) */
  completesNow(): boolean {
    const following = this.peek();
    if (following === undefined) return this.source.status === 'completed';
    return following.kind === 'phase' || following.kind === 'tail';
  }

  /** The tail step (writes after the last listener call: end-of-game scoring). */
  takeTail(tx: Tx): number | null {
    const step = this.peek();
    if (step === undefined || step.kind !== 'tail') return null;
    this.#applyAll(tx, 'game_end', step.batches ?? [], true);
    tx.applyStrict('game_end', step.residual);
    const end = (step.batches ?? []).find(isGameEndBatch);
    this.next++;
    return end ? Number(end.changes[1].value) : null;
  }
}

/** A registry whose handlers replay the recording for every phase, plus the context to run it. */
export function recordedContext(source: ReplaySource): { ctx: EngineContext; playback: RecordedPlayback } {
  const playback = new RecordedPlayback(source);
  const types = new Set(source.steps.filter((s) => s.action).map((s) => String(s.action?.type)));
  const handler = (phase: number): PhaseHandler => ({
    phase,
    actionTypes: types,
    enter: (_ctx, _state, tx) => playback.enter(tx, phase),
    exit: (_ctx, _state, tx) => playback.exit(tx),
    validate: () => ({ valid: true }),
    process: (_ctx, _state, action, tx) => (playback.process(tx, String(action.type)) ? { success: true, changes: [] } : { success: false, error: 'recording mismatch' }),
    shouldComplete: () => playback.completesNow(),
  });
  let winner: number | null = null;
  const ctx = createContext({
    registry: new PhaseRegistry(Object.values(Phase).map(handler)),
    seats: seatsFromState(source.initialState),
    hooks: {
      // MissionManager's end-of-game scoring runs here in Godot: the recording's tail step.
      onGameEnd: (_ctx, _state, tx) => {
        winner = playback.takeTail(tx);
      },
      determineWinner: () => winner ?? 0,
    },
  });
  return { ctx, playback };
}
