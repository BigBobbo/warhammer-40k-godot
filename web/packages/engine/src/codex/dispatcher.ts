// Generic codex stratagem dispatcher (checklist 3.1; stratagems-abilities §2.7
// "Same API as the other 3 dispatchers -> one generic CodexDispatcher").
//
// Godot has four copies of one dispatcher: OrkCodex11e.gd (1-191),
// CustodesCodex11e.gd (1-185), SWCodex11e.gd and SMCodex11e.gd (group A + a
// lazily loaded group B). StratagemManager consults them FIRST, keyed by the
// CSV `csv_id` (never by name), in can_use_stratagem (validate), apply,
// _clear_stratagem_flags (clear), implemented marking (is_implemented) and
// get_window_offers (eligible_targets). A codex row is a stratagem whose
// effects are the single marker {"type": "custom:<codex>"}; handles() is true
// for EVERY codex row, registered or not, so an unregistered row fails loudly
// instead of falling through to a 10e name-keyed handler.
//
// This module is the plug-in point for the stratagem framework (src/stratagems,
// session S): StratagemManager's port calls `codexDispatcherFor(strat)` and,
// when it returns a dispatcher, uses only this interface. A faction's port
// (Phase 3.2/3.3/3.5) fills its groups' rule functions; until then a group
// carries Godot's registry (ids, IMPLEMENTED, AI_KIND) and every rule entry
// point throws UnportedRuleError (the replayer reports `unported_rule`).
//
// Godot mutates state in place in `clear`; here every write is a diff.

import type { Change } from '../core/diff.ts';
import { unported } from '../phases/unported.ts';
import type { HookEnv } from './hooks.ts';

export type Dict = { [key: string]: any };

/** validate() answer: {ok, reason}. */
export interface CodexValidation {
  ok: boolean;
  reason?: string;
  [key: string]: unknown;
}

/** apply() answer: diffs, or {diffs, followup} when the window's phase must run a follow-up (design §3.2). */
export type CodexApplyResult = Change[] | { diffs: Change[]; followup: Dict };

/**
 * One implementation group (OrkCodexFight.gd, CustodesCodexMovement.gd, …):
 * Godot's IDS / IMPLEMENTED / AI_KIND constants plus its handler API. The
 * rule functions are optional until the group is ported.
 */
export interface CodexStratagemGroup {
  /** Godot script name, e.g. "OrkCodexFight". */
  readonly name: string;
  /** csv_ids this group owns, in Godot's IDS order. */
  readonly ids: readonly string[];
  /** Godot's IMPLEMENTED (the registry decides "implemented", never name lists). */
  readonly implemented: { readonly [csvId: string]: boolean };
  /** Godot's AI_KIND (offensive / defensive / utility). */
  readonly aiKind?: { readonly [csvId: string]: string };
  /**
   * The csv_ids whose rules the TS group has ported. When declared, a row Godot implements
   * (IMPLEMENTED) but this list lacks raises UnportedRuleError at its first use (window offer,
   * validate, apply, AI score, ...) instead of answering like an unknown row (e.g. a rule switch
   * falling through to "no targets", which would silently open the window without its offer).
   * Undeclared: every row of a group with its rule functions counts as ported (a group without
   * them already raises).
   */
  readonly ported?: readonly string[];
  eligibleTargets?(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[];
  validate?(env: HookEnv, strat: Dict, player: number, targetUnitId: string, ctx: Dict): CodexValidation;
  apply?(env: HookEnv, strat: Dict, targetUnitId: string, ctx: Dict): CodexApplyResult;
  clear?(env: HookEnv, strat: Dict, unitId: string): Change[];
  /** -1 = the base cost. */
  variantCpCost?(strat: Dict, variantId: string): number;
  variantLabel?(strat: Dict, variantId: string): string;
  allowsBattleShockedTarget?(env: HookEnv, strat: Dict, ctx: Dict): boolean;
  aiScore?(env: HookEnv, strat: Dict, player: number, targetUnitId: string, windowId: string, ctx: Dict): number;
}

export interface CodexDispatcherSpec {
  /** Short key (the stratagems-core.json codex_registries key): ork | custodes | space_wolves | space_marines. */
  key: string;
  /** The dispatcher's name in Godot's "is not registered in the <label> dispatcher" message ("Ork codex", "Codex: Space Marines", …). */
  label: string;
  /** Godot script of the dispatcher (for unported reports). */
  script: string;
  /** effects[0].type of a codex row, e.g. "custom:ork11e". */
  marker: string;
  /** Groups in Godot's _groups() order (group_for_id returns the first owner). */
  groups: readonly CodexStratagemGroup[];
  /** Checklist item that ports the groups' rules (for UnportedRuleError). */
  item: string;
}

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

export class CodexDispatcher {
  readonly key: string;
  readonly label: string;
  readonly script: string;
  readonly marker: string;
  readonly groups: readonly CodexStratagemGroup[];
  readonly item: string;

