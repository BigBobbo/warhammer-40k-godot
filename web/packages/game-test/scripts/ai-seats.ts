// The AIPlayer seats of a Godot scenario, played by AI4's driver (@w40k/ai) and
// plugged into the engine scenario harness (ScenarioAiFactory): the same wiring
// as packages/sim/test/support/scenarios-ai.ts (AiDriver + AiWindowDecider, one
// evaluation per AIPlayer action delay of a wait step, seeded with the
// scenario's rng_seed). Used by scripts/run-all.ts for needs_ai scenarios. When
// AI4's @w40k/ai/seat (AiSeatHost / LocalGame) lands, the browser host plays
// its AI seats through that instead.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AiDriver } from '@w40k/ai/driver/loop';
import { AiWindowDecider } from '@w40k/ai/reactive/window-decider';
import { aiDataFrom, configLayers } from '@w40k/ai/data';
import { createAiMemory } from '@w40k/ai/memory';
import { loadConfigOverrides } from '@w40k/ai/params';
import { setAiSeed } from '@w40k/ai/rng';
import { dispatch } from '@w40k/engine/core';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { nodeLoadoutContext } from '@w40k/engine/replay';
import type { ScenarioAi, ScenarioAiFactory, ScenarioAiHooks, ScenarioUiHooks } from '@w40k/engine/testing/scenarios';
import { createAiContext } from '@w40k/ai/context';
import { computeChargeMove } from '@w40k/ai/move/charge-move';
import { computePileInAction } from '@w40k/ai/move/pile-in';
import { computeConsolidateAction } from '@w40k/ai/move/consolidate';
import { buildBreakdown, requestSuggestion, suggestionDriver } from '@w40k/board/suggest';

type Tables = { data: ReturnType<typeof aiDataFrom>; abilityEffects: unknown };
let cache: Tables | null = null;

function tables(): Tables {
  if (cache === null) {
    const aiDir = dirname(fileURLToPath(import.meta.resolve('@w40k/ai/data')));
    const engineData = dirname(fileURLToPath(import.meta.resolve('@w40k/engine/data')));
    cache = {
      data: aiDataFrom(JSON.parse(readFileSync(join(aiDir, 'data', 'generated', 'ai-data.json'), 'utf8'))),
      abilityEffects: JSON.parse(readFileSync(join(engineData, 'generated', 'abilities-tables.json'), 'utf8')).ABILITY_EFFECTS,
    };
  }
  return cache;
}

/** AIPlayer for the seats meta.game_config makes AI (ctx.seats), seeded with `seed`. */
export function aiSeats(seed: number): ScenarioAiFactory {
  return (ctx: EngineContext, state: State, hooks?: ScenarioAiHooks): ScenarioAi => {
    const { data, abilityEffects } = tables();
    const loadout = nodeLoadoutContext();
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    setAiSeed(mem, seed);
    ctx.windowDecider = new AiWindowDecider({ mem, data, abilityEffects: abilityEffects as never, loadout, engine: ctx });
    // The harness's Game Log hears every AI dispatch (hooks.dispatched; Z1): the driver's default dispatch, observed.
    const driver = new AiDriver({
      engine: ctx, state, mem, data, abilityEffects: abilityEffects as never, loadout,
      // AllocationGroupOverlay's auto mode rolls an AI defender's saves at Done (the harness's savesDone), not AIPlayer.
      uiRollsDefenderSaves: true,
      ...(hooks ? { dispatch: (a: Action) => { const r = dispatch(ctx, state, a); hooks.dispatched(r); return r; } } : {}),
    });
    return {
      tick(evaluations: number): void {
        for (let i = 0; i < evaluations; i++) {
          driver.drainDeferred();
          if (driver.evaluateAndAct() === 'game_over') return;
        }
        driver.drainDeferred();
      },
    };
  };
}

/**
 * AIDecisionMaker._compute_charge_move for the scenario harness (ScenarioUiHooks.chargeMove): AI2's computeChargeMove
 * over an AI context built as AI2's Godot-golden oracle builds it (ai/test/support/cf-oracle.ts cfContext), the AI
 * RNG seeded with the scenario's rng_seed. The snapshot is GameState.create_snapshot() (a copy of the live state).
 */
export function aiChargeMove(seed: number): NonNullable<ScenarioUiHooks['chargeMove']> {
  return (ctx, snapshot, unitId, rolled, targets, player, actionType) => {
    const { data, abilityEffects } = tables();
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    setAiSeed(mem, seed);
    const c = createAiContext({ mem, data, abilityEffects: abilityEffects as never, engine: ctx, state: snapshot });
    return computeChargeMove(c, snapshot as never, unitId, rolled, targets, player, actionType) as never;
  };
}

/**
 * FightController.auto_pile_in_movements (PileInDialog's Auto Pile In): AIDecisionMaker._compute_pile_in_movements +
 * _merge_attached_char_fight_movements — the AI's PILE_IN movements (index keys, "<char unit>:<index>").
 */
export function aiAutoPileIn(seed: number): NonNullable<ScenarioUiHooks['autoPileIn']> {
  return (ctx, snapshot, unitId, player) => {
    const { data, abilityEffects } = tables();
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    setAiSeed(mem, seed);
    const c = createAiContext({ mem, data, abilityEffects: abilityEffects as never, engine: ctx, state: snapshot });
    return (computePileInAction(c, snapshot as never, unitId, player).movements ?? {}) as never;
  };
}

/**
 * FightController.auto_consolidate_movements (ConsolidateDialog's Auto Consolidate): AIDecisionMaker._compute_consolidate_action
 * toward the objective the move selected (12.08 Objective mode) — its movements (index keys).
 */
export function aiAutoConsolidate(seed: number): NonNullable<ScenarioUiHooks['autoConsolidate']> {
  return (ctx, snapshot, unitId, player, forcedObjective) => {
    const { data, abilityEffects } = tables();
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    setAiSeed(mem, seed);
    const c = createAiContext({ mem, data, abilityEffects: abilityEffects as never, engine: ctx, state: snapshot });
    return (computeConsolidateAction(c, snapshot as never, unitId, player, forcedObjective).movements ?? {}) as never;
  };
}

/**
 * Main's K card for the scenario harness (ScenarioUiHooks.suggest): the board's suggestion path (suggest.ts
 * suggestionDriver + requestSuggestion: AIPlayer.request_suggestion, nothing dispatched) and the card's
 * breakdown (buildBreakdown: breakdown_text / full_text / the subtitle).
 */
export function aiSuggest(): NonNullable<ScenarioUiHooks['suggest']> {
  return (ctx, state, focus) => {
    const { data } = tables();
    const drv = suggestionDriver(ctx, state as never, data as never, () => {
      throw new Error('an AI suggestion preview dispatched an action');
    });
    const s = requestSuggestion(drv, focus);
    const b = buildBreakdown(s.decision, s.meta, new Set(), false);
    const f = buildBreakdown(s.decision, s.meta, new Set(), true);
    return { decision: s.decision, meta: s.meta, breakdownText: b.text, fullText: f.text, subtitle: b.subtitle };
  };
}
