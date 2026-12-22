// Segment-replay context for the FIGHT oracle (test/replay-fight-segments.test.ts,
// scripts/diag-fight-segment.ts), plus the Heroic Intervention assist below
// (logged; CHARGE / AI driver work).
//
// Entry from Godot's snapshot: the rebuilt state has no phase_state.charge
// (Godot's snapshot never has phase locals), so the CHARGE handler's
// unrecordedCompletion cannot see what Godot's unrecorded completing action
// was (it reads heroic_intervention_* / awaiting_heroic_intervention from
// phase_state.charge and would send END_CHARGE, which re-offers Heroic
// Intervention). The segment ctx therefore enters FIGHT through the plain
// transition (CHARGE exit + FIGHT enter, PhaseManager._on_phase_completed);
// chainedFightSegments replays CHARGE first to use the real inference.
import { createContext } from '../../src/engine/context.ts';
import type { EngineContext, PhaseHandler } from '../../src/core/registry.ts';
import { PhaseRegistry } from '../../src/core/registry.ts';
import { PORTED_PHASE_HANDLERS } from '../../src/replay/registry.ts';
import { Phase } from '../../src/state/schema.ts';
import type { ReplaySource } from '../../src/replay/source.ts';
import { phaseSegments, segmentContext } from '../../src/replay/segments.ts';
import type { SegmentEntry, SegmentOptions } from '../../src/replay/segments.ts';
import { drive, newReport } from '../../src/replay/replayer.ts';
import type { ReplayStop } from '../../src/replay/replayer.ts';

/** The ported handlers, CHARGE without unrecordedCompletion (snapshot entry, see above). */
export function fightRegistry(): PhaseRegistry {
  const hs: PhaseHandler[] = PORTED_PHASE_HANDLERS.map((h) => {
    if (h.phase !== Phase.CHARGE) return h;
    const { unrecordedCompletion: _drop, ...rest } = h;
    return rest as PhaseHandler;
  });
  return new PhaseRegistry(hs);
}

/** The segment ctx: segments.ts segmentContext (RNG counter, recorded window decisions, secondary deck stream) with fightRegistry. */
export function fightSegmentCtx(source: ReplaySource, entry: SegmentEntry): EngineContext {
  const base = segmentContext(source, entry);
  return createContext({ ...base, registry: fightRegistry() });
}

// ---------------------------------------------------------------------------
// Heroic Intervention assist (diagnostic, logged). In Godot the CHARGE phase's
// last action after a USE_HEROIC_INTERVENTION is the AI's
// APPLY_HEROIC_INTERVENTION_MOVE, which completes CHARGE inside its own
// process (ChargePhase._complete_phase_after_heroic_intervention_if_pending):
// it is never recorded, its stratagem spend lands before FIGHT's entry hash and
// its move diffs (BasePhase applies result.changes after process_action
// returned, i.e. after the transition) land AFTER FIGHT's entry hash, before
// the first FIGHT action. No FIGHT code makes these writes; the segment cannot
// reproduce them until CHARGE (Y5) and the AI driver replay that action. The
// assist copies exactly those writes from Godot's recording:
//   at the entry hash point: players.*.cp, stratagem_manager.usage_history;
//   before the first action: the HI unit group's charged_this_turn /
//   heroic_intervention / fights_first flags and model positions / rotations.
import { applyStateChanges, applyStrictOps, cloneValue } from '../../src/core/diff.ts';
import type { State } from '../../src/core/registry.ts';
import type { ReplayStep } from '../../src/replay/source.ts';

export interface HiAssistLog {
  step: number;
  paths: string[];
}

export interface HiAssist {
  atHashPoint(state: State, step: ReplayStep): void;
  beforeAction(state: State): void;
  log: HiAssistLog[];
  /** enter steps of the FIGHT segments that needed the assist */
  segments: Set<number>;
  /** enter steps of every FIGHT segment that follows a Heroic Intervention (known before any replay) */
  planned: Set<number>;
}

const HI_FLAG_KEYS = new Set(['charged_this_turn', 'heroic_intervention', 'fights_first']);

