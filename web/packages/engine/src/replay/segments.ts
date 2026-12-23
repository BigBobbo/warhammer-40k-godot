// Per-phase SEGMENT replay: measure one phase of a recorded Godot game without
// first porting every phase before it.
//
// A segment of phase P is one stretch where Godot is in P: from the phase step
// that enters P up to and including the phase step that leaves it (or the end
// of the game). For each segment:
//
//   1. Godot's exact state just before the entry is rebuilt from the initial
//      snapshot plus every recorded write up to the previous step (the diff-only
//      replay of test/replay-batch.test.ts: GameState.apply_state_changes
//      semantics, diff-goldens residual writes last), and checked to hash like
//      that step on BOTH hashes (state, extended). A source without recorded
//      diffs (bundle v1) cannot be segmented.
//   2. A fresh engine context continues exactly where Godot was: test-seed RNG
//      counter = rngCounterAfter of the previous step; the AI window-decision
//      cursor (decisions Godot recorded before that hash point) is handed to
//      `ctxFor` for a recorded-decision decider (none is ported yet).
//   3. The ENGINE (real registry) enters P the way Godot did: the phase in
//      meta.phase completes (PhaseManager._on_phase_completed: the outgoing
//      phase's exit, codex hooks, flag clear, set_phase, P's enter, listeners)
//      — or startPhase when P is the game's first phase — then every action of
//      the segment is dispatched, and every hash point (main hash, RNG counter,
//      extended hash) is checked as replay() does.
//   4. The exit: the transition into the next phase must hit Godot's hash at
//      that phase step. When the engine has no handler for the next phase, the
//      transition stops after meta.phase is set; the writes it made are checked
//      against Godot's state after the phase step (exitCheck: reproduced /
//      missing / wrong paths), and the segment is `exact_to_exit` when none of
//      them is wrong. (Net diffs have no call order, so what is missing cannot
//      be split between the outgoing exit and the unported enter.)
//
// The phase being LEFT is the exception: when the engine completes it with an
// action Godot never recorded (END_COMMAND, ...), that action reads the leaving
// phase's members (CommandPhase._bss_window_opened, the tested units, its
// persistent _rng), which Godot's snapshot does not carry. They are rebuilt
// first: the leaving phase is re-entered from Godot's state after its entry
// step (Godot's own mid-phase load path), that hash point and RNG counter are
// checked, its recorded actions replayed; on success its phase_state is carried
// into the entry state (SegmentReport.leavingLocal).
//
// Why entering at phase start is enough (PhaseManager.gd:102-222): Godot
// creates a NEW phase instance (Node.new + set_script) on every transition and
// queue_frees the old one, so no phase member state crosses a phase boundary;
// the engine keeps that state in state.phase_state, which Godot's snapshot does
// not have, and P's enter() creates it. What does cross the boundary and is NOT
// in GameState.state: the RulesEngine test-seed counter (set here), the AI
// window-decision log (cursor passed on), manager state (FactionAbilityManager,
// board, ...: in the snapshot via the bundle-v2 extended hash) and PhaseManager
// members (_last_round_started: event only; game_ended: never set mid-game).

import { cloneValue } from '../core/diff.ts';
import type { Change } from '../core/diff.ts';
import type { EngineContext, State } from '../core/registry.ts';
import { Phase, phaseName } from '../state/schema.ts';
import { applyRecorded, ctx0, decisionCursor, hashedPath, putValue, recordedPaths, same, sameHashed, segmentContextFrom, valueAt } from './warm-entry.ts';
import { rebuildLeavingPhaseState as rebuildLeavingPhaseStateWith, warmEntryBeforeAction as warmEntryBeforeActionWith } from './warm-entry.ts';
import type { SegmentEntry, SegmentOptions, WarmEntry } from './warm-entry.ts';
import { nodeEngineData } from './node-data.ts';
import { drive, extendedStateHash, newReport, stateHash } from './replayer.ts';
import type { ReplayStop, StopReason } from './replayer.ts';
import type { ReplaySource, ReplayStep } from './source.ts';

