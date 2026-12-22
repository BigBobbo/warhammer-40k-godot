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
//   unported_rule     a handler reached a rule of an unported checklist item
//                     (UnportedRuleError: attachments/transports 2.5, windows 2.8, ...)
//
// Modes:
//   engine    the caller's real registry (Phase 2+ handlers). Today, with no
//             handlers ported, every game stops at its first action.
//   recorded  phase handlers replay Godot's recorded writes (recorded.ts), so
//             the core around them (pipeline, phase machine, turn order) is
//             what gets checked. Needs diffs: diff goldens or bundle v2.

import { cloneValue } from '../core/diff.ts';
import { dispatch, startPhase } from '../core/pipeline.ts';
import type { DispatchResult } from '../core/pipeline.ts';
import type { EngineContext, State } from '../core/registry.ts';
import { computeStateHash } from '../state/hash.ts';
import { sanitizeForJson } from '../state/serializer.ts';
import { phaseName } from '../state/schema.ts';
import { recordedContext } from './recorded.ts';
import type { RecordedPlayback } from './recorded.ts';
import type { ReplaySource, ReplayStep } from './source.ts';
import { UnportedRuleError } from '../phases/unported.ts';

export type StopReason = 'no_handler' | 'unported_action' | 'unported_rule' | 'rng_counter_mismatch' | 'rejected' | 'hash_mismatch' | 'phase_mismatch' | 'playback' | 'initial_hash_mismatch';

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
}

export interface ReplayOptions {
  mode?: 'engine' | 'recorded';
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
}

