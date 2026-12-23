// Typed codex hook registry (port-inventory C8, checklist 1.4, stratagems R1).
//
// Godot's engine code calls straight into the codex layer at 679 places
// (autoloads, phases, scripts/rules: `load("res://scripts/codex/…").f(…)`,
// `_sm11e_codex().f(…)`, `codex_for(strat).f(…)`). Every such codex function
// is one hook here, keyed by its Godot name, with its parameters, the way
// several codex implementations combine, its neutral value (what a codex-free
// army gets) and every call site: src/codex/hook-sites.generated.ts, made by
// scripts/gen-codex-hooks.ts from the Godot sources.
//
//   Phase 2 ports a call site:  ctx.codex.fold('modify_ap', env, ap, attacker, target)
//   Phase 3 registers a rule:   ctx.codex.register('modify_ap', (env, ap, a, t) => …, 'SMCodex11e')
//
// With nothing registered every hook is a no-op returning its neutral value,
// so Phase 2 runs codex-free armies with no faction code at all. Codex modules
// depend only on this file and phases/state (never on phase logic), which
// also breaks Godot's preload cycles (EffectPrimitives <-> codex, …).
//
// Combination (HookKinds, from the Godot call sites; register implementations
// in Godot's call order, the order of HOOK_SPECS[name].impls):
//   each    void in Godot (state written in place); here each implementation
//           returns its diffs, which are concatenated
//   any     bool, OR over implementations (short-circuits like GDScript `or`)
//   all     bool whose neutral is true, AND over implementations
//   fold    returns one of its arguments, threaded through every implementation
//           (modify_ap(ap, …): ap -> impl1 -> impl2)
//   sum     numbers added (range/OC/attack bonuses)
//   concat  arrays concatenated (offers, diffs, candidates)
//   first   the first implementation whose result is not the neutral value
//           (or not undefined) wins
//   min_positive  RulesEngine._better_fnp over the implementations: the lowest
//           positive value, 0 when none (FNP thresholds)
//   accumulate  a list built module by module: each implementation receives in
//           args[foldArg] the list so far (the caller's initial list plus the
//           earlier implementations' items) and returns its own new items;
//           the result is the new items in call order (phase_start_entries)
//   pipe    called in order; each returns a dict, and when its `pipe.when` field
//           is non-empty its `pipe.value` field replaces args[foldArg] for the
//           next one (allocated_damage: {damage, note})

import { HOOK_SPECS } from './hook-sites.generated.ts';
import type { HookArgs, HookKind, HookKinds, HookResult, HookSpec } from './hook-sites.generated.ts';
import type { Change } from '../core/diff.ts';
import type { EngineContext } from '../engine/context.ts';
import type { Tx } from '../core/tx.ts';

export { HOOK_SPECS };
export type { Dict, HookArgs, HookKind, HookKinds, HookResult, HookSpec } from './hook-sites.generated.ts';

export type HookName = keyof HookArgs;

/** The hooks whose implementations combine as `K`. */
export type HooksOfKind<K extends HookKind> = { [N in HookName]: HookKinds[N] extends K ? N : never }[HookName];

/** What every implementation receives first: the injected context and the live state (Godot read GameState globally). */
export interface HookEnv {
  readonly ctx: EngineContext;
  readonly state: { [key: string]: any };
  /**
   * The dispatch's transaction, when the call site has one: for the few codex
   * functions that write GameState in place inside a query (e.g.
   * OrkArmyRules11e.war_cry_available -> FactionAbilityManager
   * .detect_faction_abilities' cache). Such an implementation applies those
   * writes as a 'mid_action' batch and throws UnportedRuleError without a tx.
   */
  readonly tx?: Tx;
}

/** One implementation's return value. */
export type HookImplResult<N extends HookName> = HookKinds[N] extends 'each'
  ? Change[] | void
  : HookKinds[N] extends 'first'
    ? HookResult[N] | undefined
    : HookResult[N];

export type HookImpl<N extends HookName> = (env: HookEnv, ...args: HookArgs[N]) => HookImplResult<N>;

interface Registered {
  readonly impl: (env: HookEnv, ...args: any[]) => any;
  readonly source: string;
  /** source's first segment (the Godot script name the *Of subsets match), computed once at registration. */
  readonly script: string;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!deepEqual((a as any)[k], (b as any)[k])) return false;
  return true;
}

