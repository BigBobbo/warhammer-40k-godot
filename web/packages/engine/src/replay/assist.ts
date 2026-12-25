// Assisted engine replay: apply the writes Godot made OUTSIDE GameState's diff
// applier (the diff goldens' `residual`) at the hash point where Godot made
// them, so the engine can be checked past a step whose hidden write it cannot
// produce yet (a codex hook of Phase 3, e.g. OrkAbilities11e.on_phase_transition
// writing Waaagh! Effigy flags in place). Every applied write is listed in the
// result: an assisted run is a diagnostic, not parity.
//
// Token loadout stamping is excluded (godot-ui-effects.ts reproduces it).

import { applyChanges, applyStrictOps, cloneValue } from '../core/diff.ts';
import type { StrictOp } from '../core/diff.ts';
import type { State } from '../core/registry.ts';
import type { ReplaySource, ReplayStep } from './source.ts';

const LOADOUT_KEYS = new Set(['_loadout_version', '_loadout_checked', 'ranged_loadout', 'melee_loadout']);

export interface AssistLogEntry {
  step: number;
  kind: string;
  actionIndex?: number;
  phase: number;
  ops: StrictOp[];
}

export interface Assist {
  /** Apply the recorded hidden writes of `step` (call at its hash point). */
  apply(state: State, step: ReplayStep): void;
  log: AssistLogEntry[];
}

/**
 * Pair `target`'s steps with a diff-goldens source of the SAME game (same
 * initial hash, same step kinds, phases and hashes in order).
 */
export function residualAssist(target: ReplaySource, goldens: ReplaySource): Assist {
  if (target.initialHash !== goldens.initialHash) throw new Error('assist: the diff goldens are not the same game (initial hash differs)');
  const recorded = goldens.steps.filter((s) => s.kind !== 'tail');
  const byStep = new Map<number, StrictOp[]>();
  target.steps.forEach((s, i) => {
    const g = recorded[i];
    if (g === undefined) return;
    if (g.kind !== s.kind || g.phase !== s.phase || g.hashAfter !== s.hashAfter) throw new Error(`assist: step ${i} does not match the diff goldens`);
    const ops = (g.residual ?? []).filter((op) => !LOADOUT_KEYS.has(String(op.segs[op.segs.length - 1])));
    if (ops.length > 0) byStep.set(s.step, ops);
  });
  const log: AssistLogEntry[] = [];
  return {
    log,
    apply(state, step) {
      const ops = byStep.get(step.step);
      if (ops === undefined) return;
      byStep.delete(step.step);
      applyStrictOps(state, ops);
      log.push({ step: step.step, kind: step.kind, actionIndex: step.actionIndex, phase: step.phase, ops });
    },
  };
}

// ---------------------------------------------------------------------------
// Recorded-path assist (bundle v2): take named state paths from Godot's
// recording at every hash point, so a run can be checked past a gap that
// belongs to another checklist item (e.g. MissionManager.check_all_objectives
// writing mission_manager.objective_control_state at a phase change) and show
// whether anything ELSE differs. Godot's state at each hash point is rebuilt
// by applying the bundle's recorded batches in order. A diagnostic, not parity:
// every path that had to be copied is logged with the step.


export interface RecordedPathAssist {
  apply(state: State, step: ReplayStep): void;
  /** Steps where a copied path differed from the engine's value. */
  log: Array<{ step: number; kind: string; actionIndex?: number; phase: number; paths: string[] }>;
}

export function recordedPathAssist(source: ReplaySource, paths: readonly string[]): RecordedPathAssist {
  if (!source.hasRecordedDiffs) throw new Error('assist-recorded: the source has no recorded diffs (bundle v2 needed)');
  const segs = paths.map((p) => p.split('.').filter((s) => s !== ''));
  const ref = cloneValue(source.initialState) as State;
  let next = 0;
  const log: RecordedPathAssist['log'] = [];
  return {
    log,
    apply(state, step) {
      while (next <= step.step && next < source.steps.length) {
        for (const b of source.steps[next].batches ?? []) applyChanges(ref, b.changes);
        next++;
      }
      const changed: string[] = [];
      segs.forEach((sg, i) => {
        let a: any = state;
        let r: any = ref;
        for (const k of sg.slice(0, -1)) {
          r = r?.[k];
          if (a[k] === undefined || a[k] === null || typeof a[k] !== 'object') a[k] = {};
          a = a[k];
        }
        const last = sg[sg.length - 1];
        const want = r?.[last];
        if (JSON.stringify(a[last]) === JSON.stringify(want)) return;
        if (want === undefined) delete a[last];
        else a[last] = cloneValue(want);
        changed.push(paths[i]);
      });
      if (changed.length > 0) log.push({ step: step.step, kind: step.kind, actionIndex: step.actionIndex, phase: step.phase, paths: changed });
    },
  };
}
