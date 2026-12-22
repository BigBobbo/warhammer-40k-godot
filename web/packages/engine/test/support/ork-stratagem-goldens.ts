// Replays the Ork codex stratagem goldens (40k/tools/parity/export_ork_stratagem_goldens.gd)
// through the TS port (src/codex/orks/stratagems) and lists every mismatch.
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';
import { applyStateChanges, cloneValue } from '../../src/core/index.ts';
import { registerCodexModules } from '../../src/codex/register.ts';
import { SeedSource } from '../../src/rng/seeds.ts';
import { GodotPackedVector2Array, GodotVector2 } from '../../src/state/schema.ts';
import type { HookEnv } from '../../src/codex/hooks.ts';
import {
  ORK_CODEX_DISPATCHER as D,
  fodRollModifier,
  fodRollModifierForMode,
  assaultDisembarkCandidates,
  objectiveRangeGapInches,
  controlledObjectives,
  isAttachedUnitEngaged,
  isAttachedUnit,
  whereDyaFinkForcesDesperateEscape,
  whereDyaFinkExtraHazard,
  deliciousSquigsTargets,
  healUnitDiffs,
  objectiveLabel,
  unitsEngagedWithEachOther,
  gunCrazyWeaponsInRange,
} from '../../src/codex/orks/stratagems/index.ts';
import { makeCtx, DATA } from './stratagem-goldens.ts';
import { loadoutCtx } from './targeting-deps.ts';

type Obj = { [k: string]: any };

export const GOLDEN_URL = new URL('../fixtures/godot-ork-stratagem-goldens.json.gz', import.meta.url);

export function goldenAvailable(): boolean {
  return existsSync(GOLDEN_URL);
}

/** Godot's {_type: Vector2} -> {x, y} (the state shape the TS engine reads). */
function reviver(_k: string, v: unknown): unknown {
  if (v !== null && typeof v === 'object' && !Array.isArray(v) && (v as Obj)._type === 'Vector2') return { x: (v as Obj).x, y: (v as Obj).y };
  // Terrain polygons: the engine's own PackedVector2Array (what a loaded save holds).
  if (v !== null && typeof v === 'object' && !Array.isArray(v) && (v as Obj)._type === 'PackedVector2Array') return new GodotPackedVector2Array(((v as Obj).data as Obj[]).map((p) => new GodotVector2(p.x, p.y)));
  if (v === 'Infinity') return Infinity;
  if (v === '-Infinity') return -Infinity;
  return v;
}

export function readGoldens(url: URL = GOLDEN_URL): Obj {
  const raw = readFileSync(url);
  const text = url.pathname.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  return JSON.parse(text, reviver) as Obj;
}

export interface Mismatch {
  where: string;
  call: Obj;
  expected: unknown;
  actual: unknown;
}

export interface RunStats {
  calls: { [kind: string]: number };
  mismatches: Mismatch[];
  errors: Mismatch[];
}

/** JSON-normalised copy (drops undefined, Infinity stays). */
function norm(v: unknown): unknown {
  if (v === undefined) return null;
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o: Obj = {};
    for (const k of Object.keys(v as Obj)) if ((v as Obj)[k] !== undefined) o[k] = norm((v as Obj)[k]);
    return o;
  }
  return v;
}

function same(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(norm(a), norm(b));
}

/** The variant state: the fixture snapshot, the pokes, the MissionManager facts, the live FightPhase facts. */
export function variantState(fx: Obj, variant: Obj): Obj {
  const state = cloneValue(fx.state) as Obj;
  applyStateChanges(state, variant.pokes);
  const mm = variant.mm;
  state.mission_manager = {
    ...(state.mission_manager ?? {}),
    objective_control_state: cloneValue(mm.objective_control_state),
    objective_contested_state: cloneValue(mm.objective_contested_state),
    sticky_objectives: cloneValue(mm.sticky_objectives),
    burned_objectives_arr: cloneValue(mm.burned_objectives),
    removed_objectives: cloneValue(mm.removed_objectives),
  };
  if (fx.phase_fight !== null && fx.phase_fight !== undefined) {
    state.phase_state = { phase: 10, fight: { _ork11e_selected_to_fight: cloneValue(fx.phase_fight.selected), units_that_fought: cloneValue(fx.phase_fight.fought) } };
  } else {
    delete state.phase_state;
  }
  return state;
}

