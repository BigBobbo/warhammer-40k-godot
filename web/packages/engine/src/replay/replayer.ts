// The replayer: steps a recorded Godot game action by action through the
// engine's phase registry and checks Godot's state hash at every recorded
// point (after each action, after each phase change, at the end).
//
// It stops at the first step it cannot follow and says why:
//   no_handler        no phase handler is registered for meta.phase
//   unported_action   the phase handler has not ported this action type
//   rejected          the handler's validate()/process() refused the action
//   hash_mismatch     the state hash differs from Godot's at that point
//   phase_mismatch    a phase change Godot made did not happen (or vice versa)
//   playback          recorded mode only: the recording could not be followed
//   rng_counter_mismatch  engine mode: the test-seed RNG counter differs from the
//                     one Godot recorded at that hash point (earliest dice divergence, §6 N1)
//   segment_setup     segment replay only: Godot's state before the segment could not be rebuilt
//   window_decision   engine mode: the engine opened a different AI stratagem window
//                     than the one Godot recorded next (ScriptedWindowDecider)
//   unported_rule     a handler reached a rule of an unported checklist item
//                     (UnportedRuleError: attachments/transports 2.5, windows 2.8, ...)
//
// Modes:
//   engine    the caller's real registry (Phase 2+ handlers). Today, with no
//             handlers ported, every game stops at its first action.
//   recorded  phase handlers replay Godot's recorded writes (recorded.ts), so
//             the core around them (pipeline, phase machine, turn order) is
//             what gets checked. Needs diffs: diff goldens or bundle v2.

import { applyStateChanges, applyStrictOps, cloneValue } from '../core/diff.ts';
import type { Change } from '../core/diff.ts';
import { dispatch, startPhase, undo } from '../core/pipeline.ts';
import type { DispatchOptions } from '../core/pipeline.ts';
import { completePhase, runDeferredCompletions } from '../core/phase-machine.ts';
import { Tx } from '../core/tx.ts';
import type { DispatchResult } from '../core/pipeline.ts';
import type { Action, EngineContext, State } from '../core/registry.ts';
import { computeExtendedStateHash, computeStateHash } from '../state/hash.ts';
import { sanitizeForJson } from '../state/serializer.ts';
import { phaseName } from '../state/schema.ts';
import { recordedContext } from './recorded.ts';
import type { RecordedPlayback } from './recorded.ts';
import type { ReplaySource, ReplayStep } from './source.ts';
import { UnportedRuleError } from '../phases/unported.ts';
import { UNRECORDED_END_ACTIONS } from './registry.ts';

/**
 * The phase-completing action Godot did not record (PhaseManager.gd:126-130
 * disconnects action_taken before it fires): the phase handler's
 * unrecordedCompletion when it has one, else UNRECORDED_END_ACTIONS' plain
 * ending action. Null: nothing to infer.
 */
export function inferUnrecordedCompletion(ctx: EngineContext, state: State, next: ReplayStep, following?: ReplayStep): Action | null {
  const phase = Number(state.meta.phase);
  const handler = ctx.registry.get(phase);
  if (handler === undefined || phase === next.phase) return null;
  const laterChanges = following !== undefined && following.kind === 'action' ? (following.batches ?? []).flatMap((b) => b.changes) : [];
  if (handler.unrecordedCompletion) return handler.unrecordedCompletion(ctx, state, { phase: next.phase, changes: (next.batches ?? []).flatMap((b) => b.changes), laterChanges });
  const endType = UNRECORDED_END_ACTIONS[phase];
  return endType === undefined ? null : { type: endType, player: Number(state.meta.active_player) };
}
import { WindowDecisionDivergence } from '../engine/windows/decider.ts';

export type StopReason = 'no_handler' | 'unported_action' | 'unported_rule' | 'rng_counter_mismatch' | 'rejected' | 'hash_mismatch' | 'phase_mismatch' | 'playback' | 'initial_hash_mismatch' | 'segment_setup' | 'window_decision';

export interface ReplayStop {
  /** Action index (-1 before the first action). */
  index: number;
  /** Position in source.steps. */
  step: number;
  actionType: string | null;
  /** meta.phase (int) when it stopped, and its name. */
  phase: number;
  phaseName: string;
  reason: StopReason;
  detail: string;
  expectedHash?: number;
  actualHash?: number;
}

export interface ReplayReport {
  label: string;
  mode: 'engine' | 'recorded';
  format: string;
  version: number;
  totalActions: number;
  /** Actions dispatched with every hash matching. */
  actionsReplayed: number;
  phaseChangesMatched: number;
  status: 'complete' | 'stopped';
  stop: ReplayStop | null;
  /** Action types in the source with the count of each (what still needs porting). */
  actionTypes: { [type: string]: number };
  /** Engine mode: phase-completing actions Godot took without recording them, inferred (inferUnrecordedCompletion) and dispatched. */
  inferredActions?: number;
}

