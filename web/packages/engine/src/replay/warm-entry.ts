// Browser-safe warm entry into a recorded game (split out of segments.ts so a browser bundle — the
// board's live session — does not pull Node-only modules: node-data.ts reads src/data/generated with
// node:fs). No Node import anywhere in this module's graph (test/warm-entry.test.ts checks it).
//
// The leaving-phase rebuild (rebuildLeavingPhaseState) and warmEntryBeforeAction live here, with the
// recorded-step helpers and AI window-decision cursors they use; segments.ts re-exports them with its
// Node default context (segmentContext over nodeEngineData). Here the context comes from opts.ctxFor,
// or segmentContextFrom(opts.data, ...) over the caller's engine data tables (engineDataFromJson).

import { applyChanges, applyStrictOps, cloneValue } from '../core/diff.ts';
import type { EngineContext, State } from '../core/registry.ts';
import { SeedSource } from '../rng/seeds.ts';
import { sanitizeForJson } from '../state/serializer.ts';
import { EXTENDED_HASH_KEYS, HASH_META_EXCLUDE, EXTENDED_HASH_TS_ONLY } from '../state/hash.ts';
import { primeSecondaryRng } from '../missions/secondary/recover.ts';
import { phaseName } from '../state/schema.ts';
import { engineRegistry } from './registry.ts';
import { createEngineContext } from './context.ts';
import type { EngineData } from '../engine/context.ts';
import { drive, extendedStateHash, newReport, stateHash } from './replayer.ts';
import { startPhase } from '../core/pipeline.ts';
import { ScriptedWindowDecider } from '../engine/windows/decider.ts';
import type { ReplayOptions, ReplayStop } from './replayer.ts';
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

