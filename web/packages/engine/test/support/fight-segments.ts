// Segment-replay context for the FIGHT oracle (test/replay-fight-segments.test.ts,
// scripts/diag-segment.ts): the real engine context, plus two stand-ins for
// checklist items other sessions own, used ONLY while those are not merged:
//   * CHARGE exit (Y5, 2.14): segment replay enters FIGHT by completing CHARGE;
//     ChargePhase._on_phase_exit is UnitAbilityManager.on_phase_end(CHARGE) and
//     StratagemManager.on_phase_end(CHARGE) (ChargePhase.gd:163-174). When the
//     real CHARGE handler is in engineRegistry, it is used instead.
//   * the Heroic Intervention assist below (logged; CHARGE / AI driver work).
import { createContext } from '../../src/engine/context.ts';
import type { EngineContext, PhaseHandler } from '../../src/core/registry.ts';
import { PhaseRegistry } from '../../src/core/registry.ts';
import { PORTED_PHASE_HANDLERS } from '../../src/replay/registry.ts';
import { engineContextFor } from '../../src/replay/engine-context.ts';
import { SeedSource } from '../../src/rng/seeds.ts';
import { Phase } from '../../src/state/schema.ts';
import { onPhaseEnd as uamPhaseEnd } from '../../src/abilities/unit.ts';
import { onPhaseEnd as stratPhaseEnd } from '../../src/stratagems/effects.ts';
import type { ReplaySource } from '../../src/replay/source.ts';
import type { SegmentEntry, SegmentOptions } from '../../src/replay/segments.ts';
import { primeSecondaryRng } from '../../src/missions/secondary/recover.ts';

/** ChargePhase._on_phase_exit only (no actions): lets FIGHT be entered the way Godot entered it. */
export const CHARGE_EXIT_STUB: PhaseHandler = {
  phase: Phase.CHARGE,
  actionTypes: new Set(),
  exit(ctx, state, tx) {
    uamPhaseEnd(ctx, state, tx, Phase.CHARGE);
    stratPhaseEnd(ctx, state, tx, Phase.CHARGE);
  },
  validate: () => ({ valid: false, errors: ['CHARGE exit stub'] }),
  process: () => ({ success: false, error: 'CHARGE exit stub' }),
};

export function fightRegistry(): PhaseRegistry {
  const hs = [...PORTED_PHASE_HANDLERS];
  if (!hs.some((h) => h.phase === Phase.CHARGE)) hs.push(CHARGE_EXIT_STUB);
  return new PhaseRegistry(hs);
}

/** The segment ctx: engineContextFor with the FIGHT registry and the RNG counter at the entry. */
export function fightSegmentCtx(source: ReplaySource, entry: SegmentEntry): EngineContext {
  const seeds = source.rng ? new SeedSource({ testModeSeed: source.rng.testModeSeed, counter: entry.rngCounter ?? source.rng.counter }) : new SeedSource();
  const base = engineContextFor(source, { seeds });
  const ctx = createContext({ ...base, registry: fightRegistry() });
  // as segments.ts defaultCtx: continue Godot's secondary deck stream (Y1)
  if (source.rng && source.hasRecordedDiffs) primeSecondaryRng(ctx, source, entry.enterStep, source.rng.testModeSeed);
  return ctx;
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