  constructor(spec: CodexDispatcherSpec) {
    this.key = spec.key;
    this.label = spec.label;
    this.script = spec.script;
    this.marker = spec.marker;
    this.groups = spec.groups;
    this.item = spec.item;
  }

  /** True for every row of this codex (effects marker), registered or not. */
  handles(strat: Dict): boolean {
    const effects = strat?.effects;
    if (!Array.isArray(effects) || effects.length === 0) return false;
    const first = effects[0];
    return first !== null && typeof first === 'object' && !Array.isArray(first) && str(first.type) === this.marker;
  }

  /** The group that owns csv_id, or null. */
  groupForId(csvId: string): CodexStratagemGroup | null {
    for (const g of this.groups) if (g.ids.includes(csvId)) return g;
    return null;
  }

  groupFor(strat: Dict): CodexStratagemGroup | null {
    return this.groupForId(str(strat?.csv_id ?? ''));
  }

  isRegistered(strat: Dict): boolean {
    return this.handles(strat) && this.groupFor(strat) !== null;
  }

  isImplemented(strat: Dict): boolean {
    const g = this.groupFor(strat);
    return g !== null && g.implemented[str(strat?.csv_id ?? '')] === true;
  }

  /** Every registered csv_id, groups in order. */
  allRegisteredIds(): string[] {
    return this.groups.flatMap((g) => [...g.ids]);
  }

  allImplementedIds(): string[] {
    return this.groups.flatMap((g) => Object.keys(g.implemented).filter((k) => g.implemented[k]));
  }

  #need<K extends keyof CodexStratagemGroup>(g: CodexStratagemGroup, fn: K, strat: Dict): NonNullable<CodexStratagemGroup[K]> {
    const f = g[fn];
    if (typeof f !== 'function') unported(this.item, `${g.name}.${String(fn)}`, `${str(strat?.name ?? '?')} (${str(strat?.csv_id ?? '?')})`);
    const csv = str(strat?.csv_id ?? '');
    if (g.ported !== undefined && g.implemented[csv] === true && !g.ported.includes(csv)) {
      unported(this.item, `${g.name} ${str(strat?.name ?? '?')}`, `${csv}: implemented in Godot's ${this.script} registry, no TS rule yet (${String(fn)})`);
    }
    return (f as Function).bind(g) as NonNullable<CodexStratagemGroup[K]>;
  }