export function heroicInterventionAssist(source: ReplaySource, ctxNow: () => EngineContext | null = () => null): HiAssist {
  const steps = source.steps;
  // Godot's state after every step (recorded batches + residual), built lazily.
  const godot: State[] = [];
  const g = cloneValue(source.initialState) as State;
  for (const s of steps) {
    for (const b of s.batches ?? []) applyStateChanges(g, b.changes);
    if (s.residual && s.residual.length > 0) applyStrictOps(g, s.residual);
    godot.push(cloneValue(g));
  }
  const plans = new Map<number, { hiUnit: string; firstAction: number }>();
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.kind !== 'phase' || s.phase !== Phase.FIGHT) continue;
    let prev: ReplayStep | undefined;
    for (let k = i - 1; k >= 0; k--) {
      if (steps[k].kind === 'action') {
        prev = steps[k];
        break;
      }
    }
    let hiUnit = prev?.action?.type === 'USE_HEROIC_INTERVENTION' ? String(prev.action.unit_id ?? '') : '';
    if (hiUnit === '') {
      // An unrecorded USE_HEROIC_INTERVENTION: the transition's recorded writes add a heroic_intervention_11e use.
      const beforeU = (i > 0 ? godot[i - 1] : (source.initialState as State)).stratagem_manager?.usage_history ?? {};
      const afterU = godot[i].stratagem_manager?.usage_history ?? {};
      for (const p of Object.keys(afterU)) {
        const added = ((afterU[p] ?? []) as any[]).slice(((beforeU[p] ?? []) as any[]).length);
        for (const u of added) if (String(u.stratagem_id) === 'heroic_intervention_11e') hiUnit = String(u.target_unit_id ?? '');
      }
    }
    if (hiUnit === '') continue;
    let first = -1;
    for (let k = i + 1; k < steps.length && steps[k].kind !== 'phase'; k++) {
      if (steps[k].kind === 'action') {
        first = k;
        break;
      }
    }
    plans.set(i, { hiUnit, firstAction: first });
  }
  const log: HiAssistLog[] = [];
  const segments = new Set<number>();
  let pendingMove: { from: number; to: number; unit: string } | null = null;
  const copy = (state: State, ref: State, path: string[], changed: string[]): void => {
    let a: any = state;
    let r: any = ref;
    for (const k of path.slice(0, -1)) {
      r = r?.[k];
      if (a[k] === undefined || a[k] === null || typeof a[k] !== 'object') a[k] = {};
      a = a[k];
    }
    const last = path[path.length - 1];
    const want = r?.[last];
    if (JSON.stringify(a[last]) === JSON.stringify(want)) return;
    if (want === undefined) delete a[last];
    else a[last] = cloneValue(want);
    changed.push(path.join('.'));
  };
  return {
    log,
    segments,
    planned: new Set(plans.keys()),
    atHashPoint(state, step) {
      const plan = plans.get(step.step);
      if (plan === undefined || step.kind !== 'phase') return;
      const ref = godot[step.step];
      const changed: string[] = [];
      for (const p of ['1', '2']) copy(state, ref, ['players', p, 'cp'], changed);
      copy(state, ref, ['stratagem_manager', 'usage_history'], changed);
      // the unrecorded HI's 2D6 charge roll drew a test seed before FIGHT's entry
      const ctx = ctxNow();
      if (ctx !== null && step.rngCounterAfter !== undefined && ctx.seeds.counter !== step.rngCounterAfter) {
        changed.push(`rng counter ${ctx.seeds.counter} -> ${step.rngCounterAfter}`);
        ctx.seeds.counter = step.rngCounterAfter;
      }
      if (changed.length > 0) log.push({ step: step.step, paths: changed });
      segments.add(step.step);
      pendingMove = plan.firstAction >= 0 ? { from: step.step, to: plan.firstAction, unit: plan.hiUnit } : null;
    },
    beforeAction(state) {
      if (pendingMove === null) return;
      const { to, unit } = pendingMove;
      pendingMove = null;
      const ref = godot[to];
      const before = to > 0 ? godot[to - 1] : (source.initialState as State);
      const changed: string[] = [];
      const group = [unit, ...(((ref.units?.[unit]?.attachment_data?.attached_characters ?? []) as unknown[]).map(String))];
      for (const uid of group) {
        const ru = ref.units?.[uid];
        const bu = before.units?.[uid];
        if (!ru) continue;
        for (const k of Object.keys(ru.flags ?? {})) {
          if (HI_FLAG_KEYS.has(k) && JSON.stringify(ru.flags[k]) !== JSON.stringify(bu?.flags?.[k])) copy(state, ref, ['units', uid, 'flags', k], changed);
        }
        (ru.models ?? []).forEach((m: any, i: number) => {
          const bm = bu?.models?.[i];
          if (JSON.stringify(m.position) !== JSON.stringify(bm?.position)) copy(state, ref, ['units', uid, 'models', String(i), 'position'], changed);
          if (JSON.stringify(m.rotation) !== JSON.stringify(bm?.rotation)) copy(state, ref, ['units', uid, 'models', String(i), 'rotation'], changed);
        });
      }
      if (changed.length > 0) log.push({ step: to, paths: changed });
    },
  };
}

/** Everything the FIGHT segment oracle runs with: the segment ctx and the logged HI assist. */
export function fightSegmentOptions(source: ReplaySource, checkExtendedHash = true): SegmentOptions & { hi: HiAssist } {
  let current: EngineContext | null = null;
  const hi = heroicInterventionAssist(source, () => current);
  return {
    hi,
    checkExtendedHash,
    ctxFor: (src: ReplaySource, entry: SegmentEntry) => (current = fightSegmentCtx(src, entry)),
    atHashPoint: hi.atHashPoint,
    beforeAction: hi.beforeAction,
  };
}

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