export type SegmentStatus =
  /** Every hash point from the entry through the exit matched. */
  | 'exact'
  /** Every hash point matched up to the exit; the next phase has no handler, and none of the engine's exit writes disagrees with Godot. */
  | 'exact_to_exit'
  | 'stopped'
  /** Godot's state before the entry could not be rebuilt hash-exact from the recorded diffs. */
  | 'setup_failed';

export interface SegmentReport {
  label: string;
  phase: number;
  phaseName: string;
  /** 0-based ordinal of this segment among the phase's segments in the game. */
  segment: number;
  battleRound?: number;
  activePlayer?: number;
  entry: SegmentEntry;
  /** steps[] index of the phase step that leaves the phase (null: the game ends in it). */
  exitStep: number | null;
  /** The phase Godot entered next (null: the game ends in this phase). */
  exitPhase: number | null;
  /** Actions Godot took in the segment. */
  actions: number;
  /** Actions dispatched with every hash matching. */
  actionsReplayed: number;
  /** Phase steps matched (the entry, the exit, and any auto-skipped phase in between). */
  phaseChangesMatched: number;
  status: SegmentStatus;
  stop: ReplayStop | null;
  /**
   * Actions the engine sent that Godot never recorded (ReplayReport.inferredActions): the
   * phase-completing actions inferred for bundles before exporter 2.1.0; 0 when the bundle
   * records them.
   */
  inferredActions?: number;
  /** When the next phase has no handler: the engine's exit writes against Godot's state after the exit step. */
  exitCheck?: ExitCheck;
  /**
   * The phase being left had no engine-built phase-local state (Godot's
   * snapshot has none): 'rebuilt' = its own stretch was replayed through the
   * engine first, exact at every hash point, and its phase_state carried into
   * this entry (its unrecorded completion then sees the members Godot's node
   * had, e.g. CommandPhase._bss_window_opened); 'unavailable' = that replay
   * stopped (detail in leavingLocalStop), so the completion runs on fresh members.
   */
  leavingLocal?: 'rebuilt' | 'unavailable';
  leavingLocalStop?: ReplayStop | null;
  /** SegmentOptions.assistUnportedEntry applied at this segment's entry (the paths taken: entryAssisted). */
  assistedEntry?: boolean;
  /** assistUnportedEntry: hashed paths taken from Godot's entry transition (the unported previous phase's exit writes). */
  entryAssisted?: string[];
}

export interface ExitCheck {
  toPhase: number;
  /** Paths Godot wrote in the transition that the engine reproduced (same value). */
  reproduced: number;
  /** Paths Godot wrote that the engine did not (the unported enter's writes, or exit writes the engine is missing). */
  missing: string[];
  /** Paths the engine wrote whose value differs from Godot's after the transition. Only hashed paths are compared. */
  wrong: string[];
  /**
   * Engine writes Godot made AFTER the transition's hash point, inside the completing action
   * (e.g. ChargePhase's HI move, applied after phase_completed: .llm/godot-defects-copied.md Y5-5):
   * found, with the engine's value, in the next action's unrecorded_diffs. Not wrong.
   */
  deferred?: string[];
}

/** Phase steps that enter `phase`, each with the phase step that leaves it (null: none, the game ends there). */
export function phaseSegments(source: ReplaySource, phase: number): Array<{ enterStep: number; exitStep: number | null }> {
  const out: Array<{ enterStep: number; exitStep: number | null }> = [];
  const steps = source.steps;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].kind !== 'phase' || steps[i].phase !== phase) continue;
    let x = i + 1;
    while (x < steps.length && steps[x].kind !== 'phase') x++;
    out.push({ enterStep: i, exitStep: x < steps.length ? x : null });
  }
  return out;
}

