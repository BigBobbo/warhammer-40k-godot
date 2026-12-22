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

import { applyChanges, applyStrictOps, cloneValue } from '../core/diff.ts';
import type { Change } from '../core/diff.ts';
import type { EngineContext, State } from '../core/registry.ts';
import { SeedSource } from '../rng/seeds.ts';
import { sanitizeForJson } from '../state/serializer.ts';
import { EXTENDED_HASH_KEYS, HASH_META_EXCLUDE, EXTENDED_HASH_TS_ONLY } from '../state/hash.ts';
import { Phase, phaseName } from '../state/schema.ts';
import { engineContextFor } from './engine-context.ts';
import { primeSecondaryRng } from '../missions/secondary/recover.ts';
import { engineRegistry } from './registry.ts';
import { drive, extendedStateHash, newReport, stateHash } from './replayer.ts';
import { startPhase } from '../core/pipeline.ts';
import { ScriptedWindowDecider } from '../engine/windows/decider.ts';
import type { ReplayOptions, ReplayStop, StopReason } from './replayer.ts';
import type { ReplaySource, ReplayStep } from './source.ts';

/** Where a segment starts: Godot's position just before it enters the phase. */
export interface SegmentEntry {
  /** steps[] index of the phase step that enters the phase. */
  enterStep: number;
  /** steps[] index of the hash point the state was rebuilt to (-1: the initial snapshot). */
  prevStep: number;
  /** meta.phase before the entry (the phase that completes). */
  fromPhase: number;
  /** Test-seed RNG counter at that point (undefined when the source does not record it). */
  rngCounter?: number;
  /** AI window decisions Godot had recorded by then (index of the next one to consume), if recorded. */
  aiWindowDecisionCursor?: number;
}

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

export interface SegmentOptions extends Pick<ReplayOptions, 'beforeAction' | 'atHashPoint' | 'checkExtendedHash'> {
  /**
   * Diagnostics: when the phase being left has NO handler (its exit cannot
   * run), take the hashed paths Godot wrote in the entry transition that the
   * engine left different from Godot's value — the unported exit's writes,
   * e.g. COMMAND's end-of-phase scoring before MOVEMENT — from the recording,
   * at the entry's hash point. Counted in SegmentReport.entryAssisted; not a
   * parity result for the entry itself.
   */
  assistUnportedEntry?: boolean;
  /**
   * The context a segment runs with. Default: engineContextFor(source) with a
   * SeedSource at entry.rngCounter (test-seed recordings). A custom one must do
   * the same for the RNG counter.
   */
  ctxFor?: (source: ReplaySource, entry: SegmentEntry) => EngineContext;
  /**
   * 'complete' (default): enter the phase by completing the previous one (its
   * exit runs in the engine). 'after': start from Godot's state AFTER the
   * entry phase step (the previous phase's exit and this phase's entry already
   * applied, as Godot recorded them) and enter the phase again with no exit
   * (startPhase), with the RNG counter set back by `entryDraws` so the phase's
   * own construction draws land where Godot's did. The entry hash point then
   * checks that the engine's entry writes agree with Godot's (re-applied on
   * top of them), and every action after it is measured as usual. Use it to
   * measure a phase whose previous phase is not ported yet; it does not prove
   * the entry writes themselves (those are idempotent here).
   */
  entryFrom?: 'complete' | 'after';
  /** RNG draws the phase makes on entry ('after' mode): the counter starts at Godot's after the entry step minus these. Default 0. */
  entryDraws?: number;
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

/**
 * Apply one step's recorded writes (every batch, residual last). Returns how many changes did
 * not modify the state, except a plain `remove` of a key that is not there: Godot's
 * GameState._remove_property returns silently on it, so it is a no-op there too (the AI
 * reactive move, MovementPhase._ork11e_auto_reactive_move, removes move_cap_inches /
 * movement_active flags no BEGIN_* set; SM/SW batch g29, g32). Rebuilt states are still
 * checked against Godot's hashes where they are used.
 */
function applyRecorded(state: State, step: ReplayStep): number {
  let dropped = 0;
  for (const b of step.batches ?? []) {
    for (const c of b.changes) {
      const r = applyChanges(state, [c]);
      if (r.applied === 1) continue;
      const godotSilentRemove = r.issues.length === 0 && c.op === 'remove' && (c as { index?: unknown }).index === undefined;
      if (!godotSilentRemove) dropped++;
    }
  }
  if (step.residual && step.residual.length > 0) applyStrictOps(state, step.residual);
  return dropped;
}

/** Paths a step's recorded writes touch (for the exit check). */
function recordedPaths(step: ReplayStep): string[] {
  const out: string[] = [];
  for (const b of step.batches ?? []) for (const c of b.changes) if (typeof c.path === 'string') out.push(c.path);
  for (const op of step.residual ?? []) out.push(op.segs.join('.'));
  return out;
}

function valueAt(state: State, path: string): unknown {
  let cur: unknown = state;
  for (const seg of path.split('.')) {
    if (Array.isArray(cur)) cur = cur[Number(seg)];
    else if (cur !== null && typeof cur === 'object') cur = Object.prototype.hasOwnProperty.call(cur, seg) ? (cur as { [k: string]: unknown })[seg] : undefined;
    else return undefined;
  }
  return cur;
}

/** Set (or, for undefined, delete) the value at a dot path, creating dicts on the way. */
function putValue(state: State, path: string, value: unknown): void {
  const segs = path.split('.');
  let cur: any = state;
  for (const seg of segs.slice(0, -1)) {
    const k = Array.isArray(cur) ? Number(seg) : seg;
    if (cur[k] === undefined || cur[k] === null || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  }
  const last = segs[segs.length - 1];
  const k = Array.isArray(cur) ? Number(last) : last;
  if (value === undefined) delete cur[k];
  else cur[k] = value;
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || !sameJson((a as any)[k], (b as any)[k])) return false;
  return true;
}

const same = (a: unknown, b: unknown): boolean => sameJson(sanitizeForJson(a), sanitizeForJson(b));

/** Drop wall-clock `timestamp` keys (outside the extended hash: state/hash.ts stripTimestamps). */
function noTimestamps(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(noTimestamps);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v as object).filter(([k]) => k !== 'timestamp').map(([k, x]) => [k, noTimestamps(x)]));
  return v;
}