export interface ReplayOptions {
  mode?: 'engine' | 'recorded';
  /**
   * Exporter 2.1.0 bundles, engine mode: a recorded phase-completing action that ran in a phase
   * the engine has no handler for is replayed from the recording (Godot's writes), its hash
   * point checked, instead of stopping. Segment replay sets it with assistUnportedEntry: the
   * unported previous phase's completing action is part of the assisted entry.
   */
  assistUnportedCompletion?: boolean;
  /** Engine mode: the context with the real registry. */
  ctx?: EngineContext;
  /** Stop after this many actions (0 = all). */
  maxActions?: number;
  /**
   * Engine mode: writes Godot's UI makes into hashed state between actions
   * (godot-ui-effects.ts), run before each action is dispatched.
   */
  beforeAction?: (state: State) => void;
  /**
   * Engine mode, diagnostics only: writes to make at a step's hash point
   * before comparing (assist.ts: Godot's recorded hidden writes).
   */
  atHashPoint?: (state: State, step: ReplayStep) => void;
  /**
   * Engine mode: writes Godot's UI makes into hashed state at a time the engine cannot
   * derive (godot-ui-effects.ts nodeTokenStamper: a unit off a transport stamped by a later
   * read), made at the step's hash point before comparing (before atHashPoint).
   */
  uiEffectsAtHashPoint?: (state: State, step: ReplayStep) => void;
  /**
   * Compare the bundle-v2 extended hash (board + manager dumps) wherever the
   * source has one. Default true. Turn off only for a diagnostic run whose
   * atHashPoint assist reproduces GameState writes but not manager writes.
   */
  checkExtendedHash?: boolean;
}

/** NetworkManager.compute_state_hash of an engine state. */
export function stateHash(state: State): number {
  return computeStateHash(sanitizeForJson(state) as { [key: string]: any });
}

/** The bundle-v2 extended hash (board, managers) of an engine state. */
export function extendedStateHash(state: State): number {
  return computeExtendedStateHash(sanitizeForJson(state) as { [key: string]: any });
}

/** null when the extended hash matches or the source has none at this point; else [expected, actual]. */
function extendedMismatch(state: State, expected: number | undefined, check = true): [number, number] | null {
  if (!check || expected === undefined) return null;
  const h = extendedStateHash(state);
  return h === expected ? null : [expected, h];
}

export function replay(source: ReplaySource, opts: ReplayOptions = {}): ReplayReport {
  const mode = opts.mode ?? 'engine';
  let ctx: EngineContext;
  let playback: RecordedPlayback | null = null;
  if (mode === 'recorded') {
    const r = recordedContext(source);
    ctx = r.ctx;
    playback = r.playback;
  } else {
    if (opts.ctx === undefined) throw new Error('engine mode needs a ctx');
    ctx = opts.ctx;
  }
  const report = newReport(source, mode);
  const state = cloneValue(source.initialState);

  const h0 = stateHash(state);
  if (h0 !== source.initialHash) return stopReport(report, state, undefined, -1, 'initial_hash_mismatch', 'initial state does not hash like Godot', { expectedHash: source.initialHash, actualHash: h0 });
  const x0 = extendedMismatch(state, source.initialExtendedHash, opts.checkExtendedHash ?? true);
  if (x0) return stopReport(report, state, undefined, -1, 'initial_hash_mismatch', 'initial state: extended hash (board, managers) differs from Godot', { expectedHash: x0[0], actualHash: x0[1] });

  drive({ source, ctx, mode, playback, opts, report, state, start: 0, end: source.steps.length - 1, entry: 'start' });
  return report;
}

/** An empty report for a source (nothing replayed yet). */
export function newReport(source: ReplaySource, mode: 'engine' | 'recorded'): ReplayReport {
  const actionTypes: { [type: string]: number } = {};
  for (const s of source.steps) if (s.action) actionTypes[s.action.type] = (actionTypes[s.action.type] ?? 0) + 1;
  return {
    label: source.label,
    mode,
    format: source.format,
    version: source.version,
    totalActions: source.steps.filter((s) => s.kind === 'action').length,
    actionsReplayed: 0,
    phaseChangesMatched: 0,
    status: 'complete',
    stop: null,
    actionTypes,
  };
}

function stopReport(report: ReplayReport, state: State, step: ReplayStep | undefined, lastAction: number, reason: StopReason, detail: string, extra: Partial<ReplayStop> = {}): ReplayReport {
  const phase = Number(state.meta?.phase ?? -1);
  report.status = 'stopped';
  report.stop = {
    index: step?.actionIndex ?? lastAction,
    step: step?.step ?? -1,
    actionType: step?.action?.type ?? null,
    phase,
    phaseName: phaseName(phase) ?? String(phase),
    reason,
    detail,
    ...extra,
  };
  return report;
}

