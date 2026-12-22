// Luck vs decisions on GODOT recordings (Node only: the replay module reads
// data with node:fs). A recorded turn is rebuilt from Godot's own recorded
// writes (bundle v2 diffs, hash-checked), and its "its dice" option replays
// the recorded actions with Godot's counter-scheme dice (Choice.diceCounter:
// the recording's test seed and its RNG counter at that point), entering the
// phase as Godot did (completeCurrentPhase). Where the engine's ported phases
// match Godot, this reproduces Godot's hashes action by action
// (test/godot-turn.test.ts). The fresh-dice and alternative options use the
// sim's keyed dice, so the comparison is the same as for sim recordings.

import { applyStateChanges, applyStrictOps, cloneValue, dispatch, startPhase, undo } from '@w40k/engine/core';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { phaseName } from '@w40k/engine/state';
import { applyTokenLoadoutStamping, completeCurrentPhase, engineRegistry, inferUnrecordedCompletion, rebuildLeavingPhaseState, segmentContext, stateHash } from '@w40k/engine/replay';
import type { ReplaySource, ReplayStep } from '@w40k/engine/replay';
import type { Choice } from './run.ts';
import type { Scenario } from './scenario.ts';
import type { KeyedSeedSource } from './seeds.ts';

export interface GodotPoint {
  /** steps[] index of the phase step (Godot entering the phase). */
  enterStep: number;
  phase: number;
  round: number;
  player: number;
  label: string;
}

/** The phase entries of a recording (default: the battle phases), in game order. */
export function godotPoints(source: ReplaySource, phases?: ReadonlySet<number>): GodotPoint[] {
  const out: GodotPoint[] = [];
  source.steps.forEach((s, k) => {
    if (s.kind !== 'phase' || (phases && !phases.has(s.phase))) return;
    const round = Number(s.battleRound ?? 0);
    const player = Number(s.activePlayer ?? 0);
    out.push({ enterStep: k, phase: s.phase, round, player, label: `R${round} · P${player} · ${phaseName(s.phase) ?? s.phase}` });
  });
  return out;
}

export interface GodotRoot {
  point: GodotPoint;
  /** Godot's state just before it entered the phase (recorded writes of every earlier step, hash-checked). */
  state: State;
  /** Godot's RulesEngine test seed and its counter at that point. */
  dice: { testModeSeed: number; counter: number };
  /** Index of the next recorded AI window decision at that point. */
  windowCursor: number;
  /** The recorded actions from the entry to the end of the phase ('phase') or of the turn ('turn': until the next COMMAND entry). */
  actions: Action[];
  /** Their steps (hashAfter: Godot's hash at action_taken). */
  actionSteps: ReplayStep[];
  /**
   * Exporter 2.1.0 (records_phase_completions): the recorded action(s) that completed the phase
   * before and so entered this one. Godot records them after the entry's phase step(s), but they
   * ran in the earlier phase: the scenario's start dispatches them (they are not actions of this
   * phase). Empty for older recordings (the entering action is inferred).
   */
  entrySteps: ReplayStep[];
}

/** The phase a recorded action ran in: exporter 2.1.0 records a phase-completing action after the phase step(s) it caused. */
function ranInPhase(step: ReplayStep): number {
  const s = step as ReplayStep & { phaseCompleting?: boolean; processedInPhase?: number };
  return s.kind === 'action' && s.phaseCompleting === true && s.processedInPhase !== undefined ? s.processedInPhase : s.phase;
}

function applyRecorded(state: State, step: ReplayStep): number {
  let dropped = 0;
  for (const b of step.batches ?? []) dropped += applyStateChanges(state, b.changes);
  if (step.residual && step.residual.length > 0) applyStrictOps(state, step.residual);
  return dropped;
}

let registryMemo: EngineContext['registry'] | null = null;
/** The engine's phase registry (only `get`: does the leaving phase have a handler). */
function leavingRegistry(): EngineContext['registry'] {
  registryMemo ??= engineRegistry();
  return registryMemo;
}

/**
 * The leaving phase's members (phase_state: not in Godot's snapshot) at the entry `e`, rebuilt as
 * the engine's segment replay does (segments.ts, SegmentReport.leavingLocal): re-enter the leaving
 * phase from Godot's state after ITS entry step, then dispatch its recorded actions up to the step
 * before `e`, with Godot's dice and AI window decisions, checking Godot's hash at every step. A
 * leading exporter-2.1.0 completion of the phase before it is applied from the recording. null
 * when there is no such phase, it has no handler, or anything differs from Godot (cold entry then).
 */