/** Equal as the hashes see the path (usage_history timestamps are not hashed). */
function sameHashed(path: string, a: unknown, b: unknown): boolean {
  if (path.startsWith('stratagem_manager.usage_history')) return same(noTimestamps(sanitizeForJson(a)), noTimestamps(sanitizeForJson(b)));
  return same(a, b);
}

/** Is a path inside what the hashes cover (stateHashView, plus extendedStateHashView when checked)? history / phase_log are not. */
function hashedPath(path: string, extended: boolean): boolean {
  const [top, second] = path.split('.');
  if (top === 'meta') return second === undefined || !HASH_META_EXCLUDE.includes(second);
  if (extended && EXTENDED_HASH_TS_ONLY[top]?.includes(second)) return false; // TS-only keys are outside both hashes
  return top === 'units' || top === 'players' || top === 'factions' || (extended && EXTENDED_HASH_KEYS.includes(top));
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

/** Decisions recorded before a step's hash point (see source.ts aiWindowDecisionsAt). */
function decisionCursor(source: ReplaySource, prevStep: number): number | undefined {
  if (source.aiWindowDecisions === undefined) return undefined;
  return prevStep < 0 ? 0 : source.steps[prevStep].aiWindowDecisionsAt;
}

/**
 * The first AI window decision the engine answers when the phase being LEFT
 * has no handler: the windows Godot answered in the transition for that phase
 * (e.g. command_phase_main as COMMAND ended; next_action_index points past
 * them) are skipped, since nothing will open them. With a handler the leaving
 * phase's unrecorded completion runs and answers them (entry.aiWindowDecisionCursor).
 */
export function entryDecisionCursor(source: ReplaySource, entry: SegmentEntry, phase: number, leavingHasHandler: boolean): number | undefined {
  const cur = entry.aiWindowDecisionCursor;
  if (leavingHasHandler || cur === undefined || source.aiWindowDecisions === undefined) return cur;
  const upTo = source.steps[entry.enterStep].aiWindowDecisionsAt ?? cur;
  let c = cur;
  while (c < upTo && Number(source.aiWindowDecisions[c]?.phase_type) !== phase) c++;
  return c;
}

/**
 * The context a segment runs with by default: Godot's seed counter at the
 * entry, the recorded AI window decisions from the entry's cursor, the
 * secondary deck stream primed. `parts` adds context parts (e.g. services) —
 * a custom ctxFor should build on this rather than on engineContextFor.
 */
export function segmentContext(source: ReplaySource, entry: SegmentEntry, parts: Partial<Parameters<typeof engineContextFor>[1]> = {}): EngineContext {
  const seeds = source.rng ? new SeedSource({ testModeSeed: source.rng.testModeSeed, counter: entry.rngCounter ?? source.rng.counter }) : new SeedSource();
  const phase = Number(source.steps[entry.enterStep].phase);
  const leaving = engineRegistry().get(entry.fromPhase) !== undefined;
  const ctx = engineContextFor(source, { seeds, ...parts }, { windowDecisionCursor: entryDecisionCursor(source, entry, phase, leaving) ?? 0 });
  // Godot never saves the secondary deck RNG: continue its stream from where the recording had it (bench: deck seed = test seed).
  if (source.rng && source.hasRecordedDiffs) primeSecondaryRng(ctx, source, entry.enterStep, source.rng.testModeSeed);
  return ctx;
}

/**
 * The leaving-phase rebuild's re-entry: startPhase from Godot's state AFTER the
 * entry step, which already holds what the entry's AI window answers did (e.g.
 * a phase_start ability used: no longer offered). A window the re-entry does
 * not reopen skips its recorded decision; one it reopens takes it as usual
 * (same window and player). Afterwards the decisions continue from the entry
 * step's hash point, as the recording does.
 */
function startWarm(ctx: EngineContext, state: State, source: ReplaySource, entryStep: number): void {
  const upTo = source.steps[entryStep].aiWindowDecisionsAt;
  const sd = ctx.windowDecider;
  if (!(sd instanceof ScriptedWindowDecider) || upTo === undefined) {
    startPhase(ctx, state);
    return;
  }
  const strict = sd.decide;
  sd.decide = (w, offers, st) => {
    while (sd.next < upTo && !(sd.decisions[sd.next].window_id === w.window_id && Number(sd.decisions[sd.next].player) === w.player)) sd.next++;
    return strict.call(sd, w, offers, st);
  };
  try {
    startPhase(ctx, state);
  } finally {
    sd.decide = strict;
  }
  if (sd.next < upTo) sd.next = upTo;
}

/**
 * Replay every segment of `phase` (a GameStateData.Phase int) through the
 * engine, each from Godot's own state at its entry. One report per segment, in
 * game order.
 */
export function replaySegments(source: ReplaySource, phase: number, opts: SegmentOptions = {}): SegmentReport[] {
  return replayPhaseSegments(source, [phase], opts).get(phase) ?? [];
}

/**
 * The leaving phase's members (phase_state), which Godot's snapshot does not carry: re-enter
 * that phase from Godot's state after its entry step `L` (`afterL`, as Godot does for a save
 * loaded mid-phase), check that hash point and the RNG counter, then replay its recorded actions
 * through `prevStep` (the step before the next phase's entry). `phaseState`: the rebuilt
 * phase_state (a copy, as it was at prevStep's hash point), or null with the `stop` that
 * prevented it. Shared by the segment replay (SegmentReport.leavingLocal) and the sim's Godot
 * roots (@w40k/sim godot.ts). (One function: Y3 + Z4 0fbf194ff.)
 */
export function rebuildLeavingPhaseState(source: ReplaySource, L: number, prevStep: number, afterL: State, opts: SegmentOptions = {}): { phaseState: unknown | null; stop: ReplayStop | null } {
  const steps = source.steps;
  const fromPhase = Number(steps[L].phase);
  const warm = cloneValue(afterL);
  // startPhase runs only the leaving phase's entry, not the exit before it: the windows Godot
  // answered in that exit (e.g. command_phase_main as COMMAND ended) are skipped, as for a
  // segment entered from a phase with no handler (entryDecisionCursor).
  const lEntry0: SegmentEntry = { enterStep: L, prevStep: L - 1, fromPhase: Number(steps[L - 1]?.phase ?? -1), rngCounter: steps[L - 1]?.rngCounterAfter, aiWindowDecisionCursor: decisionCursor(source, L - 1) };
  let lEntry: SegmentEntry = { ...lEntry0, aiWindowDecisionCursor: entryDecisionCursor(source, lEntry0, fromPhase, false) };
  // Exporter 2.1.0 (Y6 8accde0d): the action that completed the phase before is recorded after this
  // entry step, but Godot ran it (and its draws, e.g. a Heroic Intervention's charge roll) before the
  // entry. Its draws are not recorded apart from the entry's, so the entry starts at Godot's counter
  // after the entry step minus the draws the engine's entry makes (counted on a copy, with the same
  // re-entry as below); the entry hash point then checks what those draws produced.
  const first0 = steps[L + 1];
  const leading0 = source.recordsPhaseCompletions === true && first0?.kind === 'action' && first0.phaseCompleting === true && first0.processedInPhase !== fromPhase;
  if (leading0 && steps[L].rngCounterAfter !== undefined && lEntry.rngCounter !== undefined) {
    const probe = (opts.ctxFor ?? segmentContext)(source, lEntry);
    if (probe.seeds.testMode) {
      const c0 = probe.seeds.counter;
      try {
        startWarm(probe, cloneValue(afterL), source, L);
        lEntry = { ...lEntry, rngCounter: Number(steps[L].rngCounterAfter) - (probe.seeds.counter - c0) };
      } catch {
        // an entry the engine cannot run is reported by the real run below
      }
    }
  }
  const wctx = (opts.ctxFor ?? segmentContext)(source, lEntry);
  const wrep = newReport(source, 'engine');
  let cutLocal: State['phase_state'] | null = null;
  try {
    startWarm(wctx, warm, source, L);
    opts.atHashPoint?.(warm, steps[L]);
    const counterOk = steps[L].rngCounterAfter === undefined || !wctx.seeds.testMode || wctx.seeds.counter === steps[L].rngCounterAfter;
    if (stateHash(warm) !== steps[L].hashAfter || !counterOk) {
      wrep.status = 'stopped';
      wrep.stop = { index: -1, step: L, actionType: null, phase: fromPhase, phaseName: phaseName(fromPhase) ?? String(fromPhase), reason: 'hash_mismatch', detail: `re-entering ${phaseName(fromPhase)} from Godot's state after its entry: ${counterOk ? 'state hash differs' : `RNG counter ${wctx.seeds.counter}, Godot ${steps[L].rngCounterAfter}`}` };
    } else if (L + 1 <= prevStep) {
      // The members as they were at prevStep's hash point (action_taken): Godot's snapshot is cut
      // there too, and the segment entry re-runs the part of that action after its hash point
      // (afterRecordedAction, e.g. the Shooting kill scan) from Godot's state; taking them after
      // that part would see its writes twice (a kill already in _kill_reported_units).
      const atHash = opts.atHashPoint;
      const warmOpts: ReplayOptions = {
        beforeAction: opts.beforeAction,
        checkExtendedHash: opts.checkExtendedHash,
        atHashPoint: (s: State, st: ReplayStep) => {
          atHash?.(s, st);
          if (st.step === prevStep) cutLocal = cloneValue(s.phase_state ?? null);
        },
      };
      // Exporter 2.1.0: the action that completed the phase before it is recorded after its
      // entry step (it belongs to that phase): applied from the recording, as on a 'start' entry.
      const first = steps[L + 1];
      const leadingCompletion = source.recordsPhaseCompletions === true && first?.kind === 'action' && first.phaseCompleting === true && first.processedInPhase !== fromPhase;
      drive({ source, ctx: wctx, mode: 'engine', playback: null, opts: warmOpts, report: wrep, state: warm, start: L + 1, end: prevStep, entry: 'start', entryCompletionPending: leadingCompletion });
    }
  } catch (err) {
    wrep.status = 'stopped';
    wrep.stop = { index: -1, step: L, actionType: null, phase: fromPhase, phaseName: phaseName(fromPhase) ?? String(fromPhase), reason: 'unported_rule', detail: String((err as Error).message ?? err) };
  }
  const local = cutLocal ?? warm.phase_state;
  if (wrep.status === 'complete' && Number(warm.meta?.phase) === fromPhase && local) return { phaseState: cloneValue(local), stop: null };
  return { phaseState: null, stop: wrep.stop };
}

let registryMemo: EngineContext['registry'] | null = null;
/** The engine registry (only `get` is used: which phases have a handler). */
function ctx0(): { registry: EngineContext['registry'] } {
  registryMemo ??= engineRegistry();
  return { registry: registryMemo };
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
  for (let k = 0; k < steps.length; k++) {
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
        const lr = rebuildLeavingPhaseState(source, L, prevStep, postL, opts);
        if (lr.phaseState !== null) {
          state.phase_state = lr.phaseState as State['phase_state'];
          rep.leavingLocal = 'rebuilt';
        } else rep.leavingLocalStop = lr.stop;
      }
    }
    const ctx = (opts.ctxFor ?? segmentContext)(source, entry);
    const report = newReport(source, 'engine');
    // The first phase of the game is entered with no phase running (startPhase), as replay() does.
    const entryKind = after || prevStep < 0 ? 'start' : 'complete';
    let segOpts: SegmentOptions = opts;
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