/** What drive() follows: a stretch of source.steps, from a state that hashes like Godot's just before `start`. */
export interface DriveSpec {
  source: ReplaySource;
  ctx: EngineContext;
  mode: 'engine' | 'recorded';
  playback: RecordedPlayback | null;
  opts: ReplayOptions;
  /** Filled in place (actionsReplayed, phaseChangesMatched, status, stop). */
  report: ReplayReport;
  /** Mutated: the engine's state. */
  state: State;
  /** First step to follow. */
  start: number;
  /** Last step to follow (inclusive). Past it the engine keeps running the cascade it is in, unobserved. */
  end: number;
  /**
   * How the engine reaches steps[start] when it is a phase step:
   *   start     no phase is running (new game / loaded save): startPhase
   *   complete  the phase in meta.phase completes (PhaseManager._on_phase_completed,
   *             as after the action_taken hash point of an action that completed it,
   *             or a deferred completion on entry)
   */
  entry: 'start' | 'complete';
  /**
   * Exporter 2.1.0, a stretch started AFTER a phase step the caller entered itself (segments.ts
   * rebuilding the leaving phase's members): steps[start] is the previous phase's recorded
   * completion (recorded after the entry phase step). Its writes are applied from the recording,
   * as on an entryFrom 'after' segment entry.
   */
  entryCompletionPending?: boolean;
}

/** What drive() leaves behind for the caller. */
export interface DriveResult {
  /**
   * When the run stopped because the engine has no handler for a phase Godot
   * entered at a step inside the spec: that phase step, and the changes the
   * engine made in the cascade that should have entered it (exit, hooks,
   * meta.phase, ...).
   */
  noHandlerAt: { step: ReplayStep; changes: Change[] } | null;
}

/**
 * Follow steps[start..end] through the engine, checking every hash point.
 * The core of replay() and of segment replay (segments.ts).
 */
