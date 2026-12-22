// Luck vs decisions on GODOT recordings (Node only: the replay module reads
// data with node:fs). A recorded turn is rebuilt from Godot's own recorded
// writes (bundle v2 diffs, hash-checked), and its "its dice" option replays
// the recorded actions with Godot's counter-scheme dice (Choice.diceCounter:
// the recording's test seed and its RNG counter at that point), entering the
// phase as Godot did (completeCurrentPhase). Where the engine's ported phases
// match Godot, this reproduces Godot's hashes action by action
// (test/godot-turn.test.ts). The fresh-dice and alternative options use the
// sim's keyed dice, so the comparison is the same as for sim recordings.

import { applyStateChanges, applyStrictOps, cloneValue, dispatch, startPhase } from '@w40k/engine/core';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { phaseName } from '@w40k/engine/state';
import { applyTokenLoadoutStamping, completeCurrentPhase, inferUnrecordedCompletion, segmentContext, stateHash } from '@w40k/engine/replay';
import type { ReplaySource, ReplayStep } from '@w40k/engine/replay';
import type { Choice } from './run.ts';
import type { Scenario } from './scenario.ts';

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
}

function applyRecorded(state: State, step: ReplayStep): number {
  let dropped = 0;
  for (const b of step.batches ?? []) dropped += applyStateChanges(state, b.changes);
  if (step.residual && step.residual.length > 0) applyStrictOps(state, step.residual);
  return dropped;
}

/** Rebuild Godot's state before the phase entry at `point` and collect the recorded actions after it. */
export function godotRootAt(source: ReplaySource, point: GodotPoint, until: 'phase' | 'turn' = 'turn'): GodotRoot {
  if (!source.hasRecordedDiffs) throw new Error(`${source.label}: needs recorded diffs (bundle v2) to rebuild Godot's state`);
  if (!source.rng) throw new Error(`${source.label}: not a test-seed recording (no RNG counter)`);
  const steps = source.steps;
  const e = point.enterStep;
  const state = cloneValue(source.initialState);
  for (let k = 0; k < e; k++) {
    const dropped = applyRecorded(state, steps[k]);
    if (dropped > 0) throw new Error(`${source.label}: step ${k}: ${dropped} recorded change(s) did not apply`);
  }
  const expect = e === 0 ? source.initialHash : steps[e - 1].hashAfter;
  if (steps[e - 1]?.kind !== 'tail' && stateHash(state) !== expect) throw new Error(`${source.label}: rebuilt state before step ${e} does not hash like Godot`);
  const counter = e === 0 ? source.rng.counter : steps[e - 1].rngCounterAfter;
  if (counter === undefined) throw new Error(`${source.label}: no RNG counter recorded before step ${e}`);
  const actionSteps: ReplayStep[] = [];
  for (let k = e + 1; k < steps.length; k++) {
    const st = steps[k];
    if (st.kind === 'phase' && (until === 'phase' || st.phase === point.phase || (until === 'turn' && st.phase === 6 /* COMMAND */))) break;
    if (st.kind === 'action' && st.action) actionSteps.push(st);
  }
  return {
    point,
    state,
    dice: { testModeSeed: source.rng.testModeSeed, counter },
    windowCursor: steps[e].aiWindowDecisionsAt ?? (e > 0 ? steps[e - 1].aiWindowDecisionsAt : undefined) ?? 0,
    actions: actionSteps.map((s) => cloneValue(s.action!)),
    actionSteps,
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
    // Enter the phase as the replayer does: the phase-ending action Godot sent but never recorded
    // (END_COMMAND, ...: inferUnrecordedCompletion), else the bare completion.
    start(ctx, state, observer) {
      const o = observer ? { observer } : {};
      if (root.point.enterStep === 0) {
        startPhase(ctx, state, o);
        return;
      }
      const unrecorded = inferUnrecordedCompletion(ctx, state, source.steps[root.point.enterStep]);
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
