// Codex prompts: the per-faction decision prompts the core prompt (../prompt.ts)
// asks for (session Z3b; core owned by Y5, each codex file by its codex owner).
//   offerOptions   a stratagem-window card's options for one target, when the
//                  faction renders its cards differently ({null} = the core's)
//   phaseRequests  prompts for codex-only phase actions (Combat Doctrines,
//                  Howling Onslaught, UNLEASH THE LIONS, …); the action types in
//                  `consumes` are then not classified by the core's dialog table.
//   formationOption  a FormationsDeclarationDialog row the faction renders as its own
//                  section (SW UNIT SPLITS); those rows come first, as Godot builds them.

import type { Action, EngineContext } from '@w40k/engine/core';
import type { DecisionRequest, PromptOption } from '../prompt.ts';
import type { Dict, State } from '../model.ts';
import { CUSTODES_PROMPTS } from './custodes.ts';
import { SPACE_WOLVES_PROMPTS } from './space-wolves.ts';
import { SPACE_MARINES_PROMPTS } from './astartes.ts';
import { ORKS_PROMPTS } from './orks.ts';

export interface OfferArgs {
  state: State;
  player: number;
  windowId: string;
  offer: Dict;
  target: Dict;
  /** The core's group heading ("name · cost"). */
  group: string;
  /** The core's label for the target. */
  base: string;
  /** The core's option builder (variant id, label, optional secondary choice). */
  make(variant: string, label: string, secondary?: Dict): PromptOption;
}

export interface CodexPrompts {
  faction: string;
  offerOptions?(a: OfferArgs): PromptOption[] | null;
  /** Action types whose offers this module turns into prompts. */
  consumes?: readonly string[];
  phaseRequests?(ctx: EngineContext, state: State, offers: readonly Dict[]): DecisionRequest[];
  formationOption?(state: State, option: PromptOption): PromptOption | null;
}

export const CODEX_PROMPTS: readonly CodexPrompts[] = [CUSTODES_PROMPTS, SPACE_WOLVES_PROMPTS, SPACE_MARINES_PROMPTS, ORKS_PROMPTS];

/**
 * A card target's secondary pick (Main._on_window_stratagem_selected, Main.gd:16420-16446: the second
 * unit / objective is asked for after the card — StratagemTargetDialog / StratagemChoiceDialog — and
 * sent as context.secondary_id): one option per choice, labelled "target → choice". null when the target
 * has no secondary options (Godot then dispatches without one).
 */
export function secondaryOptions(a: OfferArgs): PromptOption[] | null {
  const sec = a.target.secondary;
  const opts = sec !== null && typeof sec === 'object' ? ((sec as Dict).options ?? []) as Dict[] : [];
  if (opts.length === 0) return null;
  return opts.map((o) => a.make('', `${a.base} → ${String(o.label ?? o.id ?? '')}`, o));
}

/**
 * The first codex module's options for this window card target; else, for ANY card whose target carries a
 * secondary choice and no variants (e.g. the faction_ac_* objective picks of IMPENETRABLE BASTION / VICTORY
 * BEFORE DEATH), one option per secondary — Godot's StratagemDialog asks the secondary for every offer
 * (Main._on_window_stratagem_selected, Main.gd:16420-16446); else null (the core renders it).
 */
export function codexOfferOptions(a: OfferArgs): PromptOption[] | null {
  for (const m of CODEX_PROMPTS) {
    const r = m.offerOptions?.(a) ?? null;
    if (r !== null) return r;
  }
  const variants = Array.isArray(a.target.variants) ? (a.target.variants as unknown[]) : [];
  return variants.length === 0 ? secondaryOptions(a) : null;
}

/**
 * The Formations rows with the codex sections restyled and first (FormationsDeclarationDialog.gd:102-108:
 * the codex sections — SW splits, SM grants — are built before leaders / warlord / transports / reserves).
 */
export function codexFormationOptions(state: State, options: readonly PromptOption[]): PromptOption[] {
  const codex: PromptOption[] = [];
  const core: PromptOption[] = [];
  for (const o of options) {
    let r: PromptOption | null = null;
    for (const m of CODEX_PROMPTS) {
      r = m.formationOption?.(state, o) ?? null;
      if (r !== null) break;
    }
    if (r !== null) codex.push(r);
    else core.push(o);
  }
  return [...codex, ...core];
}

/** The codex modules' prompts for the phase's offers, and the action types they took. */
export function codexPhaseRequests(ctx: EngineContext, state: State, offers: readonly Dict[]): { requests: DecisionRequest[]; consumed: Set<string> } {
  const requests: DecisionRequest[] = [];
  const consumed = new Set<string>();
  for (const m of CODEX_PROMPTS) {
    const types = new Set(m.consumes ?? []);
    const mine = offers.filter((a) => types.has(String(a.type ?? '')));
    if (mine.length === 0 || m.phaseRequests === undefined) continue;
    for (const t of types) consumed.add(t);
    requests.push(...m.phaseRequests(ctx, state, mine));
  }
  return { requests, consumed };
}

export { CUSTODES_PROMPTS, STEP_ROUTES, custodesStepRoute } from './custodes.ts';
export type { CustodesStep } from './custodes.ts';
export { SPACE_WOLVES_PROMPTS } from './space-wolves.ts';
export { SPACE_MARINES_PROMPTS } from './astartes.ts';

// ── dynamic registry (Y5): modules registered at run time (hosts, tests, factions without a static
// entry in CODEX_PROMPTS). requests(ctx, state) are shown after the stratagem window and secondary
// interactions; fromResult is tried before the core result prompts; a throwing module is skipped.

export interface CodexPromptModule {
  /** Faction / module id (unique). */
  id: string;
  /** Decisions pending in this state (shown after the stratagem window and secondary interactions). */
  requests?(ctx: EngineContext, state: State): DecisionRequest[];
  /** A decision a dispatch result asks for (tried before the core result prompts). */
  fromResult?(ctx: EngineContext, state: State, action: Action, result: Dict): DecisionRequest | null;
}

const modules = new Map<string, CodexPromptModule>();

export function registerCodexPrompts(m: CodexPromptModule): void {
  modules.set(m.id, m);
}

export function unregisterCodexPrompts(id: string): void {
  modules.delete(id);
}

export function codexPromptModules(): CodexPromptModule[] {
  return [...modules.values()];
}

/** Every registered module's pending requests; a module that throws is skipped and logged once per call. */
export function codexRequests(ctx: EngineContext, state: State): DecisionRequest[] {
  const out: DecisionRequest[] = [];
  for (const m of modules.values()) {
    if (m.requests === undefined) continue;
    try {
      out.push(...m.requests(ctx, state));
    } catch (e) {
      console.warn(`[ui-kit codex] ${m.id}.requests failed:`, e);
    }
  }
  return out;
}

export function codexRequestFromResult(ctx: EngineContext, state: State, action: Action, result: Dict): DecisionRequest | null {
  for (const m of modules.values()) {
    if (m.fromResult === undefined) continue;
    try {
      const r = m.fromResult(ctx, state, action, result);
      if (r !== null) return r;
    } catch (e) {
      console.warn(`[ui-kit codex] ${m.id}.fromResult failed:`, e);
    }
  }
  return null;
}
