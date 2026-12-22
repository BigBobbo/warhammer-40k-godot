// The codex prompt hook: per-faction files (src/codex/<faction>.ts, owned by
// the faction sessions — Custodes / Space Wolves Z3b, Orks Z1/Z2, Space Marines
// Z5) register prompts the core prompt sources do not know. A module answers
// from the engine state (requests) and/or from a dispatch result
// (fromResult); its options must be actions the engine accepts (use
// forms.ts engineAccepts / engineValidate). Registration is one line in
// src/codex/all.ts: `import './<faction>.ts';`.
//
//   registerCodexPrompts({ id: 'space_wolves', requests(ctx, state) { ... }, fromResult(ctx, state, action, result) { ... } });

import type { Action, EngineContext } from '@w40k/engine/core';
import type { Dict, State } from '../model.ts';
import type { DecisionRequest } from '../prompt.ts';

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