function exitCheck(engine: State, godot: State, step: ReplayStep, engineChanges: Change[], extended: boolean, later?: { state: State; step: ReplayStep }): ExitCheck {
  const hashed = (p: unknown): p is string => typeof p === 'string' && hashedPath(p, extended);
  const written = new Set(engineChanges.map((c) => c.path).filter(hashed));
  const recorded = [...new Set(recordedPaths(step).filter(hashed))];
  const missing: string[] = [];
  let reproduced = 0;
  for (const p of recorded) {
    if (sameHashed(p, valueAt(engine, p), valueAt(godot, p))) reproduced++;
    else if (!written.has(p)) missing.push(p);
  }
  const differs = [...written].filter((p) => !sameHashed(p, valueAt(engine, p), valueAt(godot, p)));
  // Godot's writes after the hash point land in the next action's unrecorded_diffs (whole value or per component).
  const laterPaths = later === undefined ? [] : (later.step.batches ?? []).filter((b) => b.src === 'unrecorded_diffs').flatMap((b) => b.changes.map((c) => String(c.path)));
  const isDeferred = (p: string): boolean =>
    later !== undefined && laterPaths.some((q) => q === p || q.startsWith(p + '.') || p.startsWith(q + '.')) && sameHashed(p, valueAt(engine, p), valueAt(later.state, p));
  const deferred = differs.filter(isDeferred);
  const wrong = differs.filter((p) => !isDeferred(p));
  return deferred.length > 0 ? { toPhase: step.phase, reproduced, missing, wrong, deferred } : { toPhase: step.phase, reproduced, missing, wrong };
}

/**
 * The context a segment runs with by default: Godot's seed counter at the
 * entry, the recorded AI window decisions from the entry's cursor, the
 * secondary deck stream primed. `parts` adds context parts (e.g. services) —
 * a custom ctxFor should build on this rather than on engineContextFor.
 */
export function segmentContext(source: ReplaySource, entry: SegmentEntry, parts: Partial<Parameters<typeof segmentContextFrom>[3]> = {}): EngineContext {
  return segmentContextFrom(nodeEngineData(), source, entry, parts);
}

/** warm-entry.ts rebuildLeavingPhaseState with the Node default context (segmentContext). */
export function rebuildLeavingPhaseState(source: ReplaySource, L: number, prevStep: number, afterL: State, opts: SegmentOptions = {}, beforeL?: State): { phaseState: unknown | null; stop: ReplayStop | null } {
  return rebuildLeavingPhaseStateWith(source, L, prevStep, afterL, { ...opts, ctxFor: opts.ctxFor ?? segmentContext }, beforeL);
}

/** warm-entry.ts warmEntryBeforeAction with the Node default context (segmentContext). */
export function warmEntryBeforeAction(source: ReplaySource, actionIndex: number, opts: SegmentOptions = {}): WarmEntry {
  return warmEntryBeforeActionWith(source, actionIndex, { ...opts, ctxFor: opts.ctxFor ?? segmentContext });
}

export type { SegmentEntry, SegmentOptions, WarmEntry };
export { entryDecisionCursor, segmentContextFrom } from './warm-entry.ts';

/**
 * Replay every segment of `phase` (a GameStateData.Phase int) through the
 * engine, each from Godot's own state at its entry. One report per segment, in
 * game order.
 */
export function replaySegments(source: ReplaySource, phase: number, opts: SegmentOptions = {}): SegmentReport[] {
  return replayPhaseSegments(source, [phase], opts).get(phase) ?? [];
}