export function rebuildLeavingLocal(source: ReplaySource, e: number, ctxAt: (entry: { enterStep: number; prevStep: number; fromPhase: number; rngCounter?: number; aiWindowDecisionCursor: number }) => EngineContext): State['phase_state'] | null {
  const steps = source.steps;
  const prev = e - 1;
  // Diagnostics: W40K_SIM_DEBUG=1 logs why a rebuild falls back to a cold entry.
  const dbg = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.W40K_SIM_DEBUG ? (m: string) => console.log(`[sim godot] leaving-local @${e}: ${m}`) : () => {};
  let L = -1;
  for (let k = prev; k >= 0; k--) if (steps[k].kind === 'phase') { L = k; break; }
  if (L < 0 || L + 1 > prev) { dbg(`no leaving stretch (L=${L})`); return null; }
  const fromPhase = steps[L].phase;
  const state = cloneValue(source.initialState);
  // Godot's state after the leaving phase's entry step (re-entered as a save loaded mid-phase).
  for (let k = 0; k <= L; k++) if (applyRecorded(state, steps[k]) > 0) { dbg(`recorded step ${k} did not apply`); return null; }
  const ctx = ctxAt({ enterStep: L, prevStep: L - 1, fromPhase: Number(steps[L - 1]?.phase ?? -1), rngCounter: steps[L - 1]?.rngCounterAfter, aiWindowDecisionCursor: (L > 0 ? steps[L - 1].aiWindowDecisionsAt : 0) ?? 0 });
  if (ctx.registry.get(fromPhase) === undefined) { dbg(`no handler for phase ${fromPhase}`); return null; }
  try {
    startPhase(ctx, state);
    if (stateHash(state) !== steps[L].hashAfter) { dbg(`re-entering phase ${fromPhase} at step ${L}: hash differs`); return null; }
    for (let k = L + 1; k <= prev; k++) {
      const st = steps[k];
      if (st.kind !== 'action' || !st.action) { dbg(`step ${k} is not an action`); return null; }
      if (k === L + 1 && ranInPhase(st) !== fromPhase) {
        if (applyRecorded(state, st) > 0) { dbg(`leading completion ${k} did not apply`); return null; }
      } else {
        const r = dispatch(ctx, state, cloneValue(st.action));
        if (!r.success) { dbg(`step ${k} ${String(st.action.type)} refused: ${r.error ?? r.failure}`); return null; }
      }
      if (st.hashAfter !== undefined && stateHash(state) !== st.hashAfter) { dbg(`step ${k} ${String(st.action.type)}: hash differs`); return null; }
    }
  } catch (err) {
    dbg(`threw: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
  if (Number(state.meta?.phase) !== fromPhase) dbg(`left phase ${fromPhase} before the entry`);
  return Number(state.meta?.phase) === fromPhase && state.phase_state ? cloneValue(state.phase_state) : null;
}

/**
 * The engine's own leaving-phase rebuild when this tree has it (@w40k/engine/replay
 * rebuildLeavingPhaseState, Z4 0fbf194f: phase_state taken at the last hash point, the one
 * implementation the segment replay uses); null when it could not rebuild (then rebuildLeavingLocal).
 */
function sharedLeavingPhaseState(source: ReplaySource, e: number): State['phase_state'] | null {
  const steps = source.steps;
  let L = -1;
  for (let k = e - 1; k >= 0; k--) if (steps[k].kind === 'phase') { L = k; break; }
  if (L < 1 || L + 1 > e - 1) return null;
  const afterL = cloneValue(source.initialState);
  for (let k = 0; k <= L; k++) if (applyRecorded(afterL, steps[k]) > 0) return null;
  return (rebuildLeavingPhaseState(source, L, e - 1, afterL).phaseState ?? null) as State['phase_state'] | null;
}

/** Rebuild Godot's state before the phase entry at `point` and collect the recorded actions after it. */
export function godotRootAt(source: ReplaySource, point: GodotPoint, until: 'phase' | 'turn' = 'turn'): GodotRoot {
  if (!source.hasRecordedDiffs) throw new Error(`${source.label}: needs recorded diffs (bundle v2) to rebuild Godot's state`);
  if (!source.rng) throw new Error(`${source.label}: not a test-seed recording (no RNG counter)`);
  const steps = source.steps;
  const e = point.enterStep;
  const state = cloneValue(source.initialState);
  // The phase step that entered the phase this entry leaves, and Godot's state right after it.
  let L = e - 1;
  while (L >= 0 && steps[L].kind !== 'phase') L--;
  let afterL: State | null = null;
  for (let k = 0; k < e; k++) {
    const dropped = applyRecorded(state, steps[k]);
    if (dropped > 0) throw new Error(`${source.label}: step ${k}: ${dropped} recorded change(s) did not apply`);
    if (k === L) afterL = cloneValue(state);
  }
  const expect = e === 0 ? source.initialHash : steps[e - 1].hashAfter;
  if (steps[e - 1]?.kind !== 'tail' && stateHash(state) !== expect) throw new Error(`${source.label}: rebuilt state before step ${e} does not hash like Godot`);
  // As the engine's segment entry (rebuildLeavingPhaseState): the leaving phase's members
  // (phase_state) are not in Godot's snapshot; when the engine has that phase, they are rebuilt by
  // re-entering it from Godot's state after its entry and replaying its recorded actions, so its
  // completion sees what Godot's node had. Left as Godot's snapshot when that replay stops.
  const fromPhase = Number(state.meta?.phase);
  if (e > 0 && L >= 1 && afterL !== null && Number(steps[L].phase) === fromPhase && (state.phase_state === undefined || state.phase_state === null) && leavingRegistry().get(fromPhase) !== undefined) {
    const lr = rebuildLeavingPhaseState(source, L, e - 1, afterL);
    if (lr.phaseState !== null) state.phase_state = lr.phaseState as State['phase_state'];
  }
  const counter = e === 0 ? source.rng.counter : steps[e - 1].rngCounterAfter;
  if (counter === undefined) throw new Error(`${source.label}: no RNG counter recorded before step ${e}`);
  const actionSteps: ReplayStep[] = [];
  const entrySteps: ReplayStep[] = [];
  for (let k = e + 1; k < steps.length; k++) {
    const st = steps[k];
    if (st.kind === 'phase' && (until === 'phase' || st.phase === point.phase || (until === 'turn' && st.phase === 6 /* COMMAND */))) break;
    if (st.kind !== 'action' || !st.action) continue;
    // The completing action of the phase this entry left (recorded after the entry): part of the entry.
    if (actionSteps.length === 0 && ranInPhase(st) !== st.phase && ranInPhase(st) !== point.phase) entrySteps.push(st);
    else actionSteps.push(st);
  }
  return {
    point,
    state,
    dice: { testModeSeed: source.rng.testModeSeed, counter },
    // The cursor before the entry, as the engine's segments (decisionCursor): the entry's own step
    // already counts the window decisions the completing action made (recorded or inferred), and
    // segmentContext skips those of a leaving phase without a handler (entryDecisionCursor).
    windowCursor: (e > 0 ? steps[e - 1].aiWindowDecisionsAt : 0) ?? 0,
    actions: actionSteps.map((s) => cloneValue(s.action!)),
    actionSteps,
    entrySteps,
  };
}

/** The as-played options of a Godot turn: its own dice (Godot's counter scheme) and fresh dice. */
export function godotTurnChoices(root: GodotRoot, ids = { fresh: 'played', actual: 'played-dice' }): { fresh: Choice; actual: Choice } {
  const label = `${root.point.label} as played`;
  return {
    fresh: { id: ids.fresh, label: `${label}, fresh dice`, actions: root.actions },
    actual: { id: ids.actual, label: `${label}, its dice`, actions: root.actions, diceCounter: root.dice },
  };
}

export interface GodotScenarioOptions {
  id?: string;
  createPolicies?: Scenario['createPolicies'];
  drive?: Scenario['drive'];
  /** Godot's UI token-loadout stamping before every dispatch (the full replay's beforeAction). Default false, as segment replay. */
  stampLoadout?: boolean;
}

/**
 * The scenario for play-outs from a rebuilt Godot root: the replayer's engine
 * context (scripted AI window decisions from the recording, at the root's
 * cursor), entering the phase as Godot did. Run play-outs with startPhase: true.
 */
export function godotRecordingScenario(source: ReplaySource, root: GodotRoot, o: GodotScenarioOptions = {}): Scenario {
  let leaving: State['phase_state'] | null | undefined;
  const sc: Scenario = {
    id: o.id ?? `godot:${source.label}@${root.point.enterStep}`,
    // The engine's own segment context (window-decision cursor at the entry, the secondary deck's
    // never-saved RNG primed from the recording), with the sim's seeds.
    createContext: (seeds): EngineContext =>
      segmentContext(
        source,
        { enterStep: root.point.enterStep, prevStep: root.point.enterStep - 1, fromPhase: Number(root.state.meta?.phase), rngCounter: root.dice.counter, aiWindowDecisionCursor: root.windowCursor },
        { seeds },
      ),
    // Enter the phase as the replayer does: the recorded phase-completing action(s) (exporter
    // 2.1.0), else the phase-ending action Godot sent but never recorded (END_COMMAND, ...:
    // inferUnrecordedCompletion), else the bare completion.
    start(ctx, state, observer) {
      const o = observer ? { observer } : {};
      // A cold rebuild has no leaving-phase members: rebuild them once (as the engine's segments do).
      if (root.point.enterStep > 0 && (state.phase_state === undefined || state.phase_state === null)) {
        if (leaving === undefined) leaving = sharedLeavingPhaseState(source, root.point.enterStep) ?? rebuildLeavingLocal(source, root.point.enterStep, (entry) => segmentContext(source, entry));
        if (leaving !== null) state.phase_state = cloneValue(leaving);
      }
      if (root.point.enterStep === 0) {
        startPhase(ctx, state, o);
        return;
      }
      if (root.entrySteps.length > 0) {
        for (const st of root.entrySteps) {
          const r = dispatch(ctx, state, cloneValue(st.action!), o);
          if (r.success) continue;
          // As the replayer's segment entry: a cold rebuild lacks the leaving phase's in-memory
          // state some completions need (an open Rapid Ingress decision, a heroic intervention's
          // selection). When the engine refuses the recorded completion as invalid, the phase
          // completes and the action's recorded writes follow.
          if (r.failure !== 'invalid') throw new Error(`the recorded ${String(st.action!.type)} that entered ${root.point.label} was refused: ${r.error ?? r.failure}`);
          undo(state, r);
          if (Number(state.meta.phase) === ranInPhase(st)) completeCurrentPhase(ctx, state, o);
          const dropped = applyRecorded(state, st);
          if (dropped > 0) throw new Error(`${source.label}: the recorded ${String(st.action!.type)} that entered ${root.point.label}: ${dropped} recorded change(s) did not apply`);
        }
        // With Godot's dice scheme ("its dice"), continue from Godot's counter after the entry: the
        // fallback above does not replay the entering action's draws, and Godot's phase step can
        // draw too (counter 143 -> 144 entering cf_g01 R4 SHOOTING); otherwise every roll of the
        // phase is shifted. A no-op when the engine already drew exactly as Godot did.
        const last = root.entrySteps[root.entrySteps.length - 1];
        const seeds = ctx.seeds as unknown as Partial<KeyedSeedSource>;
        if (seeds.godotScheme === true && last.rngCounterAfter !== undefined) seeds.useGodotScheme!(root.dice.testModeSeed, last.rngCounterAfter);
        return;
      }
      // The step after the entry too, as the replayer passes it: some completions are shaped by
      // writes Godot made after the phase step (laterChanges, e.g. Charge's unrecorded AI Heroic
      // Intervention before FIGHT).
      const unrecorded = inferUnrecordedCompletion(ctx, state, source.steps[root.point.enterStep], source.steps[root.point.enterStep + 1]);
      if (unrecorded === null) {
        completeCurrentPhase(ctx, state, o);
        return;
      }
      const r = dispatch(ctx, state, unrecorded, o);
      if (!r.success) throw new Error(`the unrecorded ${unrecorded.type} that entered ${root.point.label} was refused: ${r.error ?? r.failure}`);
    },
  };
  if (o.stampLoadout ?? false) sc.beforeDispatch = (s) => void applyTokenLoadoutStamping(s);
  if (o.createPolicies) sc.createPolicies = o.createPolicies;
  if (o.drive) sc.drive = o.drive;
  if (!o.createPolicies && !o.drive) sc.createPolicies = () => ({});
  return sc;
}
