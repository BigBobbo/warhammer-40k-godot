// Assisted engine replay: apply the writes Godot made OUTSIDE GameState's diff
// applier (the diff goldens' `residual`) at the hash point where Godot made
// them, so the engine can be checked past a step whose hidden write it cannot
// produce yet (a codex hook of Phase 3, e.g. OrkAbilities11e.on_phase_transition
// writing Waaagh! Effigy flags in place). Every applied write is listed in the
// result: an assisted run is a diagnostic, not parity.
//
// Token loadout stamping is excluded (godot-ui-effects.ts reproduces it).

import { applyStrictOps } from '../core/diff.ts';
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
