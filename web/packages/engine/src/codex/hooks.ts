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

import { HOOK_SPECS } from './hook-sites.generated.ts';
import type { HookArgs, HookKind, HookKinds, HookResult, HookSpec } from './hook-sites.generated.ts';
import type { Change } from '../core/diff.ts';
import type { EngineContext } from '../engine/context.ts';

export { HOOK_SPECS };
export type { Dict, HookArgs, HookKind, HookKinds, HookResult, HookSpec } from './hook-sites.generated.ts';

export type HookName = keyof HookArgs;

/** The hooks whose implementations combine as `K`. */
export type HooksOfKind<K extends HookKind> = { [N in HookName]: HookKinds[N] extends K ? N : never }[HookName];

/** What every implementation receives first: the injected context and the live state (Godot read GameState globally). */
export interface HookEnv {
  readonly ctx: EngineContext;
  readonly state: { [key: string]: any };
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
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

export class CodexHooks {
  readonly #impls = new Map<HookName, Registered[]>();

  /** Add an implementation (Phase 3). Call order = registration order. */
  register<N extends HookName>(name: N, impl: HookImpl<N>, source = ''): this {
    if (!(name in HOOK_SPECS)) throw new Error(`unknown codex hook "${String(name)}"`);
    const list = this.#impls.get(name) ?? [];
    list.push({ impl: impl as Registered['impl'], source });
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

  #list(name: HookName, kind: HookKind): Registered[] {
    const spec = HOOK_SPECS[name] as HookSpec;
    if (spec === undefined) throw new Error(`unknown codex hook "${String(name)}"`);
    if (spec.kind !== kind) throw new Error(`codex hook "${String(name)}" combines as "${spec.kind}", not "${kind}"`);
    return this.#impls.get(name) ?? [];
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
    return neutralCopy(HOOK_SPECS[name].neutral) === true;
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

  /** Call any hook by name with its own combination (tools and tests; ported sites use the typed methods). */
  call<N extends HookName>(name: N, env: HookEnv, ...args: HookArgs[N]): unknown {
    const kind = HOOK_SPECS[name].kind as HookKind;
    const self = this as unknown as Record<HookKind, (n: HookName, e: HookEnv, ...a: unknown[]) => unknown>;
    return self[kind].call(this, name, env, ...(args as unknown[]));
  }
}

/** Every hook name, sorted. */
export const HOOK_NAMES: readonly HookName[] = Object.keys(HOOK_SPECS).sort() as HookName[];
