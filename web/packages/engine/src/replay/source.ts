// Replay sources: the recorded Godot games the replayer steps through,
// normalized into one shape (ReplaySource) whatever file they came from.
//
//   * "w40k-replay-bundle" v1 (40k/tools/parity/export_replay_bundle.gd):
//     initial snapshot, actions with state_hash_after, phase_events with the
//     hash at each phase change. No diffs.
//   * "w40k-replay-bundle" v2 (session A, in progress): v1 plus recorded diffs
//     per action and per phase transition. The field names are not final;
//     fromBundle() accepts the provisional shape documented on BundleV2Action
//     and BundleV2PhaseEvent and must be aligned with the exporter when it lands.
//   * "w40k-diff-goldens" v1 (40k/tools/parity/export_diff_goldens.gd): every
//     batch Godot applied, per action / phase change, plus residual writes.
//
// Steps are in game order: phase steps that happen after action i come right
// after it (a bundle's phase_events with after_action_index == i).

import { restoreComplexTypes } from '../state/serializer.ts';
import type { Change, StrictOp } from '../core/diff.ts';
import type { Action, State } from '../core/registry.ts';

/** One recorded GameState write: a GameState.apply_state_changes call, or a direct setter as an equivalent diff. */
export interface RecordedBatch {
  /** apply_state_changes | set_phase | set_active_player | advance_turn | advance_battle_round | (unknown) */
  src: string;
  changes: Change[];
}

export interface ReplayStep {
  kind: 'action' | 'phase' | 'tail';
  /** Position in ReplaySource.steps. */
  step: number;
  /** For action steps: 0-based action index. */
  actionIndex?: number;
  action?: Action;
  /** meta.phase recorded with the step (bundle: phase the action was taken in; phase step: the phase entered). */
  phase: number;
  activePlayer?: number;
  battleRound?: number;
  /** State hash Godot recorded at the step's end (action: after action_taken; phase: after phase_changed). */
  hashAfter: number;
  /** Recorded writes (diff goldens, bundle v2); undefined for sources without diffs. */
  batches?: RecordedBatch[];
  /** Writes that bypassed GameState (diff goldens only). */
  residual?: StrictOp[];
  /** RulesEngine test-seed counter Godot recorded at the step's hash point (bundles; §6 N1). */
  rngCounterAfter?: number;
}

export interface ReplaySource {
  label: string;
  format: string;
  version: number;
  status?: string;
  initialState: State;
  initialHash: number;
  steps: ReplayStep[];
  /** True when every step carries its recorded batches (recorded mode can run). */
  hasRecordedDiffs: boolean;
  /** Final hash Godot recorded (after end-of-game diffs), if any. */
  finalHash?: number;
  /** RulesEngine.set_test_seed of the recorded game and the counter at its start (test-seed mode), if known. */
  rng?: { testModeSeed: number; counter: number };
}

type Obj = { [key: string]: any };

/** Provisional v2 action entry: v1 fields plus recorded writes. */
export interface BundleV2Action {
  index: number;
  action: Action;
  phase: number;
  state_hash_after: number;
  /** Either a flat change list (one batch) or batches {src, changes}. */
  diffs?: Change[] | RecordedBatch[];
  residual?: StrictOp[];
}

/** Provisional v2 phase event: v1 fields plus the transition's recorded writes. */
export interface BundleV2PhaseEvent {
  after_action_index: number;
  phase: number;
  state_hash: number;
  changes?: Change[] | RecordedBatch[];
  residual?: StrictOp[];
}

function toBatches(v: unknown): RecordedBatch[] | undefined {
  if (!Array.isArray(v)) return undefined;
  if (v.length > 0 && v.every((b) => b !== null && typeof b === 'object' && Array.isArray((b as Obj).changes))) {
    return (v as Obj[]).map((b) => ({ src: String(b.src ?? 'apply_state_changes'), changes: restoreComplexTypes(b.changes) as Change[] }));
  }
  return [{ src: 'apply_state_changes', changes: restoreComplexTypes(v) as Change[] }];
}

/** The test-seed mode of a bundle (seed.rng_mode "test_mode_seed"). */
function bundleRng(b: Obj): { testModeSeed: number; counter: number } | undefined {
  const sd = b.seed;
  if (sd === null || typeof sd !== 'object' || sd.rng_mode !== 'test_mode_seed') return undefined;
  return { testModeSeed: Number(sd.rules_engine_test_mode_seed), counter: Number(sd.initial_rng_test_counter ?? 0) };
}