export function drive(spec: DriveSpec): DriveResult {
  const { source, ctx, mode, playback, opts, report, state, start, end } = spec;
  const steps = source.steps;
  const result: DriveResult = { noHandlerAt: null };
  let lastAction = -1;
  for (let i = start - 1; i >= 0; i--) {
    if (steps[i].kind === 'action') {
      lastAction = steps[i].actionIndex ?? -1;
      break;
    }
  }
  const stopAt = (step: ReplayStep | undefined, reason: StopReason, detail: string, extra: Partial<ReplayStop> = {}): DriveResult => {
    stopReport(report, state, step, lastAction, reason, detail, extra);
    return result;
  };
  const h0 = stateHash(state);

  // Godot's test-seed counter at a hash point (engine mode, test-seed recordings only).
  const counterMismatch = (exp: ReplayStep): boolean =>
    mode === 'engine' && source.rng !== undefined && ctx.seeds.testMode && exp.rngCounterAfter !== undefined && ctx.seeds.counter !== exp.rngCounterAfter;

  // Expected phase steps are consumed by the phaseChanged observer, in order.
  let cursor = start;
  // Exporter 2.1.0, segment entry 'complete': the leaving phase's recorded completion is still ahead.
  let entryCompletionPending = spec.entryCompletionPending === true && mode === 'engine' && source.recordsPhaseCompletions === true;
  let mismatch: { step: ReplayStep | undefined; reason: StopReason; detail: string; extra?: Partial<ReplayStop> } | null = null;
  /** The mismatch as set by the hash-point observer (a call, so control-flow narrowing of `mismatch` does not apply). */
  const currentMismatch = (): typeof mismatch => mismatch;
  const observer = {
    phaseChanged: (s: State, phase: number): void => {
      if (mismatch || cursor > end) return;
      const exp = steps[cursor];
      if (exp === undefined || exp.kind !== 'phase') {
        mismatch = { step: exp, reason: 'phase_mismatch', detail: `entered ${phaseName(phase)} (${phase}) where Godot recorded no phase change` };
        return;
      }
      if (exp.phase !== phase) {
        mismatch = { step: exp, reason: 'phase_mismatch', detail: `entered ${phaseName(phase)} (${phase}), Godot entered ${phaseName(exp.phase)} (${exp.phase})` };
        return;
      }
      if (mode === 'engine') {
        opts.uiEffectsAtHashPoint?.(s, exp);
        opts.atHashPoint?.(s, exp);
      }
      const h = stateHash(s);
      if (h !== exp.hashAfter) {
        mismatch = { step: exp, reason: 'hash_mismatch', detail: `after entering ${phaseName(phase)}`, extra: { expectedHash: exp.hashAfter, actualHash: h } };
        return;
      }
      if (counterMismatch(exp)) {
        mismatch = { step: exp, reason: 'rng_counter_mismatch', detail: `after entering ${phaseName(phase)}: RNG counter ${ctx.seeds.counter}, Godot ${exp.rngCounterAfter}` };
        return;
      }
      const x = extendedMismatch(s, exp.extendedHashAfter, opts.checkExtendedHash ?? true);
      if (x) {
        mismatch = { step: exp, reason: 'hash_mismatch', detail: `extended hash (board, managers) after entering ${phaseName(phase)}`, extra: { expectedHash: x[0], actualHash: x[1] } };
        return;
      }
      report.phaseChangesMatched++;
      cursor++;
    },
    actionTaken: (s: State): void => {
      if (mismatch || cursor > end) return;
      const exp = steps[cursor];
      if (mode === 'engine' && exp !== undefined) {
        opts.uiEffectsAtHashPoint?.(s, exp);
        opts.atHashPoint?.(s, exp);
      }
      const h = stateHash(s);
      if (exp === undefined || h !== exp.hashAfter) {
        mismatch = { step: exp, reason: 'hash_mismatch', detail: 'after the action (action_taken)', extra: { expectedHash: exp?.hashAfter, actualHash: h } };
        return;
      }
      if (counterMismatch(exp)) {
        mismatch = { step: exp, reason: 'rng_counter_mismatch', detail: `after the action: RNG counter ${ctx.seeds.counter}, Godot ${exp.rngCounterAfter}` };
        return;
      }
      const x = extendedMismatch(s, exp.extendedHashAfter, opts.checkExtendedHash ?? true);
      if (x) {
        mismatch = { step: exp, reason: 'hash_mismatch', detail: 'extended hash (board, managers) after the action (action_taken)', extra: { expectedHash: x[0], actualHash: x[1] } };
        return;
      }
      cursor++;
    },
    // Exporter 2.1.0: the hash point of an action that completed its phase inside process_action.
    unroutedActionTaken: (s: State): void => {
      if (mismatch || cursor > end) return;
      const exp = steps[cursor];
      if (exp === undefined || exp.kind !== 'action' || exp.phaseCompleting !== true) return; // older bundles: Godot recorded nothing here
      if (mode === 'engine') {
        opts.uiEffectsAtHashPoint?.(s, exp);
        opts.atHashPoint?.(s, exp);
      }
      const h = stateHash(s);
      if (h !== exp.hashAfter) {
        mismatch = { step: exp, reason: 'hash_mismatch', detail: 'after the phase-completing action (unrouted action_taken)', extra: { expectedHash: exp.hashAfter, actualHash: h } };
        return;
      }
      if (counterMismatch(exp)) {
        mismatch = { step: exp, reason: 'rng_counter_mismatch', detail: `after the phase-completing action: RNG counter ${ctx.seeds.counter}, Godot ${exp.rngCounterAfter}` };
        return;
      }
      const x = extendedMismatch(s, exp.extendedHashAfter, opts.checkExtendedHash ?? true);
      if (x) {
        mismatch = { step: exp, reason: 'hash_mismatch', detail: 'extended hash (board, managers) after the phase-completing action', extra: { expectedHash: x[0], actualHash: x[1] } };
        return;
      }
      lastAction = exp.actionIndex ?? lastAction;
      report.actionsReplayed++;
      cursor++;
    },
  };
  /**
   * Exporter 2.1.0 bundles record the phase-completing action (phaseCompleting) right after
   * the phase step(s) its completion entered. When the engine sits in the phase that action
   * ran in, that recorded step is the completion to dispatch: never inferred, dispatched once.
   */
  const recordedCompletion = (): ReplayStep | null => {
    let j = cursor;
    while (j < steps.length && steps[j].kind === 'phase') j++;
    const s = steps[j];
    const phase = Number(state.meta.phase);
    // As inferUnrecordedCompletion: no handler for the phase it ran in, nothing to dispatch.
    if (ctx.registry.get(phase) === undefined) return null;
    return s !== undefined && s.kind === 'action' && s.phaseCompleting === true && s.processedInPhase === phase ? s : null;
  };
  /** Is the recorded completion of `phase` (exporter 2.1.0) the next action after the phase step(s) at `cursor`? */
  const recordedCompletionAheadFor = (phase: number): boolean => {
    let j = cursor;
    while (j < steps.length && steps[j].kind === 'phase') j++;
    const s = steps[j];
    return s !== undefined && s.kind === 'action' && s.phaseCompleting === true && s.processedInPhase === phase;
  };
  /** Is the next action after the phase step(s) at `cursor` a recorded completion (2.1.0) of a phase other than the current one? */
  const recordedEarlierCompletionAhead = (): boolean => {
    let j = cursor;
    while (j < steps.length && steps[j].kind === 'phase') j++;
    const s = steps[j];
    return s !== undefined && s.kind === 'action' && s.phaseCompleting === true && s.processedInPhase !== Number(state.meta.phase);
  };
  /** The action that completes the current phase before `next`: recorded (2.1.0) or inferred (older bundles). */
  const completionFor = (next: ReplayStep, following?: ReplayStep): { action: Action; recorded: ReplayStep | null } | null => {
    if (source.recordsPhaseCompletions) {
      if (entryCompletionPending) return null; // a segment entry applies it from the recording
      const r = recordedCompletion();
      return r === null ? null : { action: cloneValue(r.action!), recorded: r };
    }
    const a = inferUnrecordedCompletion(ctx, state, next, following);
    return a === null ? null : { action: a, recorded: null };
  };
  /**
   * After dispatching a recorded completion whose phase steps all matched: its own hash point
   * (unroutedActionTaken) must have been reached too. A phase step still pending is left to
   * missingPhaseChange (no_handler / phase_mismatch), as for an inferred completion.
   */
  const recordedNotReached = (c: { recorded: ReplayStep | null } | null): boolean => {
    if (c?.recorded == null || entryCompletionPending || mismatch || cursor !== c.recorded.step || cursor > end) return false;
    mismatch = { step: c.recorded, reason: 'phase_mismatch', detail: `the recorded phase-completing ${c.recorded.action?.type} did not complete ${phaseName(c.recorded.processedInPhase ?? -1)} in the engine` };
    return true;
  };
  const playbackProblem = (): boolean => {
    if (playback && playback.problems.length > 0 && !mismatch) {
      mismatch = { step: steps[cursor], reason: 'playback', detail: playback.problems.join('; ') };
    }
    return mismatch !== null;
  };
  /**
   * After a cascade (entry or dispatch): every phase change Godot recorded next
   * must have happened in it. `after` names what ran, for the detail.
   */
  const missingPhaseChange = (after: string, changes: Change[], inferred = 0): DriveResult | null => {
    if (cursor > end || cursor >= steps.length || steps[cursor].kind !== 'phase') return null;
    const missing = steps[cursor].phase;
    // Godot left the phase with an action it never recorded (the phase emitted
    // phase_completed inside process_action, so action_taken never fired:
    // END_MOVEMENT, ...). The phase handler names that action; dispatch it.
    const from = Number(state.meta.phase);
    const comp = mode === 'engine' && inferred < 4 && missing !== from ? completionFor(steps[cursor], steps[cursor + 1]) : null;
    const unrecorded = comp?.action ?? null;
    if (unrecorded !== null) {
      opts.beforeAction?.(state);
      let res: DispatchResult;
      try {
        res = dispatch(ctx, state, unrecorded, { observer });
      } catch (e) {
        // Exporter 2.1.0 records the completion (comp.recorded): name it as such, not as an inference.
        const what = comp?.recorded != null ? `in the recorded phase-completing ${unrecorded.type} (step ${comp.recorded.step})` : `in the unrecorded ${unrecorded.type} inferred ${after}`;
        if (e instanceof UnportedRuleError) return stopAt(steps[cursor], 'unported_rule', `${e.message} (${what})`);
        if (e instanceof WindowDecisionDivergence) return stopAt(steps[cursor], 'window_decision', `${e.message} (${what})`);
        throw e;
      }
      if (!res.success) return stopAt(steps[cursor], 'rejected', `the unrecorded ${unrecorded.type} inferred ${after} was refused: ${res.error ?? res.failure}`);
      if (playbackProblem() || mismatch || recordedNotReached(comp)) return stopAt(mismatch!.step, mismatch!.reason, mismatch!.detail, mismatch!.extra);
      if (comp?.recorded == null) report.inferredActions = (report.inferredActions ?? 0) + 1;
      return missingPhaseChange(`${after} + unrecorded ${unrecorded.type}`, [...changes, ...res.changes], inferred + 1);
    }
    if (ctx.registry.get(missing) === undefined) {
      result.noHandlerAt = { step: steps[cursor], changes };
      if (cursor === end) return stopAt(steps[cursor], 'no_handler', `no handler to enter ${phaseName(missing)} (Godot entered it ${after})`);
      // The engine cannot enter that phase: report it at the first action Godot took there.
      // (A phase-completing action recorded there (2.1.0) belongs to the phase before it.)
      const nextAction = steps.slice(cursor, end + 1).find((x) => x.kind === 'action' && x.phaseCompleting !== true);
      return stopAt(nextAction ?? steps[cursor], 'no_handler', `no handler to enter ${phaseName(missing)} (Godot entered it ${after})`);
    }
    return stopAt(steps[cursor], 'phase_mismatch', `Godot entered ${phaseName(missing)} ${after}; the engine did not`);
  };

  if (cursor <= end && cursor < steps.length && steps[cursor].kind === 'phase') {
    if (spec.entry === 'start' && ctx.registry.get(Number(state.meta.phase)) === undefined) {
      // Nothing can enter the phase; the leading entries must not have changed the hashed state.
      while (cursor <= end && cursor < steps.length && steps[cursor].kind === 'phase') {
        if (steps[cursor].hashAfter !== h0) return stopAt(steps[cursor], 'no_handler', `no handler to enter ${phaseName(Number(state.meta.phase))}`);
        report.phaseChangesMatched++;
        cursor++;
      }
    } else {
      let entered: DispatchResult;
      const from = phaseName(Number(state.meta.phase));
      // Entering by completing the phase in meta.phase: when Godot completed it with an
      // action it never recorded (PhaseHandler.unrecordedCompletion), run that action.
      const leaving = spec.entry === 'complete' && mode === 'engine' ? ctx.registry.get(Number(state.meta.phase)) : undefined;
      // Exporter 2.1.0, segment entry: the recorded completion is dispatched as 2.0.0's inferred
      // one was. A segment starts cold from Godot's rebuilt state, without the leaving phase's
      // in-memory state some completions need (a heroic intervention's selection): when the
      // engine refuses it (or has no handler for the leaving phase), the phase completes as for
      // a deferred completion and the recorded action's own writes follow (main loop).
      const comp = leaving !== undefined ? completionFor(steps[cursor], steps[cursor + 1]) : null;
      const unrecorded = comp?.action ?? null;
      try {
        // The rest of the previous recorded action's dispatch after its action_taken hash point
        // (PhaseHandler.afterRecordedAction): before the unrecorded action that completes the
        // phase, or — when that action completed the phase itself — after the completion, as
        // the pipeline runs afterAction after an in-dispatch completion.
        const prev = cursor > 0 ? steps[cursor - 1] : undefined;
        const remainder = leaving?.afterRecordedAction && prev?.kind === 'action' && prev.action && Number(prev.phase) === Number(state.meta.phase)
          ? (): void => leaving.afterRecordedAction!(ctx, state, { action: cloneValue(prev.action!), changes: (prev.batches ?? []).flatMap((b) => b.changes) }, new Tx(state, observer))
          : null;
        if (remainder !== null && unrecorded !== null) remainder();
        if (spec.entry === 'start') {
          entered = startPhase(ctx, state, { observer });
          // Exporter 2.1.0, a segment started from Godot's state after the entry step (SegmentOptions
          // entryFrom 'after'): the action that completed the previous phase is recorded after the
          // entry phase step(s). It belongs to that phase: its writes are applied from the recording
          // (main loop), as on a cold 'complete' entry whose completion falls back.
          if (mode === 'engine' && source.recordsPhaseCompletions === true) entryCompletionPending = recordedEarlierCompletionAhead();
        } else if (unrecorded !== null) {
          opts.beforeAction?.(state);
          entered = dispatch(ctx, state, unrecorded, { observer });
          if (!entered.success && comp?.recorded != null && entered.failure === 'invalid') {
            undo(state, entered); // validation applies nothing; undo anyway, belt and braces
            // A cold entry lacks the leaving phase's in-memory state the recorded completion needs.
            // The phase's unrecordedCompletion rebuilds it from the recording, as for a 2.0.0
            // bundle (ChargePhase: the open end-of-phase Heroic Intervention offer, or the pending
            // HI move): rebuild it (its inferred action is not used) and dispatch the recorded
            // completion again. Still refused: the members are put back and the fallback below runs.
            const membersBefore = cloneValue(state.phase_state);
            if (inferUnrecordedCompletion(ctx, state, steps[cursor], steps[cursor + 1]) !== null) {
              ctx.logger.info(`replay: cold segment entry, ${from}'s members rebuilt for the recorded ${unrecorded.type}`);
              entered = dispatch(ctx, state, cloneValue(comp.recorded.action!), { observer });
            }
            if (!entered.success) {
              undo(state, entered);
              state.phase_state = membersBefore;
              entryCompletionPending = true;
              entered = completeCurrentPhase(ctx, state, { observer });
            }
          } else {
            if (!entered.success) return stopAt(steps[cursor], 'rejected', `the unrecorded ${unrecorded.type} that completed ${from} was refused: ${entered.error ?? entered.failure}`);
            if (comp?.recorded == null) report.inferredActions = (report.inferredActions ?? 0) + 1;
          }
        } else {
          // The leaving phase was completed by a recorded action the engine cannot dispatch here
          // (no handler for it): its writes follow in the main loop.
          entryCompletionPending = spec.entry === 'complete' && mode === 'engine' && source.recordsPhaseCompletions === true && recordedCompletionAheadFor(Number(state.meta.phase));
          entered = completeCurrentPhase(ctx, state, { observer });
          if (remainder !== null) remainder();
        }
      } catch (e) {
        // Past `end` the cascade runs unobserved: what it hits there is outside the spec.
        if (e instanceof UnportedRuleError) return cursor > end ? result : stopAt(steps[cursor], 'unported_rule', e.message);
        if (e instanceof WindowDecisionDivergence) return cursor > end ? result : stopAt(steps[cursor], 'window_decision', e.message);
        throw e;
      }
      if (playbackProblem() || mismatch || recordedNotReached(comp)) return stopAt(mismatch!.step, mismatch!.reason, mismatch!.detail, mismatch!.extra);
      if (spec.entry === 'complete') {
        const r = missingPhaseChange(`when ${from} completed`, entered.changes);
        if (r) return r;
      }
    }
  }

  // A 'start' entry after a phase transition (segment entryFrom 'after'): with exporter 2.1.0 the
  // previous phase's recorded completing action follows the phase step(s), and its writes are in
  // Godot's state already taken past them: it is applied from the recording, as on a 'complete' entry.
  if (spec.entry === 'start' && mode === 'engine' && source.recordsPhaseCompletions === true) {
    let j = cursor;
    while (j <= end && j < steps.length && steps[j].kind === 'phase') j++;
    const s = steps[j];
    if (s !== undefined && j <= end && s.kind === 'action' && s.phaseCompleting === true && s.processedInPhase !== Number(state.meta.phase)) entryCompletionPending = true;
  }
  while (cursor <= end && cursor < steps.length) {
    const step = steps[cursor];
    if (step.kind === 'tail') {
      // Writes after the last recorded hash point: checked against the final hash below.
      if (playback) playback.next = Math.max(playback.next, cursor + 1);
      cursor++;
      continue;
    }
    if (step.kind !== 'action') {
      // A phase whose ending action Godot never records (it emits phase_completed
      // inside process_action, so action_taken never fires): Godot's next step is
      // the phase change itself. Send that action now, as the AI did.
      const comp = mode === 'engine' ? completionFor(step, steps[cursor + 1]) : null;
      const endAction = comp?.action ?? null;
      if (endAction !== null) {
        const endType = endAction.type;
        const before = cursor;
        opts.beforeAction?.(state);
        let res: DispatchResult;
        try {
          res = dispatch(ctx, state, endAction, { observer });
        } catch (e) {
          if (e instanceof UnportedRuleError) return stopAt(step, 'unported_rule', `${endType} (unrecorded): ${e.message}`);
          if (e instanceof WindowDecisionDivergence) return stopAt(step, 'window_decision', `${endType} (unrecorded): ${e.message}`);
          throw e;
        }
        if (!res.success) return stopAt(step, 'rejected', `${endType} (unrecorded): ${res.error ?? String(res.failure)}`);
        if (playbackProblem() || mismatch || recordedNotReached(comp)) return stopAt(mismatch!.step ?? step, mismatch!.reason, mismatch!.detail, mismatch!.extra);
        if (comp?.recorded == null) report.inferredActions = (report.inferredActions ?? 0) + 1;
        const r = missingPhaseChange(`after ${endType} (${comp?.recorded ? 'recorded, phase-completing' : 'unrecorded'})`, res.changes);
        if (r) return r;
        if (cursor !== before) continue;
      }
      return stopAt(step, 'phase_mismatch', `Godot changed phase to ${phaseName(step.phase)} here, the engine did not`);
    }
    if (opts.maxActions && report.actionsReplayed >= opts.maxActions) break;
    if (mode === 'engine' && step.phaseCompleting === true && entryCompletionPending) {
      // The leaving phase's completing action on a segment entry (see the entry above):
      // Godot's writes, then its hash point. It belongs to the phase before the segment.
      entryCompletionPending = false;
      for (const b of step.batches ?? []) applyStateChanges(state, b.changes);
      if (step.residual && step.residual.length > 0) applyStrictOps(state, step.residual);
      observer.unroutedActionTaken(state);
      const mm = currentMismatch();
      if (mm) return stopAt(mm.step ?? step, mm.reason, mm.detail, mm.extra);
      continue; // counted like the assisted entry it belongs to (the segment line says "entry assisted")
    }
    entryCompletionPending = false;
    if (mode === 'engine' && step.phaseCompleting === true && opts.assistUnportedCompletion && ctx.registry.get(step.processedInPhase ?? -1) === undefined) {
      // The unported previous phase's completing action: Godot's writes, then its hash point.
      for (const b of step.batches ?? []) applyStateChanges(state, b.changes);
      if (step.residual && step.residual.length > 0) applyStrictOps(state, step.residual);
      observer.unroutedActionTaken(state);
      const mm = currentMismatch();
      if (mm) return stopAt(mm.step ?? step, mm.reason, mm.detail, mm.extra);
      continue; // counted like the assisted entry it belongs to (the segment line says "entry assisted")
    }
    if (mode === 'engine' && step.phaseCompleting === true) {
      // Exporter 2.1.0: this action completed its phase inside process_action, after which Godot
      // had already entered the next phase. Reaching it here means the engine completed that
      // phase some other way: dispatching it now would run it twice.
      return stopAt(step, 'phase_mismatch', `the recorded phase-completing ${step.action?.type} ran in ${phaseName(step.processedInPhase ?? -1)}, the engine is already in ${phaseName(Number(state.meta.phase))}`);
    }
    const action = cloneValue(step.action!);
    const at = cursor;
    if (mode === 'engine') opts.beforeAction?.(state);
    let res: DispatchResult;
    try {
      res = dispatch(ctx, state, action, { observer });
    } catch (e) {
      if (e instanceof UnportedRuleError) {
        // The rule was reached in the action's cascade after its own hash point (action_taken)
        // matched, e.g. entering the next phase: the action counts, the stop is the step reached.
        const passed = cursor > at;
        if (passed) {
          lastAction = step.actionIndex ?? lastAction;
          report.actionsReplayed++;
        }
        if (cursor > end) return result;
        return stopAt(passed ? steps[cursor] : step, 'unported_rule', e.message);
      }
      if (e instanceof WindowDecisionDivergence) return cursor > end ? result : stopAt(step, 'window_decision', e.message);
      throw e;
    }
    if (!res.success) {
      const reason: StopReason = res.failure === 'no_handler' ? 'no_handler' : res.failure === 'unported_action' ? 'unported_action' : playback?.problems.length ? 'playback' : 'rejected';
      return stopAt(step, reason, reason === 'playback' ? playback!.problems.join('; ') : res.error ?? String(res.failure));
    }
    if (playbackProblem() || mismatch) return stopAt(mismatch!.step ?? step, mismatch!.reason, mismatch!.detail, mismatch!.extra);
    lastAction = step.actionIndex ?? lastAction;
    report.actionsReplayed++;
    // Every phase change Godot recorded after this action must have happened in this dispatch.
    const r = missingPhaseChange(`after action ${step.actionIndex} (${step.action?.type})`, res.changes);
    if (r) return r;
  }

  if (end === steps.length - 1 && cursor > end && report.status === 'complete' && source.finalHash !== undefined && !(opts.maxActions && report.actionsReplayed >= opts.maxActions)) {
    const h = stateHash(state);
    if (h !== source.finalHash) return stopAt(undefined, 'hash_mismatch', 'final state (after the end-of-game writes)', { expectedHash: source.finalHash, actualHash: h });
    const x = extendedMismatch(state, source.finalExtendedHash);
    if (x) return stopAt(undefined, 'hash_mismatch', 'final state: extended hash (board, managers)', { expectedHash: x[0], actualHash: x[1] });
  }
  return result;
}

