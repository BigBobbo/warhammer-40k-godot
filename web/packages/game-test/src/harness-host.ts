// A GameHost over the engine scenario harness (Y3b, @w40k/engine/testing/scenarios):
// the harness's ScenarioRun owns the game (fixture load, ScenarioRunner set-up,
// end-of-frame work, Main's Skip-Overwatch policy, AIPlayer seats ticked on
// waits) and plays every engine-level Godot step itself (scenarioStep -> run.step,
// its GDScript interpreter included), so a scenario run through window.__game
// gets the harness's exact step semantics; the driver adds the browser-level
// checks (verify_delivery, error log, screenshots). Node only (the harness reads
// the fixtures from disk): the in-process runner (scripts/run-all.ts) uses it.

import { UnportedRuleError } from '@w40k/engine/phases/setup';
import type { State } from '@w40k/engine/core';
import type { ScenarioRun, ScenarioStep } from '@w40k/engine/testing/scenarios';
import type { Dict, DispatchSummary, GameHost, ScenarioStepOutcome } from './api.ts';

export function harnessHost(run: ScenarioRun): GameHost {
  let selected: string | null = null;
  const state = run.state as State;
  return {
    id: 'engine-harness',
    getState: () => state as Dict,
    dispatch(action: Dict): DispatchSummary {
      const before = Number(state.meta?.phase ?? -1);
      const r = run.execute(action);
      const out: DispatchSummary = { success: Boolean(r.success), phaseBefore: before, phaseAfter: Number(state.meta?.phase ?? -1), changes: Array.isArray(r.changes) ? r.changes.length : 0, events: [] };
      const { success: _s, changes: _c, error, errors, ...rest } = r;
      if (!r.success) {
        if (error !== undefined) out.error = String(error);
        if (Array.isArray(errors)) out.errors = errors.map(String);
      }
      out.result = JSON.parse(JSON.stringify(rest)) as Dict;
      return out;
    },
    availableActions(): Dict[] {
      const h = run.ctx.registry.get(Number(state.meta?.phase)) as { availableActions?: (c: unknown, s: State) => Dict[] } | undefined;
      return h?.availableActions ? h.availableActions(run.ctx, state) : [];
    },
    selectUnit(id: string | null): boolean {
      if (id !== null && !Object.prototype.hasOwnProperty.call(state.units ?? {}, id)) return false;
      selected = id;
      return true;
    },
    selectedUnit: () => selected,
    transitionToPhase: (n: number) => run.transition(n),
    phaseProperty: (name: string) => run.phaseProperty(name),
    scenarioStep(step: Dict): ScenarioStepOutcome {
      try {
        return run.step(step as ScenarioStep);
      } catch (e) {
        if (e instanceof UnportedRuleError) return { status: 'blocked', blockedBy: e.item, error: e.message };
        // The AI driver's NotPortedError (@w40k/ai), matched by name as the harness's runConverted does.
        if ((e as Error).name === 'NotPortedError') return { status: 'blocked', blockedBy: String((e as { site?: string }).site ?? 'ai'), error: (e as Error).message };
        throw e;
      }
    },
  };
}