/** replaySegments for several phases with ONE pass over the recorded diffs. */
export function replayPhaseSegments(source: ReplaySource, phases: readonly number[], opts: SegmentOptions = {}): Map<number, SegmentReport[]> {
  if (!source.hasRecordedDiffs) throw new Error(`${source.label}: segment replay needs recorded diffs (bundle v2 or diff goldens) to rebuild Godot's state`);
  const steps = source.steps;
  const wanted = new Set(phases);
  const plans = phases.flatMap((p) => phaseSegments(source, p).map((s, i) => ({ phase: p, segment: i, ...s })));
  const entryAt = new Map<number, (typeof plans)[number][]>();
  for (const p of plans) entryAt.set(p.enterStep, [...(entryAt.get(p.enterStep) ?? []), p]);
  const exitSteps = new Set(plans.map((p) => p.exitStep).filter((x): x is number => x !== null));
  // The phase step that entered the phase each segment leaves (its stretch is rebuilt first, see leavingLocal).
  const leaveEnter = new Map<number, number>();
  for (const p of plans) {
    let k = p.enterStep - 1;
    while (k >= 0 && steps[k].kind !== 'phase') k--;
    if (k >= 1 && steps[k].kind === 'phase') leaveEnter.set(p.enterStep, k);
  }
  // Godot's state after each such entry step (before the next step) is kept too.
  for (const k of leaveEnter.values()) if (!entryAt.has(k + 1)) entryAt.set(k + 1, []);

  // One pass: Godot's state before each entry (and after each exit, for the exit check).
  const before = new Map<number, { state: State | null; problem: string | null }>();
  const afterExit = new Map<number, State>();
  // ...and after the action step following an exit (Godot's writes after the exit's hash point).
  const afterExitNext = new Map<number, State>();
  const godot = cloneValue(source.initialState);
  let problem: string | null = null;
  const check = (where: string, hash: number | undefined, ext: number | undefined): void => {
    if (problem !== null) return;
    if (hash !== undefined && stateHash(godot) !== hash) problem = `rebuilt Godot state does not hash like ${where} (expected ${hash}, got ${stateHash(godot)})`;
    else if ((opts.checkExtendedHash ?? true) && ext !== undefined && extendedStateHash(godot) !== ext) problem = `rebuilt Godot state: extended hash differs at ${where}`;
  };
  check('the initial snapshot', source.initialHash, source.initialExtendedHash);
  // Hashes are checked only where a rebuilt state is used (before an entry, after an exit):
  // a divergence in between shows up at the next one.
  const after = opts.entryFrom === 'after';
  const usedAfter = new Set([...entryAt.keys()].map((e) => (after ? e : e - 1)).concat([...exitSteps]));
  // ...and before each leaving phase's entry step (its entry-window answers are reverted there).
  const leaveSteps = new Set(leaveEnter.values());
  const beforeLeave = new Map<number, State>();
  for (let k = 0; k < steps.length; k++) {
    if (leaveSteps.has(k) && problem === null) beforeLeave.set(k, cloneValue(godot));
    if (!after && entryAt.has(k) && !before.has(k)) before.set(k, problem === null ? { state: cloneValue(godot), problem: null } : { state: null, problem });
    if (problem === null) {
      const dropped = applyRecorded(godot, steps[k]);
      if (dropped > 0) problem = `step ${k}: ${dropped} recorded change(s) did not apply`;
      if (usedAfter.has(k) && steps[k].kind !== 'tail') check(`step ${k}`, steps[k].hashAfter, steps[k].extendedHashAfter);
    }
    if (after && entryAt.has(k) && !before.has(k)) before.set(k, problem === null ? { state: cloneValue(godot), problem: null } : { state: null, problem });
    if (exitSteps.has(k) && problem === null) afterExit.set(k, cloneValue(godot));
    if (exitSteps.has(k - 1) && steps[k].kind === 'action' && problem === null) afterExitNext.set(k - 1, cloneValue(godot));
    // Exporter 2.1.0: when the phase was left by a recorded phase-completing action, the engine's
    // exit is that dispatch, whose own writes land after the transition: compare the exit with
    // Godot's state after that action (it follows the exit's phase step(s)).
    if (steps[k].phaseCompleting === true && problem === null) {
      // Among the phase steps just before it, the one that LEFT the phase the action ran in
      // (the step before it was in that phase). A run can span several phases (SCOUT -> COMMAND
      // auto-completions, then the completing action of COMMAND).
      for (let r = k - 1; r >= 0 && steps[r].kind === 'phase'; r--) {
        const leftPhase = r === 0 ? Number(source.initialState.meta?.phase ?? -1) : steps[r - 1].phase;
        if (leftPhase === steps[k].processedInPhase && exitSteps.has(r)) {
          afterExit.set(r, cloneValue(godot));
          break;
        }
      }
    }
  }

  const out = new Map<number, SegmentReport[]>();
  for (const p of phases) out.set(p, []);
  for (const plan of plans) {
    if (!wanted.has(plan.phase)) continue;
    const e = plan.enterStep;
    const prevStep = e - 1;
    const pre = before.get(e)!;
    const fromPhase = prevStep < 0 ? Number(source.initialState.meta?.phase ?? -1) : Number(pre.state?.meta?.phase ?? steps[prevStep].phase);
    const entry: SegmentEntry = {
      enterStep: e,
      prevStep,
      fromPhase,
      rngCounter: after ? (steps[e].rngCounterAfter === undefined ? undefined : steps[e].rngCounterAfter - (opts.entryDraws ?? 0)) : prevStep < 0 ? source.rng?.counter : steps[prevStep].rngCounterAfter,
      aiWindowDecisionCursor: decisionCursor(source, prevStep),
    };
    const end = plan.exitStep ?? steps.length - 1;
    const actions = steps.slice(e, end + 1).filter((s) => s.kind === 'action').length;
    const rep: SegmentReport = {
      label: source.label,
      phase: plan.phase,
      phaseName: phaseName(plan.phase) ?? String(plan.phase),
      segment: plan.segment,
      battleRound: steps[e].battleRound,
      activePlayer: steps[e].activePlayer,
      entry,
      exitStep: plan.exitStep,
      exitPhase: plan.exitStep === null ? null : steps[plan.exitStep].phase,
      actions,
      actionsReplayed: 0,
      phaseChangesMatched: 0,
      status: 'exact',
      stop: null,
    };
    out.get(plan.phase)!.push(rep);
    if (pre.state === null) {
      rep.status = 'setup_failed';
      rep.stop = { index: -1, step: prevStep, actionType: null, phase: fromPhase, phaseName: phaseName(fromPhase) ?? String(fromPhase), reason: 'segment_setup' as StopReason, detail: pre.problem ?? 'no state' };
      continue;
    }
    const state = pre.state;
    // The leaving phase's members (phase_state) are not in Godot's snapshot. When the engine has
    // that phase, rebuild them: re-enter it from Godot's state after its entry step (as Godot does
    // for a save loaded mid-phase), check that hash point, then replay its actions up to here.
    const L = leaveEnter.get(e);
    if (prevStep >= 0 && L !== undefined && steps[L].phase === fromPhase && ctx0().registry.get(fromPhase) !== undefined && (state.phase_state === undefined || state.phase_state === null)) {
      const postL = before.get(L + 1)?.state;
      rep.leavingLocal = 'unavailable';
      if (postL) {
        const lr = rebuildLeavingPhaseState(source, L, prevStep, postL, opts, beforeLeave.get(L));
        if (lr.phaseState !== null) {
          state.phase_state = lr.phaseState;
          rep.leavingLocal = 'rebuilt';
        } else rep.leavingLocalStop = lr.stop;
      }
    }
    const ctx = (opts.ctxFor ?? segmentContext)(source, entry);
    const report = newReport(source, 'engine');
    // The first phase of the game is entered with no phase running (startPhase), as replay() does.
    const entryKind = after || prevStep < 0 ? 'start' : 'complete';
    let segOpts: SegmentOptions = opts.assistUnportedEntry ? { ...opts, assistUnportedCompletion: true } : opts;
    if (opts.assistUnportedEntry && entryKind === 'complete' && ctx.registry.get(fromPhase) === undefined) {
      const godotAfterEntry = cloneValue(state);
      applyRecorded(godotAfterEntry, steps[e]);
      const ext = opts.checkExtendedHash ?? true;
      const paths = [...new Set(recordedPaths(steps[e]).filter((p) => hashedPath(p, ext)))];
      const inner = opts.atHashPoint;
      segOpts = {
        ...segOpts,
        atHashPoint: (s: State, st: ReplayStep) => {
          if (st.step === e) {
            const taken: string[] = [];
            for (const p of paths) {
              const want = valueAt(godotAfterEntry, p);
              if (sameHashed(p, valueAt(s, p), want)) continue;
              putValue(s, p, cloneValue(want));
              taken.push(p);
            }
            rep.entryAssisted = taken;
            rep.assistedEntry = true;
          }
          inner?.(s, st);
        },
      };
    }
    const res = drive({ source, ctx, mode: 'engine', playback: null, opts: segOpts, report, state, start: e, end, entry: entryKind });
    rep.actionsReplayed = report.actionsReplayed;
    rep.phaseChangesMatched = report.phaseChangesMatched;
    rep.stop = report.stop;
    rep.inferredActions = report.inferredActions ?? 0;
    if (report.status === 'complete') continue;
    rep.status = 'stopped';
    if (report.stop?.reason === 'no_handler' && res.noHandlerAt !== null && res.noHandlerAt.step.step === plan.exitStep) {
      const godotAfter = afterExit.get(plan.exitStep);
      if (godotAfter !== undefined) {
        const next = afterExitNext.get(plan.exitStep);
        const later = next !== undefined ? { state: next, step: steps[plan.exitStep + 1] } : undefined;
        rep.exitCheck = exitCheck(state, godotAfter, res.noHandlerAt.step, res.noHandlerAt.changes, opts.checkExtendedHash ?? true, later);
        if (rep.exitCheck.wrong.length === 0) rep.status = 'exact_to_exit';
      }
    }
  }
  return out;
}