export interface SegmentOptions extends Pick<ReplayOptions, 'beforeAction' | 'uiEffectsAtHashPoint' | 'atHashPoint' | 'checkExtendedHash' | 'assistUnportedCompletion'> {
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
   * The context a segment runs with. Default: segmentContext (segments.ts: engineContextFor(source),
   * Node data tables) with a SeedSource at entry.rngCounter (test-seed recordings); in this browser-safe
   * module, segmentContextFrom(opts.data, ...). A custom one must do the same for the RNG counter.
   */
  ctxFor?: (source: ReplaySource, entry: SegmentEntry) => EngineContext;
  /** Browser hosts (warm-entry.ts without ctxFor): the engine data tables for segmentContextFrom (engineDataFromJson). */
  data?: EngineData;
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

/**
 * Apply one step's recorded writes (every batch, residual last). Returns how many changes did
 * not modify the state, except a plain `remove` of a key that is not there: Godot's
 * GameState._remove_property returns silently on it, so it is a no-op there too (the AI
 * reactive move, MovementPhase._ork11e_auto_reactive_move, removes move_cap_inches /
 * movement_active flags no BEGIN_* set; SM/SW batch g29, g32). Rebuilt states are still
 * checked against Godot's hashes where they are used.
 */
export function applyRecorded(state: State, step: ReplayStep): number {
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
export function recordedPaths(step: ReplayStep): string[] {
  const out: string[] = [];
  for (const b of step.batches ?? []) for (const c of b.changes) if (typeof c.path === 'string') out.push(c.path);
  for (const op of step.residual ?? []) out.push(op.segs.join('.'));
  return out;
}

export function valueAt(state: State, path: string): unknown {
  let cur: unknown = state;
  for (const seg of path.split('.')) {
    if (Array.isArray(cur)) cur = cur[Number(seg)];
    else if (cur !== null && typeof cur === 'object') cur = Object.prototype.hasOwnProperty.call(cur, seg) ? (cur as { [k: string]: unknown })[seg] : undefined;
    else return undefined;
  }
  return cur;
}

/** Set (or, for undefined, delete) the value at a dot path, creating dicts on the way. */
export function putValue(state: State, path: string, value: unknown): void {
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

export const same = (a: unknown, b: unknown): boolean => sameJson(sanitizeForJson(a), sanitizeForJson(b));

/** Drop wall-clock `timestamp` keys (outside the extended hash: state/hash.ts stripTimestamps). */
function noTimestamps(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(noTimestamps);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v as object).filter(([k]) => k !== 'timestamp').map(([k, x]) => [k, noTimestamps(x)]));
  return v;
}

/** Equal as the hashes see the path (usage_history timestamps are not hashed). */
export function sameHashed(path: string, a: unknown, b: unknown): boolean {
  if (path.startsWith('stratagem_manager.usage_history')) return same(noTimestamps(sanitizeForJson(a)), noTimestamps(sanitizeForJson(b)));
  return same(a, b);
}

/** Is a path inside what the hashes cover (stateHashView, plus extendedStateHashView when checked)? history / phase_log are not. */
export function hashedPath(path: string, extended: boolean): boolean {
  const [top, second] = path.split('.');
  if (top === 'meta') return second === undefined || !HASH_META_EXCLUDE.includes(second);
  if (extended && EXTENDED_HASH_TS_ONLY[top]?.includes(second)) return false; // TS-only keys are outside both hashes
  return top === 'units' || top === 'players' || top === 'factions' || (extended && EXTENDED_HASH_KEYS.includes(top));
}

/** Decisions recorded before a step's hash point (see source.ts aiWindowDecisionsAt). */
export function decisionCursor(source: ReplaySource, prevStep: number): number | undefined {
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

/** The entry step's recorded writes outside `meta` (the transition's own keys stay as recorded). */
function entryWritePaths(step: ReplayStep): string[] {
  return [...new Set(recordedPaths(step).filter((p) => !p.startsWith('meta.') && p !== 'meta'))];
}

/** Godot's state before step `L`, from the recorded writes (null when one does not apply). */
function stateBefore(source: ReplaySource, L: number): State | null {
  const st = cloneValue(source.initialState);
  for (let k = 0; k < L; k++) if (applyRecorded(st, source.steps[k]) > 0) return null;
  return st;
}

/** The outermost lists (by path) the entry step's writes go into, index by index. */
function entryArrayRoots(step: ReplayStep, beforeL: State, afterL: State): string[] {
  const roots = new Set<string>();
  for (const p of entryWritePaths(step)) {
    const segs = p.split('.');
    for (let k = 1; k < segs.length; k++) {
      const prefix = segs.slice(0, k).join('.');
      if (Array.isArray(valueAt(afterL, prefix)) || Array.isArray(valueAt(beforeL, prefix))) {
        roots.add(prefix);
        break;
      }
    }
  }
  return [...roots];
}

/** `afterL` with every entry-step write (entryWritePaths) put back to `beforeL`'s value. */
function revertEntryWrites(afterL: State, beforeL: State, step: ReplayStep): State {
  const out = cloneValue(afterL);
  // Deepest first: a parent's revert then puts its whole subtree back as it was.
  for (const p of entryWritePaths(step).sort((a, b) => b.split('.').length - a.split('.').length)) putValue(out, p, cloneValue(valueAt(beforeL, p)));
  return out;
}

/**
 * The leaving phase's members (phase_state), which Godot's snapshot does not carry: re-enter
 * that phase from Godot's state after its entry step `L` (`afterL`, as Godot does for a save
 * loaded mid-phase), check that hash point and the RNG counter, then replay its recorded actions
 * through `prevStep` (the step before the next phase's entry). `phaseState`: the rebuilt
 * phase_state (a copy), or null with the `stop` that prevented it. Shared by the segment
 * replay (SegmentReport.leavingLocal) and the sim's Godot roots (@w40k/sim godot.ts).
 */
export function rebuildLeavingPhaseState(source: ReplaySource, L: number, prevStep: number, afterL: State, opts: SegmentOptions = {}, beforeL?: State): { phaseState: unknown | null; stop: ReplayStop | null } {
  // First the way the leaving phase's own segment replays: enter it by completing the phase before
  // it from Godot's state before its entry step, with that segment's context (seed counter and AI
  // window decisions before the step). That runs what the post-entry state cannot: a 2.0.0
  // completion Godot never recorded (the Heroic Intervention move that ends the Charge phase,
  // inferred as the segment does), the draws made as the previous phase ends, and the entry's
  // windows answered once (Z3: g11 / g21 / g24 / g68). Otherwise the post-entry rebuild below.
  const viaCompletion = rebuildByCompletion(source, L, prevStep, beforeL ?? stateBefore(source, L), opts);
  if (viaCompletion !== null) return viaCompletion;
  return rebuildFromAfterEntry(source, L, prevStep, afterL, opts, beforeL);
}

/** rebuildLeavingPhaseState's first attempt (see there): null when it does not reach prevStep exactly. */
function rebuildByCompletion(source: ReplaySource, L: number, prevStep: number, beforeL: State | null, opts: SegmentOptions): { phaseState: unknown | null; stop: ReplayStop | null } | null {
  const steps = source.steps;
  if (beforeL === null || L < 1 || L + 1 > prevStep) return null;
  const fromPhase = Number(steps[L].phase);
  const entry: SegmentEntry = { enterStep: L, prevStep: L - 1, fromPhase: Number(beforeL.meta?.phase ?? steps[L - 1].phase), rngCounter: steps[L - 1].rngCounterAfter, aiWindowDecisionCursor: decisionCursor(source, L - 1) };
  const ctx = ctxOf(opts)(source, entry);
  const state = cloneValue(beforeL);
  const report = newReport(source, 'engine');
  let cut: State['phase_state'] | null = null;
  const atHash = opts.atHashPoint;
  const warmOpts: ReplayOptions = {
    beforeAction: opts.beforeAction,
    uiEffectsAtHashPoint: opts.uiEffectsAtHashPoint,
    checkExtendedHash: opts.checkExtendedHash,
    atHashPoint: (s: State, st: ReplayStep) => {
      atHash?.(s, st);
      if (st.step === prevStep) cut = cloneValue(s.phase_state ?? null);
    },
  };
  try {
    drive({ source, ctx, mode: 'engine', playback: null, opts: warmOpts, report, state, start: L, end: prevStep, entry: 'complete' });
  } catch {
    return null;
  }
  if (report.status !== 'complete' || cut === null || Number(state.meta?.phase) !== fromPhase) return null;
  return { phaseState: cloneValue(cut), stop: null };
}

function rebuildFromAfterEntry(source: ReplaySource, L: number, prevStep: number, afterL: State, opts: SegmentOptions, beforeL?: State): { phaseState: unknown | null; stop: ReplayStop | null } {
  const steps = source.steps;
  const fromPhase = Number(steps[L].phase);
  // startPhase runs only the leaving phase's entry, not the exit before it: the windows Godot
  // answered in that exit (e.g. command_phase_main as COMMAND ended) are skipped, as for a
  // segment entered from a phase with no handler (entryDecisionCursor; Y3 594da59a).
  const lEntry0: SegmentEntry = { enterStep: L, prevStep: L - 1, fromPhase: Number(steps[L - 1]?.phase ?? -1), rngCounter: steps[L - 1]?.rngCounterAfter, aiWindowDecisionCursor: decisionCursor(source, L - 1) };
  let lEntry: SegmentEntry = { ...lEntry0, aiWindowDecisionCursor: entryDecisionCursor(source, lEntry0, fromPhase, false) };
  // Exporter 2.1.0: the action that completed the phase before it is recorded after its entry
  // step (it belongs to that phase): applied from the recording, as on a 'start' entry.
  const first = steps[L + 1];
  const leadingCompletion = source.recordsPhaseCompletions === true && first?.kind === 'action' && first.phaseCompleting === true && first.processedInPhase !== fromPhase;
  // ...but Godot ran it (and its draws, e.g. a Heroic Intervention's charge roll) before the
  // entry. Its draws are not recorded apart from the entry's, so the entry starts at Godot's
  // counter after the entry step minus the draws the engine's entry makes (counted on a copy);
  // the entry hash point then checks what those draws produced (Y6 8accde0d).
  // afterL already holds Godot's answers to the entry's own windows (a Ka'tah picked at
  // fight_phase_start: cus11e_katah_kaptaris=true, cus11e_readied=false), so an entry re-run on it
  // offers another set (the unit picked is no longer readied) and the recorded decision no longer
  // fits (Z3, g28 step 713 / g44 step 497). Every write of the entry step the engine's own entry
  // makes again is reverted to Godot's state before the step; the step's other writes (the core's
  // transition and phase-scoped clear, a leading completion's CP spend, which 2.1.0 records in
  // the same net batch) stay as recorded. Which is which: the entry is run once on a copy with
  // every write reverted, and a write it reproduces is left for it to make.
  const pre = beforeL ?? stateBefore(source, L);
  const base = pre === null ? cloneValue(afterL) : revertEntryWrites(afterL, pre, steps[L]);
  const probeEntry = (st: State): { counter: number; state: State } | null => {
    const probe = ctxOf(opts)(source, lEntry);
    const c0 = probe.seeds.counter;
    try {
      startWarm(probe, st, source, L);
      return { counter: probe.seeds.counter - c0, state: st };
    } catch {
      return null; // an entry the engine cannot run is reported by the real run below
    }
  };
  if (leadingCompletion && steps[L].rngCounterAfter !== undefined && lEntry.rngCounter !== undefined && ctxOf(opts)(source, lEntry).seeds.testMode) {
    const p = probeEntry(cloneValue(base));
    if (p !== null) lEntry = { ...lEntry, rngCounter: Number(steps[L].rngCounterAfter) - p.counter };
  }
  const warm = base;
  if (pre !== null) {
    const p = probeEntry(cloneValue(base));
    // Without a probe (the entry throws) the reverted writes are restored: the real run reports it.
    for (const path of entryWritePaths(steps[L])) if (p === null || !sameHashed(path, valueAt(p.state, path), valueAt(afterL, path))) putValue(warm, path, cloneValue(valueAt(afterL, path)));
    // A list the step both shortened and the entry appended to is recorded index by index (a net
    // diff): g68 step 478, stratagem_manager.active_effects — the CHARGE Command Re-roll expired
    // at the transition, then FIGHT's entry window added SHIELD OF HONOUR at [0]. Restoring the
    // recorded leaves would leave the entry to append its element a second time: the list starts
    // as recorded minus what the entry appends (Z3).
    if (p !== null) for (const root of entryArrayRoots(steps[L], pre, afterL)) {
      const b = valueAt(pre, root);
      const a = valueAt(afterL, root);
      const e = valueAt(p.state, root);
      if (!Array.isArray(a) || !Array.isArray(b) || !Array.isArray(e) || sameHashed(root, e, a) || e.length <= b.length) continue;
      if (!b.every((x, i) => sameHashed(root, x, e[i]))) continue;
      const added = e.slice(b.length);
      const keep = a.length - added.length;
      if (keep < 0 || !added.every((x, i) => sameHashed(root, x, a[keep + i]))) continue;
      putValue(warm, root, cloneValue(a.slice(0, keep)));
    }
  }
  const wctx = ctxOf(opts)(source, lEntry);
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
        uiEffectsAtHashPoint: opts.uiEffectsAtHashPoint,
        checkExtendedHash: opts.checkExtendedHash,
        atHashPoint: (s: State, st: ReplayStep) => {
          atHash?.(s, st);
          if (st.step === prevStep) cutLocal = cloneValue(s.phase_state ?? null);
        },
      };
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

/** warmEntryBeforeAction's result: the engine's way into a recorded game just before one action. */
export interface WarmEntry {
  /** Godot's state before the action (its recorded writes, hash-checked) with the running phase's members (phase_state, incl. the pending stratagem-window stack) rebuilt. */
  state: State;
  /** The context to continue with: the recorded RNG counter and AI window-decision cursor before the action. */
  ctx: EngineContext;
  /**
   * Where to continue in source.steps: the action's step, or (exporter 2.1.0) for an action that
   * completed its phase, recorded after the phase step(s) its completion entered, the first of those
   * phase steps: Godot ran the action before them, so the state is the one before them.
   */
  step: number;
  /** step is such a phase step (continue with drive(..., start: step, entry: 'complete'): it dispatches the recorded completion first). */
  completionPending: boolean;
  entry: SegmentEntry;
  /** Whether `state` hashes like Godot's state before the action (both hashes the source records). */
  hashOk: boolean;
  /** Why the phase members could not be rebuilt (state.phase_state is then Godot's: none), else null. */
  stop: ReplayStop | null;
}

/**
 * Enter a recorded game warm, mid-phase, before action `actionIndex` (0-based over the action
 * steps), the way a segment entry does (rebuildLeavingPhaseState: the running phase re-entered from
 * Godot's state at its entry step, its windows answered once from the recording, its actions up to
 * here replayed), so that the windows Godot already answered are not offered again. For hosts that
 * open a recorded game at an action (the board's live session) and for tests.
 */
export function warmEntryBeforeAction(source: ReplaySource, actionIndex: number, opts: SegmentOptions = {}): WarmEntry {
  const steps = source.steps;
  let s = -1;
  for (let i = 0, n = 0; i < steps.length; i++) {
    if (steps[i].kind !== 'action') continue;
    if (n === actionIndex) {
      s = i;
      break;
    }
    n++;
  }
  if (s < 0) throw new Error(`${source.label}: no action ${actionIndex}`);
  let completionPending = false;
  if (steps[s].phaseCompleting === true && steps[s].processedInPhase !== Number(steps[s].phase)) {
    let p = s - 1;
    while (p >= 0 && steps[p].kind === 'phase') p--;
    if (p + 1 < s) {
      s = p + 1;
      completionPending = true;
    }
  }
  let L = s - 1;
  while (L >= 0 && steps[L].kind !== 'phase') L--;
  const godot = cloneValue(source.initialState);
  let beforeL: State | undefined;
  let afterL: State | undefined;
  for (let i = 0; i < s; i++) {
    if (i === L) beforeL = cloneValue(godot);
    if (applyRecorded(godot, steps[i]) > 0) throw new Error(`${source.label}: step ${i}: recorded change(s) did not apply`);
    if (i === L) afterL = cloneValue(godot);
  }
  const prev = s > 0 ? steps[s - 1] : undefined;
  const ext = opts.checkExtendedHash ?? true;
  const hashOk = prev === undefined || prev.kind === 'tail' || ((prev.hashAfter === undefined || stateHash(godot) === prev.hashAfter) && (!ext || prev.extendedHashAfter === undefined || extendedStateHash(godot) === prev.extendedHashAfter));
  const fromPhase = Number(godot.meta?.phase);
  const entry: SegmentEntry = { enterStep: s, prevStep: s - 1, fromPhase, rngCounter: prev === undefined ? source.rng?.counter : prev.rngCounterAfter, aiWindowDecisionCursor: decisionCursor(source, s - 1) };
  let stop: ReplayStop | null = null;
  if (L >= 1 && afterL !== undefined && Number(steps[L].phase) === fromPhase && ctx0().registry.get(fromPhase) !== undefined && (godot.phase_state === undefined || godot.phase_state === null)) {
    const r = rebuildLeavingPhaseState(source, L, s - 1, afterL, opts, beforeL);
    if (r.phaseState !== null) godot.phase_state = r.phaseState as State['phase_state'];
    else stop = r.stop;
  }
  return { state: godot, ctx: ctxOf(opts)(source, entry), step: s, completionPending, entry, hashOk, stop };
}

let registryMemo: EngineContext['registry'] | null = null;
/** The engine registry (only `get` is used: which phases have a handler). */
export function ctx0(): { registry: EngineContext['registry'] } {
  registryMemo ??= engineRegistry();
  return { registry: registryMemo };
}


/**
 * The segment context over the caller's engine data tables (browser-safe segmentContext): a fresh
 * context at the entry's RNG counter, with the recorded AI window decisions from the entry's cursor
 * and the secondary-deck RNG primed where the recording had it.
 */
export function segmentContextFrom(data: EngineData, source: ReplaySource, entry: SegmentEntry, parts: Partial<Parameters<typeof createEngineContext>[2]> = {}): EngineContext {
  const seeds = source.rng ? new SeedSource({ testModeSeed: source.rng.testModeSeed, counter: entry.rngCounter ?? source.rng.counter }) : new SeedSource();
  const phase = Number(source.steps[entry.enterStep].phase);
  const leaving = engineRegistry().get(entry.fromPhase) !== undefined;
  const ctx = createEngineContext(data, source, { seeds, ...parts }, { windowDecisionCursor: entryDecisionCursor(source, entry, phase, leaving) ?? 0 });
  // Godot never saves the secondary deck RNG: continue its stream from where the recording had it (bench: deck seed = test seed).
  if (source.rng && source.hasRecordedDiffs) primeSecondaryRng(ctx, source, entry.enterStep, source.rng.testModeSeed);
  return ctx;
}

/** The context factory of these options: ctxFor, else segmentContextFrom over opts.data. */
function ctxOf(opts: SegmentOptions): (source: ReplaySource, entry: SegmentEntry) => EngineContext {
  if (opts.ctxFor) return opts.ctxFor;
  const data = opts.data;
  if (data === undefined) throw new Error('warm-entry: pass opts.ctxFor or opts.data (the engine data tables; segments.ts supplies the Node ones)');
  return (source, entry) => segmentContextFrom(data, source, entry);
}