/** NetworkManager.compute_state_hash of an engine state. */
export function stateHash(state: State): number {
  return computeStateHash(sanitizeForJson(state) as { [key: string]: any });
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

  const actionTypes: { [type: string]: number } = {};
  for (const s of source.steps) if (s.action) actionTypes[s.action.type] = (actionTypes[s.action.type] ?? 0) + 1;
  const report: ReplayReport = {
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

  const state = cloneValue(source.initialState);
  const steps = source.steps;
  let lastAction = -1;
  const stopAt = (step: ReplayStep | undefined, reason: StopReason, detail: string, extra: Partial<ReplayStop> = {}): ReplayReport => {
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
  };

  const h0 = stateHash(state);
  if (h0 !== source.initialHash) return stopAt(undefined, 'initial_hash_mismatch', 'initial state does not hash like Godot', { expectedHash: source.initialHash, actualHash: h0 });

  // Godot's test-seed counter at a hash point (engine mode, test-seed recordings only).
  const counterMismatch = (exp: ReplayStep): boolean =>
    mode === 'engine' && source.rng !== undefined && ctx.seeds.testMode && exp.rngCounterAfter !== undefined && ctx.seeds.counter !== exp.rngCounterAfter;

  // Expected phase steps are consumed by the phaseChanged observer, in order.
  let cursor = 0;
  let mismatch: { step: ReplayStep | undefined; reason: StopReason; detail: string; extra?: Partial<ReplayStop> } | null = null;
  const observer = {
    phaseChanged: (s: State, phase: number): void => {
      if (mismatch) return;
      const exp = steps[cursor];
      if (exp === undefined || exp.kind !== 'phase') {
        mismatch = { step: exp, reason: 'phase_mismatch', detail: `entered ${phaseName(phase)} (${phase}) where Godot recorded no phase change` };
        return;
      }
      if (exp.phase !== phase) {
        mismatch = { step: exp, reason: 'phase_mismatch', detail: `entered ${phaseName(phase)} (${phase}), Godot entered ${phaseName(exp.phase)} (${exp.phase})` };
        return;
      }
      if (mode === 'engine') opts.atHashPoint?.(s, exp);
      const h = stateHash(s);
      if (h !== exp.hashAfter) {
        mismatch = { step: exp, reason: 'hash_mismatch', detail: `after entering ${phaseName(phase)}`, extra: { expectedHash: exp.hashAfter, actualHash: h } };
        return;
      }
      if (counterMismatch(exp)) {
        mismatch = { step: exp, reason: 'rng_counter_mismatch', detail: `after entering ${phaseName(phase)}: RNG counter ${ctx.seeds.counter}, Godot ${exp.rngCounterAfter}` };
        return;
      }
      report.phaseChangesMatched++;
      cursor++;
    },
    actionTaken: (s: State): void => {
      if (mismatch) return;
      const exp = steps[cursor];
      if (mode === 'engine' && exp !== undefined) opts.atHashPoint?.(s, exp);
      const h = stateHash(s);
      if (exp === undefined || h !== exp.hashAfter) {
        mismatch = { step: exp, reason: 'hash_mismatch', detail: 'after the action (action_taken)', extra: { expectedHash: exp?.hashAfter, actualHash: h } };
        return;
      }
      if (counterMismatch(exp)) {
        mismatch = { step: exp, reason: 'rng_counter_mismatch', detail: `after the action: RNG counter ${ctx.seeds.counter}, Godot ${exp.rngCounterAfter}` };
        return;
      }
      cursor++;
    },
  };
  const playbackProblem = (): boolean => {
    if (playback && playback.problems.length > 0 && !mismatch) {
      mismatch = { step: steps[cursor], reason: 'playback', detail: playback.problems.join('; ') };
    }
    return mismatch !== null;
  };

  // Phase entries before the first action (the harness entering the start phase).
  if (cursor < steps.length && steps[cursor].kind === 'phase') {
    if (ctx.registry.get(Number(state.meta.phase)) === undefined) {
      // Nothing can enter the phase; the leading entries must not have changed the hashed state.
      while (cursor < steps.length && steps[cursor].kind === 'phase') {
        if (steps[cursor].hashAfter !== h0) return stopAt(steps[cursor], 'no_handler', `no handler to enter ${phaseName(Number(state.meta.phase))}`);
        report.phaseChangesMatched++;
        cursor++;
      }
    } else {
      try {
        startPhase(ctx, state, { observer });
      } catch (e) {
        if (e instanceof UnportedRuleError) return stopAt(steps[cursor], 'unported_rule', e.message);
        throw e;
      }
      if (playbackProblem() || mismatch) return stopAt(mismatch!.step, mismatch!.reason, mismatch!.detail, mismatch!.extra);
    }
  }

  while (cursor < steps.length) {
    const step = steps[cursor];
    if (step.kind === 'tail') {
      // Writes after the last recorded hash point: checked against the final hash below.
      if (playback) playback.next = Math.max(playback.next, cursor + 1);
      cursor++;
      continue;
    }
    if (step.kind !== 'action') return stopAt(step, 'phase_mismatch', `Godot changed phase to ${phaseName(step.phase)} here, the engine did not`);
    if (opts.maxActions && report.actionsReplayed >= opts.maxActions) break;
    const action = cloneValue(step.action!);
    if (mode === 'engine') opts.beforeAction?.(state);
    let res: DispatchResult;
    try {
      res = dispatch(ctx, state, action, { observer });
    } catch (e) {
      if (e instanceof UnportedRuleError) return stopAt(step, 'unported_rule', e.message);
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
    if (cursor < steps.length && steps[cursor].kind === 'phase') {
      const missing = steps[cursor].phase;
      if (ctx.registry.get(missing) === undefined) {
        // The engine cannot enter that phase: report it at the first action Godot took there.
        const nextAction = steps.slice(cursor).find((x) => x.kind === 'action');
        return stopAt(nextAction ?? steps[cursor], 'no_handler', `no handler to enter ${phaseName(missing)} (Godot entered it after action ${step.actionIndex} ${step.action?.type})`);
      }
      return stopAt(steps[cursor], 'phase_mismatch', `Godot entered ${phaseName(missing)} after action ${step.actionIndex} (${step.action?.type}); the engine did not`);
    }
  }

  if (report.status === 'complete' && source.finalHash !== undefined && !(opts.maxActions && report.actionsReplayed >= opts.maxActions)) {
    const h = stateHash(state);
    if (h !== source.finalHash) return stopAt(undefined, 'hash_mismatch', 'final state (after the end-of-game writes)', { expectedHash: source.finalHash, actualHash: h });
  }
  return report;
}

/** One line per report, for the CLI and test diagnostics. */
export function formatReport(r: ReplayReport): string {
  const head = `${r.label} [${r.mode}, ${r.format} v${r.version}]: ${r.actionsReplayed}/${r.totalActions} actions, ${r.phaseChangesMatched} phase changes matched`;
  if (r.stop === null) return `${head} — COMPLETE`;
  const s = r.stop;
  const hashes = s.expectedHash !== undefined ? ` (expected hash ${s.expectedHash}, got ${s.actualHash})` : '';
  return `${head} — STOPPED at action ${s.index} ${s.actionType ?? '-'} in ${s.phaseName} (${s.phase}): ${s.reason}: ${s.detail}${hashes}`;
}