/** A "w40k-replay-bundle" (v1, or the provisional v2). */
export function fromBundle(b: Obj, label = 'bundle'): ReplaySource {
  if (b.format !== 'w40k-replay-bundle') throw new Error(`${label}: not a replay bundle (format ${b.format})`);
  if (b.version !== 1 && b.version !== 2) throw new Error(`${label}: unsupported bundle version ${b.version}`);
  const events = (b.phase_events ?? []) as Obj[];
  const steps: ReplayStep[] = [];
  let withDiffs = b.version >= 2;
  const pushEvents = (after: number): void => {
    for (const e of events) {
      if (e.after_action_index !== after) continue;
      const batches = toBatches(e.changes ?? e.batches);
      if (batches === undefined && b.version >= 2) withDiffs = false;
      steps.push({
        kind: 'phase',
        step: steps.length,
        phase: Number(e.phase),
        activePlayer: e.active_player,
        battleRound: e.battle_round,
        hashAfter: Number(e.state_hash),
        batches,
        residual: e.residual,
        rngCounterAfter: e.rng_test_counter === undefined ? undefined : Number(e.rng_test_counter),
      });
    }
  };
  pushEvents(-1);
  (b.actions as Obj[]).forEach((a, i) => {
    const batches = toBatches(a.diffs ?? a.batches);
    if (batches === undefined && b.version >= 2) withDiffs = false;
    steps.push({
      kind: 'action',
      step: steps.length,
      actionIndex: i,
      action: restoreComplexTypes(a.action) as Action,
      phase: Number(a.phase),
      activePlayer: a.active_player,
      battleRound: a.battle_round,
      hashAfter: Number(a.state_hash_after),
      batches,
      residual: a.residual,
      rngCounterAfter: a.rng_test_counter_after === undefined ? undefined : Number(a.rng_test_counter_after),
    });
    pushEvents(i);
  });
  return {
    label,
    format: b.format,
    version: b.version,
    status: b.status,
    initialState: restoreComplexTypes(b.initial_snapshot) as State,
    initialHash: Number(b.initial_state_hash),
    steps,
    hasRecordedDiffs: withDiffs,
    finalHash: b.final_state_hash,
    rng: bundleRng(b),
  };
}

/** A "w40k-diff-goldens" file. */
export function fromDiffGoldens(d: Obj, label = 'diff-goldens'): ReplaySource {
  if (d.format !== 'w40k-diff-goldens') throw new Error(`${label}: not diff goldens (format ${d.format})`);
  const steps: ReplayStep[] = (d.steps as Obj[]).map((s, i) => ({
    kind: s.kind,
    step: i,
    actionIndex: s.action_index,
    action: s.action === undefined ? undefined : (restoreComplexTypes(s.action) as Action),
    phase: Number(s.kind === 'phase' ? s.to_phase : s.phase),
    activePlayer: s.active_player,
    battleRound: s.battle_round,
    hashAfter: Number(s.hash_after),
    batches: (s.batches as Obj[]).map((b) => ({ src: String(b.src), changes: restoreComplexTypes(b.changes) as Change[] })),
    residual: (s.residual as Obj[]).map((op) => (op.op === 'unset' ? { op: 'unset', segs: op.segs } : { op: 'put', segs: op.segs, value: restoreComplexTypes(op.value) })) as StrictOp[],
  }));
  const last = steps[steps.length - 1];
  return {
    label,
    format: d.format,
    version: d.version,
    status: d.status,
    initialState: restoreComplexTypes(d.initial_state) as State,
    initialHash: Number(d.initial_hash),
    steps,
    hasRecordedDiffs: true,
    finalHash: last?.hashAfter,
    // AIBenchmarkRunner seeds RulesEngine.set_test_seed(--bench-seed); the counter starts at 0 (as the bundles record).
    rng: typeof d.seed === 'number' && Array.isArray(d.bench_args) && d.bench_args.includes('--ai-benchmark') ? { testModeSeed: d.seed, counter: 0 } : undefined,
  };
}

/** Any supported file (already parsed). */
export function toReplaySource(data: Obj, label?: string): ReplaySource {
  if (data.format === 'w40k-replay-bundle') return fromBundle(data, label);
  if (data.format === 'w40k-diff-goldens') return fromDiffGoldens(data, label);
  throw new Error(`${label ?? 'input'}: unknown format ${String(data.format)}`);
}