/** Phases in game order, for tables (FORMATIONS / ROLL_OFF only appear in games that used them). */
export const SEGMENT_PHASE_ORDER: readonly number[] = [
  Phase.FORMATIONS,
  Phase.ROLL_OFF,
  Phase.DEPLOYMENT,
  Phase.REDEPLOYMENT,
  Phase.FIRST_TURN_ROLLOFF,
  Phase.SCOUT,
  Phase.COMMAND,
  Phase.MOVEMENT,
  Phase.SHOOTING,
  Phase.CHARGE,
  Phase.FIGHT,
  Phase.SCORING,
];

/** A phase given by name (MOVEMENT, movement, First_Turn_Rolloff) or int. */
export function parsePhase(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const key = text.trim().toUpperCase().replace(/[\s-]+/g, '_') as keyof typeof Phase;
  const v = Phase[key];
  if (v === undefined) throw new Error(`unknown phase ${text} (one of ${Object.keys(Phase).join(', ')})`);
  return v;
}

/** One line per segment report. */
export function formatSegment(r: SegmentReport): string {
  const exit = r.exitPhase === null ? 'game end' : phaseName(r.exitPhase);
  const inf = r.inferredActions ? `, ${r.inferredActions} inferred` : '';
  const head = `${r.label} ${r.phaseName}#${r.segment} [steps ${r.entry.enterStep}..${r.exitStep ?? 'end'}, R${r.battleRound ?? '?'} P${r.activePlayer ?? '?'}, rng ${r.entry.rngCounter ?? '-'}, -> ${exit}]: ${r.actionsReplayed}/${r.actions} actions${inf}, ${r.phaseChangesMatched} phase changes`;
  const ea = r.entryAssisted && r.entryAssisted.length > 0 ? ` [entry assisted: ${r.entryAssisted.length} path(s) of the unported ${phaseName(r.entry.fromPhase)} exit]` : '';
  const dfr = r.exitCheck?.deferred?.length ? `, ${r.exitCheck.deferred.length} after the hash point (next action)` : '';
  const xc = r.exitCheck ? ` (exit writes: ${r.exitCheck.reproduced} reproduced, ${r.exitCheck.missing.length} missing, ${r.exitCheck.wrong.length} wrong${r.exitCheck.wrong.length ? ': ' + r.exitCheck.wrong.slice(0, 5).join(', ') : ''}${dfr})` : '';
  if (r.status === 'exact') return `${head} — EXACT${ea}`;
  if (r.status === 'exact_to_exit') return `${head} — EXACT up to the exit${ea}: no handler for ${exit}${xc}`;
  const s = r.stop!;
  const hashes = s.expectedHash !== undefined ? ` (expected hash ${s.expectedHash}, got ${s.actualHash})` : '';
  return `${head} — ${r.status.toUpperCase()}${ea} at action ${s.index} ${s.actionType ?? '-'} in ${s.phaseName}: ${s.reason}: ${s.detail}${hashes}${xc}`;
}