/**
 * The phase in meta.phase completes now (PhaseManager._on_phase_completed and the
 * deferred completions it leads to): the rest of a dispatch after its
 * action_taken hash point, or a call_deferred completion requested on entry.
 * Segment replay enters a phase this way from Godot's state at the previous hash point.
 */
export function completeCurrentPhase(ctx: EngineContext, state: State, opts: DispatchOptions = {}): DispatchResult {
  const tx = new Tx(state, opts.observer);
  const phase = Number(state.meta.phase);
  completePhase(ctx, state, tx);
  runDeferredCompletions(ctx, state, tx);
  return { success: true, phase, batches: tx.batches, changes: tx.allChanges(), reverse: tx.reverse, events: tx.events, issues: tx.issues };
}

/** One line per report, for the CLI and test diagnostics. */
export function formatReport(r: ReplayReport): string {
  const head = `${r.label} [${r.mode}, ${r.format} v${r.version}]: ${r.actionsReplayed}/${r.totalActions} actions, ${r.phaseChangesMatched} phase changes matched`;
  if (r.stop === null) return `${head} — COMPLETE`;
  const s = r.stop;
  const hashes = s.expectedHash !== undefined ? ` (expected hash ${s.expectedHash}, got ${s.actualHash})` : '';
  return `${head} — STOPPED at action ${s.index} ${s.actionType ?? '-'} in ${s.phaseName} (${s.phase}): ${s.reason}: ${s.detail}${hashes}`;
}