const flagsOf = (state: Obj, uid: string): Obj => state.units?.[uid]?.flags ?? {};

export function runGoldens(g: Obj, opts: { fixtures?: string[]; kinds?: string[]; maxMismatches?: number } = {}): RunStats {
  const stats: RunStats = { calls: {}, mismatches: [], errors: [] };
  const seed = Number(g.header.test_seed);
  const reasons: string[] = g.reasons;
  const codex = registerCodexModules();
  const loadout = loadoutCtx();
  const max = opts.maxMismatches ?? 200;
  for (const fx of g.fixtures as Obj[]) {
    if (opts.fixtures && !opts.fixtures.includes(fx.fixture)) continue;
    for (const variant of fx.variants as Obj[]) {
      const state = variantState(fx, variant);
      const seeds = new SeedSource({ testModeSeed: seed, counter: 0 });
      const ctx = makeCtx({ codex, seeds, data: { ...DATA, loadout } });
      const env: HookEnv = { ctx, state };
      const where = (c: Obj): string => `${fx.fixture}/${variant.variant} ${c.f}${c.n ? ':' + c.n : ''} ${c.s ?? ''} p${c.p ?? ''} ${c.t ?? c.u ?? ''} ${c.w ?? ''}`;
      const miss = (c: Obj, expected: unknown, actual: unknown, tag = ''): void => {
        if (stats.mismatches.length < max) stats.mismatches.push({ where: where(c) + tag, call: c, expected, actual });
        else stats.mismatches.length++;
      };
      for (const c of variant.calls as Obj[]) {
        const kind = c.f === 'h' ? `h:${c.n}` : c.f;
        if (opts.kinds && !opts.kinds.includes(kind)) continue;
        stats.calls[kind] = (stats.calls[kind] ?? 0) + 1;
        const strat = c.s !== undefined ? g.strats[c.s] : null;
        try {
          if (c.rng) seeds.counter = c.rng[0];
          switch (c.f) {
            case 'targets': {
              const r = D.eligibleTargets(env, strat, c.p, c.w, c.c);
              if (!same(c.r, r)) miss(c, c.r, r);
              break;
            }
            case 'v': {
              const r = D.validate(env, strat, c.p, c.t, c.c);
              const got = [Boolean(r.ok), String(r.reason ?? '')];
              const want = [c.r[0], reasons[c.r[1]]];
              if (!same(want, got)) miss(c, want, got);
              break;
            }
            case 'ai': {
              const r = D.aiScore(env, strat, c.p, c.t, c.w, c.c);
              if (r !== c.r) miss(c, c.r, r);
              break;
            }
            case 'meta': {
              const r = {
                kind: D.aiKind(strat),
                cp: D.cpCostFor(strat, {}),
                cp_variants: ['all_ranged', 'overcharge', 'non_crit'].map((v) => D.cpCostFor(strat, { variant_id: v })),
                labels: ['lethal_hits', 'overcharge', 'bogus', ''].map((v) => D.variantLabel(strat, v)),
                abs: D.allowsBattleShockedTarget(env, strat, {}),
              };
              if (!same(c.r, r)) miss(c, c.r, r);
              break;
            }
            case 'apply':
              applyCall(c, strat, state, env, ctx.seeds, miss);
              break;
            case 'h':
              helperCall(c, env, miss);
              break;
          }
          if (c.rng && c.f !== 'apply' && seeds.counter !== c.rng[1]) miss(c, c.rng, [c.rng[0], seeds.counter], ' [rng]');
        } catch (e) {
          stats.errors.push({ where: where(c), call: c, expected: c.r, actual: String((e as Error)?.stack ?? e) });
        }
      }
    }
  }
  return stats;
}

