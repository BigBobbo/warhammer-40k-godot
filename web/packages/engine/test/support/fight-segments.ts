// Chained CHARGE -> FIGHT segment replay for the FIGHT oracle
// (test/replay-fight-segments.test.ts). The per-segment FIGHT oracle itself
// runs with segments.ts' default context; this helper follows each FIGHT
// segment from the entry of the CHARGE segment before it.
import { applyStateChanges, applyStrictOps, cloneValue } from '../../src/core/diff.ts';
import type { State } from '../../src/core/registry.ts';
import { Phase } from '../../src/state/schema.ts';
import type { ReplaySource, ReplayStep } from '../../src/replay/source.ts';
import { phaseSegments, segmentContext } from '../../src/replay/segments.ts';
import type { SegmentEntry, SegmentOptions } from '../../src/replay/segments.ts';
import { drive, newReport } from '../../src/replay/replayer.ts';
import type { ReplayStop } from '../../src/replay/replayer.ts';

// ---------------------------------------------------------------------------
// Chained CHARGE -> FIGHT replay (no Heroic Intervention assist): each FIGHT
// segment is followed from the entry of the CHARGE segment before it, so the
// CHARGE handler (Y5) replays the charge phase and infers its unrecorded
// completing action from its own phase_state. CHARGE is entered from the
// unported SHOOTING phase: at the CHARGE entry hash point the entry step's
// recorded writes are copied (as segments.ts assistUnportedEntry does).

export interface ChainedFightReport {
  label: string;
  segment: number;
  chargeEnterStep: number;
  fightEnterStep: number;
  fightExitStep: number | null;
  /** Every hash point from the CHARGE entry through the FIGHT exit step matched (the exit stops at the unported SCORING). */
  exact: boolean;
  stop: ReplayStop | null;
}

function getPath(o: unknown, path: string): unknown {
  let v: any = o;
  for (const k of path.split('.')) v = v === null || v === undefined ? undefined : v[k];
  return v;
}

function putPath(o: any, path: string, v: unknown): void {
  const ks = path.split('.');
  let t = o;
  for (const k of ks.slice(0, -1)) {
    if (t[k] === null || typeof t[k] !== 'object') t[k] = {};
    t = t[k];
  }
  if (v === undefined) delete t[ks[ks.length - 1]];
  else t[ks[ks.length - 1]] = v;
}

export function chainedFightSegments(source: ReplaySource, opts: Pick<SegmentOptions, 'beforeAction' | 'checkExtendedHash'> = {}): ChainedFightReport[] {
  const steps = source.steps;
  const charges = phaseSegments(source, Phase.CHARGE);
  const out: ChainedFightReport[] = [];
  for (const [i, fs] of phaseSegments(source, Phase.FIGHT).entries()) {
    const cs = charges.find((c) => c.exitStep === fs.enterStep);
    if (cs === undefined) throw new Error(`${source.label} FIGHT#${i}: not entered from CHARGE`);
    const godot = cloneValue(source.initialState) as State;
    for (let k = 0; k < cs.enterStep; k++) {
      for (const b of steps[k].batches ?? []) applyStateChanges(godot, b.changes);
      if (steps[k].residual && steps[k].residual!.length > 0) applyStrictOps(godot, steps[k].residual!);
    }
    const prev = cs.enterStep - 1;
    const entry: SegmentEntry = {
      enterStep: cs.enterStep,
      prevStep: prev,
      fromPhase: Number(godot.meta.phase),
      rngCounter: steps[prev].rngCounterAfter,
      aiWindowDecisionCursor: source.aiWindowDecisions === undefined ? undefined : steps[prev].aiWindowDecisionsAt,
    };
    const ctx = segmentContext(source, entry);
    const afterEntry = cloneValue(godot);
    const es = steps[cs.enterStep];
    for (const b of es.batches ?? []) applyStateChanges(afterEntry, b.changes);
    if (es.residual && es.residual.length > 0) applyStrictOps(afterEntry, es.residual);
    const paths = [...new Set((es.batches ?? []).flatMap((b) => b.changes.map((c) => String(c.path))))];
    const report = newReport(source, 'engine');
    drive({
      source,
      ctx,
      mode: 'engine',
      playback: null,
      opts: {
        ...opts,
        atHashPoint: (s: State, st: ReplayStep) => {
          if (st.step === cs.enterStep) for (const p of paths) putPath(s, p, cloneValue(getPath(afterEntry, p)));
        },
      },
      report,
      state: godot,
      start: cs.enterStep,
      end: fs.exitStep ?? steps.length - 1,
      entry: 'complete',
    });
    const st = report.stop;
    const exact = report.status === 'complete' || (st !== null && st.reason === 'no_handler' && st.step === fs.exitStep);
    out.push({ label: source.label, segment: i, chargeEnterStep: cs.enterStep, fightEnterStep: fs.enterStep, fightExitStep: fs.exitStep, exact, stop: exact ? null : st });
  }
  return out;
}