  /** Candidate targets for a window offer (implemented rows only). */
  eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
    if (!this.isImplemented(strat)) return [];
    const g = this.groupFor(strat)!;
    const out = this.#need(g, 'eligibleTargets', strat)(env, strat, player, windowId, ctx);
    return Array.isArray(out) ? out : [];
  }

  /** Rule-specific target validation: {ok, reason}. */
  validate(env: HookEnv, strat: Dict, player: number, targetUnitId: string, ctx: Dict): CodexValidation {
    const g = this.groupFor(strat);
    if (g === null) return { ok: false, reason: `${str(strat?.name ?? '?')} is not registered in the ${this.label} dispatcher` };
    if (!this.isImplemented(strat)) return { ok: false, reason: `${str(strat?.name ?? '?')} is not yet mechanically implemented` };
    const v = this.#need(g, 'validate', strat)(env, strat, player, targetUnitId, ctx);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ok: false, reason: 'invalid validate() result' };
    return v;
  }

  /**
   * Apply the effect. An unregistered row applies nothing (Godot logs an
   * ERROR: "no handler registered for codex stratagem … effect NOT applied").
   */
  apply(env: HookEnv, strat: Dict, targetUnitId: string, ctx: Dict): CodexApplyResult {
    const g = this.groupFor(strat);
    if (g === null) {
      env.ctx.logger.error(`${this.script}: no handler registered for codex stratagem ${str(strat?.name ?? '?')} (${str(strat?.csv_id ?? '?')}) — effect NOT applied`);
      return [];
    }
    return this.#need(g, 'apply', strat)(env, strat, targetUnitId, ctx);
  }

  /** Undo the effect's flags when it expires (Godot: in place; here diffs). */
  clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
    const g = this.groupFor(strat);
    if (g === null) return [];
    return this.#need(g, 'clear', strat)(env, strat, unitId);
  }

  /** Effective CP cost, honouring a chosen variant (ctx.variant_id). */
  cpCostFor(strat: Dict, ctx: Dict): number {
    const base = Math.trunc(Number(strat?.cp_cost ?? 1));
    const variant = str(ctx?.variant_id ?? '');
    if (variant === '') return base;
    const g = this.groupFor(strat);
    if (g === null) return base;
    const v = Math.trunc(Number(this.#need(g, 'variantCpCost', strat)(strat, variant)));
    return v >= 0 ? v : base;
  }

  /** Player-facing label of a chosen variant ("" when none or the group has no labels: Godot's optional has_method). */
  variantLabel(strat: Dict, variantId: string): string {
    if (variantId === '') return '';
    const g = this.groupFor(strat);
    if (g === null || typeof g.variantLabel !== 'function') return '';
    return str(g.variantLabel(strat, variantId));
  }

  allowsBattleShockedTarget(env: HookEnv, strat: Dict, ctx: Dict): boolean {
    const g = this.groupFor(strat);
    if (g === null || !this.isImplemented(strat)) return false;
    return Boolean(this.#need(g, 'allowsBattleShockedTarget', strat)(env, strat, ctx));
  }

  /** AI helpers (AIDecisionMaker.decide_window_stratagem; Phase 4). */
  aiKind(strat: Dict): string {
    const g = this.groupFor(strat);
    if (g === null) return 'utility';
    return str(g.aiKind?.[str(strat?.csv_id ?? '')] ?? 'utility');
  }

  aiScore(env: HookEnv, strat: Dict, player: number, targetUnitId: string, windowId: string, ctx: Dict): number {
    const g = this.groupFor(strat);
    if (g === null || !this.isImplemented(strat)) return 0.0;
    return Number(this.#need(g, 'aiScore', strat)(env, strat, player, targetUnitId, windowId, ctx));
  }
}

/**
 * The `apply` hook concatenates diffs; a dispatcher whose apply returned
 * {diffs, followup} (design §3.2) passes the follow-up as ONE marker element
 * {[CODEX_APPLY_FOLLOWUP]: followup} after its diffs (codexApplyAsList), and
 * the stratagem layer splits it back out (splitCodexApply).
 */
export const CODEX_APPLY_FOLLOWUP = '__codex_apply_followup';

/** A dispatcher apply() result as the `apply` hook's list. */
export function codexApplyAsList(r: CodexApplyResult): unknown[] {
  if (Array.isArray(r)) return r;
  return [...(r.diffs ?? []), { [CODEX_APPLY_FOLLOWUP]: r.followup ?? {} }];
}

/** The `apply` hook's list back as {diffs, followup} (the last follow-up marker wins; {} when none). */
export function splitCodexApply(list: readonly unknown[]): { diffs: Change[]; followup: Dict } {
  const diffs: Change[] = [];
  let followup: Dict = {};
  for (const x of list) {
    if (x !== null && typeof x === 'object' && !Array.isArray(x) && Object.hasOwn(x, CODEX_APPLY_FOLLOWUP)) followup = (x as Dict)[CODEX_APPLY_FOLLOWUP] as Dict;
    else diffs.push(x as Change);
  }
  return { diffs, followup };
}

/**
 * StratagemManager's codex lookup: the first dispatcher whose marker the row
 * carries (Godot's order: Orks, Custodes, Space Wolves, Space Marines), or null
 * for a core / legacy row.
 */
export function codexDispatcherFor(strat: Dict, dispatchers: readonly CodexDispatcher[]): CodexDispatcher | null {
  for (const d of dispatchers) if (d.handles(strat)) return d;
  return null;
}