function applyCall(c: Obj, strat: Obj, state: Obj, env0: HookEnv, seeds: SeedSource, miss: (c: Obj, e: unknown, a: unknown, tag?: string) => void): void {
  const work = { ...state, units: cloneValue(state.units), mission_manager: cloneValue(state.mission_manager) };
  const env: HookEnv = { ctx: env0.ctx, state: work };
  const r = D.apply(env, strat, c.t, c.c);
  if (seeds.counter !== c.rng[1]) miss(c, c.rng, [c.rng[0], seeds.counter], ' [rng]');
  const isDiffs = Array.isArray(r);
  const diffs = isDiffs ? r : r.diffs;
  // Godot's MissionManager writes (DUBIOUS RESTRAINT) are in place, not in its diffs: compare them through mm_after.
  const godotDiffs = Array.isArray(c.r) ? c.r : c.r.diffs ?? [];
  const tsGodotShape = diffs.filter((d) => !String(d.path).startsWith('mission_manager.'));
  if (!same(godotDiffs, tsGodotShape)) miss(c, godotDiffs, tsGodotShape, ' [diffs]');
  if (!Array.isArray(c.r) && !same(c.r.followup ?? {}, isDiffs ? {} : r.followup)) miss(c, c.r.followup, isDiffs ? {} : r.followup, ' [followup]');
  if (Array.isArray(c.r) !== isDiffs) miss(c, Array.isArray(c.r) ? 'array' : 'dict', isDiffs ? 'array' : 'dict', ' [shape]');
  applyStateChanges(work, diffs);
  const mmAfter = { objective_control_state: work.mission_manager.objective_control_state, sticky_objectives: work.mission_manager.sticky_objectives };
  if (!same(c.mm_after, mmAfter)) miss(c, c.mm_after, mmAfter, ' [mm_after]');
  for (const uid of Object.keys(c.post ?? {})) {
    const want = c.post[uid];
    let got: unknown;
    if ('force' in want) got = { force: whereDyaFinkForcesDesperateEscape(env, uid, work), hazard: whereDyaFinkExtraHazard(env, uid, work) };
    else got = fodRollModifier(work, uid);
    if (!same(want, got)) miss(c, want, got, ` [post ${uid}]`);
  }
  const before = cloneValue(work.units);
  const cleared = D.clear(env, strat, c.t);
  applyStateChanges(work, cleared);
  const changed: Obj = {};
  for (const uid of Object.keys(work.units)) if (!isDeepStrictEqual(norm(flagsOf(work, uid)), norm(before[uid]?.flags ?? {}))) changed[uid] = work.units[uid].flags;
  if (!same(c.clear_flags, changed)) miss(c, c.clear_flags, changed, ' [clear]');
}

function helperCall(c: Obj, env: HookEnv, miss: (c: Obj, e: unknown, a: unknown, tag?: string) => void): void {
  const st = env.state;
  switch (c.n) {
    case 'unit': {
      const uid = c.u;
      const own = Number(st.units[uid]?.owner ?? 0);
      const got: Obj = {
        fod: fodRollModifier(st, uid),
        fod_mode: [fodRollModifierForMode(st, 'crazed-rampage-dread-mob', uid), fodRollModifierForMode(st, 'orks-is-never-beaten-war-horde', uid)],
        adc: assaultDisembarkCandidates(st, uid),
        gap: objectiveRangeGapInches(st, uid),
        ctrl: controlledObjectives(env, uid, own),
        eng: isAttachedUnitEngaged(env, uid),
        att: isAttachedUnit(st, uid),
        wdf: [whereDyaFinkForcesDesperateEscape(env, uid, st), whereDyaFinkExtraHazard(env, uid, st)],
        squigs: deliciousSquigsTargets(st, uid, own),
        heal: healUnitDiffs(env, uid, 3),
        heal1: healUnitDiffs(env, uid, 1),
      };
      for (const k of Object.keys(c.r)) if (!same(c.r[k], got[k])) miss(c, c.r[k], got[k], ` [${k}]`);
      break;
    }
    case 'objlabel': {
      const r = objectiveLabel(st, c.u);
      if (r !== c.r) miss(c, c.r, r);
      break;
    }
    case 'pair': {
      const r = unitsEngagedWithEachOther(env, c.u, c.o);
      if (r !== c.r) miss(c, c.r, r);
      break;
    }
    case 'gun': {
      const r = gunCrazyWeaponsInRange(env, c.u, c.o);
      if (!same(c.r, r)) miss(c, c.r, r);
      break;
    }
  }
}