/** A deep copy of a JSON neutral (so callers can mutate what they get back). */
function neutralCopy(v: unknown): any {
  if (v === undefined) return undefined;
  // A JSON primitive is its own copy (perf: no text round trip per call); -0 and non-finite numbers take the text path.
  if (v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v) && !Object.is(v, -0))) return v;
  return JSON.parse(JSON.stringify(v));
}

const NO_IMPLS: readonly Registered[] = Object.freeze([]);

export class CodexHooks {
  readonly #impls = new Map<HookName, Registered[]>();
  /** Hooks whose kind #list already checked (perf: the spec lookup and comparison once per hook, not per call). */
  readonly #checked = new Map<HookName, HookKind>();

  /** Add an implementation (Phase 3). Call order = registration order. */
  register<N extends HookName>(name: N, impl: HookImpl<N>, source = ''): this {
    if (!(name in HOOK_SPECS)) throw new Error(`unknown codex hook "${String(name)}"`);
    const list = this.#impls.get(name) ?? [];
    list.push({ impl: impl as Registered['impl'], source, script: source.split('.')[0] });
    this.#impls.set(name, list);
    return this;
  }

  has(name: HookName): boolean {
    return (this.#impls.get(name)?.length ?? 0) > 0;
  }

  /** Where each registered implementation came from, in call order. */
  sources(name: HookName): string[] {
    return (this.#impls.get(name) ?? []).map((r) => r.source);
  }

  /** How many hooks have at least one implementation. */
  get registeredCount(): number {
    let n = 0;
    for (const list of this.#impls.values()) if (list.length > 0) n++;
    return n;
  }

  #list(name: HookName, kind: HookKind): readonly Registered[] {
    if (this.#checked.get(name) !== kind) {
      const spec = HOOK_SPECS[name] as HookSpec;
      if (spec === undefined) throw new Error(`unknown codex hook "${String(name)}"`);
      if (spec.kind !== kind) throw new Error(`codex hook "${String(name)}" combines as "${spec.kind}", not "${kind}"`);
      this.#checked.set(name, kind);
    }
    return this.#impls.get(name) ?? NO_IMPLS;
  }

  /** void hooks: run all, collect their diffs. */
  each<N extends HooksOfKind<'each'>>(name: N, env: HookEnv, ...args: HookArgs[N]): Change[] {
    const out: Change[] = [];
    for (const r of this.#list(name, 'each')) {
      const d = r.impl(env, ...(args as unknown[]));
      if (Array.isArray(d)) out.push(...(d as Change[]));
    }
    return out;
  }

  /**
   * void hooks whose Godot implementations each write GameState in place,
   * one after another (PhaseManager's seven on_phase_transition calls): every
   * implementation's diffs go to `apply` before the next implementation runs,
   * so it reads them, as in Godot.
   */
  eachApplied<N extends HooksOfKind<'each'>>(name: N, env: HookEnv, apply: (changes: Change[]) => void, ...args: HookArgs[N]): void {
    for (const r of this.#list(name, 'each')) {
      const d = r.impl(env, ...(args as unknown[]));
      if (Array.isArray(d) && d.length > 0) apply(d as Change[]);
    }
  }

  /** bool hooks: true as soon as one implementation says true. */
  any<N extends HooksOfKind<'any'>>(name: N, env: HookEnv, ...args: HookArgs[N]): boolean {
    for (const r of this.#list(name, 'any')) if (r.impl(env, ...(args as unknown[]))) return true;
    // neutralCopy(neutral) === true exactly when the neutral is true (no copy per call; perf).
    return HOOK_SPECS[name].neutral === true;
  }

  /** bool hooks whose neutral is true: false as soon as one implementation says false. */
  all<N extends HooksOfKind<'all'>>(name: N, env: HookEnv, ...args: HookArgs[N]): boolean {
    for (const r of this.#list(name, 'all')) if (!r.impl(env, ...(args as unknown[]))) return false;
    return true;
  }

  /** Threaded hooks: args[foldArg] goes through every implementation in turn. */
  fold<N extends HooksOfKind<'fold'>>(name: N, env: HookEnv, ...args: HookArgs[N]): HookResult[N] {
    const list = this.#list(name, 'fold');
    const i = HOOK_SPECS[name].foldArg ?? 0;
    const a = (args as unknown as unknown[]).slice();
    for (const r of list) a[i] = r.impl(env, ...a);
    return a[i] as HookResult[N];
  }

  /** Numeric bonuses: added up (neutral when nothing is registered). */
  sum<N extends HooksOfKind<'sum'>>(name: N, env: HookEnv, ...args: HookArgs[N]): number {
    let total = Number(HOOK_SPECS[name].neutral ?? 0);
    for (const r of this.#list(name, 'sum')) total += Number(r.impl(env, ...(args as unknown[])));
    return total;
  }

  /** List hooks: concatenated in call order. */
  concat<N extends HooksOfKind<'concat'>>(name: N, env: HookEnv, ...args: HookArgs[N]): HookResult[N] {
    const out: unknown[] = [];
    for (const r of this.#list(name, 'concat')) {
      const v = r.impl(env, ...(args as unknown[]));
      if (Array.isArray(v)) out.push(...v);
    }
    return out as HookResult[N];
  }

  /**
   * List hooks whose Godot implementations each apply their diffs before
   * returning them (CommandPhase entry: OrkArmyRules11e / CustodesKatah /
   * SWArmyRules11e .on_battle_round_start, the four on_command_phase_start):
   * every implementation's diffs go to `apply` before the next one runs, so it
   * reads them, as in Godot. Returns the concatenation.
   */
  concatApplied<N extends HooksOfKind<'concat'>>(name: N, env: HookEnv, apply: (changes: Change[]) => void, ...args: HookArgs[N]): HookResult[N] {
    const out: unknown[] = [];
    for (const r of this.#list(name, 'concat')) {
      const v = r.impl(env, ...(args as unknown[]));
      if (Array.isArray(v) && v.length > 0) {
        apply(v as Change[]);
        out.push(...v);
      }
    }
    return out as HookResult[N];
  }

  /**
   * Single-answer hooks: the first implementation whose result is defined and
   * differs from the neutral value; else the neutral value (undefined when it
   * could not be derived from Godot: then the call site supplies it).
   */
  first<N extends HooksOfKind<'first'>>(name: N, env: HookEnv, ...args: HookArgs[N]): HookResult[N] | undefined {
    const neutral = HOOK_SPECS[name].neutral;
    for (const r of this.#list(name, 'first')) {
      const v = r.impl(env, ...(args as unknown[]));
      if (v !== undefined && !deepEqual(v, neutral)) return v as HookResult[N];
    }
    return neutralCopy(neutral);
  }

  /** RulesEngine._better_fnp over the implementations (lower positive wins; 0 = none). */
  minPositive<N extends HooksOfKind<'min_positive'>>(name: N, env: HookEnv, ...args: HookArgs[N]): number {
    let best = Number(HOOK_SPECS[name].neutral ?? 0);
    for (const r of this.#list(name, 'min_positive')) {
      const v = Math.trunc(Number(r.impl(env, ...(args as unknown[])) ?? 0));
      if (best <= 0) best = v;
      else if (v > 0) best = Math.min(best, v);
    }
    return best;
  }

  /**
   * Sequential hooks: each implementation sees the previous one's value in
   * args[foldArg]. Returns the final value and every implementation's result
   * (with its source) in call order, for the call site's log.
   */
  pipe<N extends HooksOfKind<'pipe'>>(name: N, env: HookEnv, ...args: HookArgs[N]): { value: unknown; results: Array<{ source: string; result: { [key: string]: any } }> } {
    const spec = HOOK_SPECS[name] as HookSpec;
    const i = spec.foldArg ?? 0;
    const field = spec.pipe?.value ?? 'value';
    const when = spec.pipe?.when ?? '';
    const a = (args as unknown as unknown[]).slice();
    const results: Array<{ source: string; result: { [key: string]: any } }> = [];
    for (const r of this.#list(name, 'pipe')) {
      const res = r.impl(env, ...a) as { [key: string]: any } | undefined;
      if (res === undefined || res === null) continue;
      results.push({ source: r.source, result: res });
      const gate = when === '' ? true : res[when] !== undefined && res[when] !== null && res[when] !== '' && res[when] !== false;
      if (gate && res[field] !== undefined) a[i] = res[field];
    }
    return { value: a[i], results };
  }

  /** List hooks built module by module (see the header): the items the implementations added. */
  accumulate<N extends HooksOfKind<'accumulate'>>(name: N, env: HookEnv, ...args: HookArgs[N]): HookResult[N] {
    const i = HOOK_SPECS[name].foldArg ?? 0;
    const a = (args as unknown as unknown[]).slice();
    const base = Array.isArray(a[i]) ? (a[i] as unknown[]) : [];
    const added: unknown[] = [];
    for (const r of this.#list(name, 'accumulate')) {
      a[i] = [...base, ...added];
      const v = r.impl(env, ...a);
      if (Array.isArray(v)) added.push(...v);
    }
    return added as HookResult[N];
  }

  /**
   * `any` over the implementations from the named Godot scripts only (a call
   * site that consults a subset, e.g. ChargeMove11e.gd:48 -> CustodesAbilities
   * only; GODOT DEFECT R5). `scripts` match the source tag's first segment.
   */
  anyOf<N extends HooksOfKind<'any'>>(name: N, scripts: readonly string[], env: HookEnv, ...args: HookArgs[N]): boolean {
    for (const r of this.#list(name, 'any')) {
      if (!scripts.includes(r.script)) continue;
      if (r.impl(env, ...(args as unknown[]))) return true;
    }
    return false;
  }

  /**
   * `first` over the implementations from the named Godot scripts only (a
   * call site that asks one codex by name, e.g. FightPhase.gd:3128-3138
   * `_cus11e_codex().fod_roll(...)` once that codex's is_fod_mode matched).
   */
  firstOf<N extends HooksOfKind<'first'>>(name: N, scripts: readonly string[], env: HookEnv, ...args: HookArgs[N]): HookResult[N] | undefined {
    const neutral = HOOK_SPECS[name].neutral;
    for (const r of this.#list(name, 'first')) {
      if (!scripts.includes(r.script)) continue;
      const v = r.impl(env, ...(args as unknown[]));
      if (v !== undefined && !deepEqual(v, neutral)) return v as HookResult[N];
    }
    return neutralCopy(neutral);
  }

  /** `concat` over the implementations from the named Godot scripts only (a call site that calls one codex's function by name). */
  concatOf<N extends HooksOfKind<'concat'>>(name: N, scripts: readonly string[], env: HookEnv, ...args: HookArgs[N]): HookResult[N] {
    const out: unknown[] = [];
    for (const r of this.#list(name, 'concat')) {
      if (!scripts.includes(r.script)) continue;
      const v = r.impl(env, ...(args as unknown[]));
      if (Array.isArray(v)) out.push(...v);
    }
    return out as HookResult[N];
  }

  /**
   * `fold` over the implementations from the named Godot scripts only, in
   * registration (Godot) order: a site that threads a value through a subset
   * of the codex functions (RulesEngine.gd:2822-2824 apply_hit_bits: Custodes
   * then SM; :3328-3330 apply_wound_bits: SW then SM).
   */
  foldOf<N extends HooksOfKind<'fold'>>(name: N, scripts: readonly string[], env: HookEnv, ...args: HookArgs[N]): HookResult[N] {
    const list = this.#list(name, 'fold');
    const i = HOOK_SPECS[name].foldArg ?? 0;
    const a = (args as unknown as unknown[]).slice();
    for (const r of list) if (scripts.includes(r.script)) a[i] = r.impl(env, ...a);
    return a[i] as HookResult[N];
  }

  /**
   * Every implementation's raw result, in call order, whatever the hook's
   * kind: for a site that combines the codex answers itself (EffectPrimitives
   * get_effect_invuln takes the lowest positive invuln over the Ork and
   * Custodes defence_mods_now, get_effect_minus_damage the maxi of each module).
   */
  results<N extends HookName>(name: N, env: HookEnv, ...args: HookArgs[N]): Array<{ source: string; value: unknown }> {
    const spec = HOOK_SPECS[name] as HookSpec;
    if (spec === undefined) throw new Error(`unknown codex hook "${String(name)}"`);
    return (this.#impls.get(name) ?? []).map((r) => ({ source: r.source, value: r.impl(env, ...(args as unknown[])) }));
  }

  /** Call any hook by name with its own combination (tools and tests; ported sites use the typed methods). */
  call<N extends HookName>(name: N, env: HookEnv, ...args: HookArgs[N]): unknown {
    const kind = HOOK_SPECS[name].kind as HookKind;
    const method = kind === 'min_positive' ? 'minPositive' : kind;
    const self = this as unknown as Record<string, (n: HookName, e: HookEnv, ...a: unknown[]) => unknown>;
    return self[method].call(this, name, env, ...(args as unknown[]));
  }
}

/** Every hook name, sorted. */
export const HOOK_NAMES: readonly HookName[] = Object.keys(HOOK_SPECS).sort() as HookName[];
