// The Battle Simulator's play-out scenario (Godot autoloads/PlanSimulator.gd, PM-8b): a full AI-vs-AI game with
// a plan (or none) per seat. It is @w40k/sim's AI game (ai-game-core.ts createAiGameScenarioFrom: one AiMemory per
// play-out shared by the driver and the installed deciders, seeded from the play-out seed), plus PlanSimulator's
// _install_plans: each seat's plan installed on that memory after configure (game_config.player<N>_plan, a plan
// path or "none", through plans/apply.ts with the player's own plans on the search path). Kept in the app rather
// than in @w40k/sim (SIM's package) because it reads the game's plan store; it uses only sim's public pieces.
import type { EngineContext, State } from '@w40k/engine/core';
import type { LoadoutContext } from '@w40k/engine/data';
import type { EngineData } from '@w40k/engine/engine';
import { configLayers } from '@w40k/ai/data';
import type { AiData } from '@w40k/ai/data';
import type { AbilityEffectsTable } from '@w40k/ai/eval/abilities';
import { createAiMemory } from '@w40k/ai/memory';
import type { AiMemory } from '@w40k/ai/memory';
import { loadConfigOverrides } from '@w40k/ai/params';
import { setAiSeed } from '@w40k/ai/rng';
import { createAiContext } from '@w40k/ai/context';
import { applyConfiguredPlans } from '@w40k/ai/plans/apply';
import { createGameScenario } from '@w40k/sim/game';
import type { DriverModules } from '@w40k/sim/ai-game-core';
import type { Scenario } from '@w40k/sim';
import { aiSeed } from '@w40k/sim/seeds';
import type { Action } from '@w40k/engine/core';
import type { RecordSink } from './sim-record.ts';

type Dict = { [key: string]: unknown };

export const PLAN_SIM_SCENARIO = 'plan-sim';

export interface PlanSimInputs {
  data: EngineData;
  aiData: AiData;
  driver: DriverModules;
  /** Safety bound on driver steps per game. */
  maxSteps?: number;
  log?: (line: string) => void;
  /** Record the game (sim-record.ts SimRecorder): the state after the phase start, then every dispatch. */
  record?: RecordSink;
}

export function createPlanSimScenario(o: PlanSimInputs): Scenario {
  const mods = o.driver;
  if (!mods.installAi) throw new Error('plan-sim: the driver modules must include installAi (AI4 e89b51e)');
  const install = mods.installAi;
  const memOf = new WeakMap<EngineContext, AiMemory>();
  const deciderOptions = (engine: EngineContext, mem: AiMemory) => ({
    mem,
    data: o.aiData,
    abilityEffects: (engine.data.abilityTables as { ABILITY_EFFECTS: AbilityEffectsTable }).ABILITY_EFFECTS,
    loadout: engine.data.loadout as LoadoutContext,
    engine,
  });
  const sc = createGameScenario({
    data: o.data,
    id: PLAN_SIM_SCENARIO,
    contextParts: () => ({ seats: { isAi: () => true, networked: false } }),
    drive(env) {
      const engine = env.ctx;
      const mem = memOf.get(engine);
      if (mem === undefined) throw new Error('plan-sim: no AI memory for this play-out (createContext did not run)');
      setAiSeed(mem, env.aiSeed(0));
      const rec = o.record;
      const dispatch = rec === undefined ? env.dispatch : (a: Action) => {
        const r = env.dispatch(a);
        if (r.success) rec.dispatched(a, r, env.state);
        return r;
      };
      const drv = new mods.AiDriver({ ...deciderOptions(engine, mem), state: env.state, dispatch, maxSteps: o.maxSteps });
      if (env.startPhase) drv.start();
      rec?.start(env.state);
      const r = drv.runGame();
      return r.stopped === 'game_over' ? undefined : r.stopped;
    },
  });
  const create = sc.createContext.bind(sc);
  sc.createContext = (seeds, state) => {
    const engine = create(seeds, state);
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(o.aiData));
    setAiSeed(mem, aiSeed(seeds.base, 0));
    memOf.set(engine, mem);
    const { engine: _e, ...rest } = deciderOptions(engine, mem);
    install(engine, { ...rest, isAi: () => true });
    // PlanSimulator._install_plans: after configure (a fresh memory), the per-seat plan or "none"
    const gc = ((state.meta as Dict | undefined)?.game_config ?? {}) as Dict;
    const lines = applyConfiguredPlans(createAiContext({ mem, data: o.aiData, abilityEffects: rest.abilityEffects, engine, state: state as State, log: o.log }), gc);
    for (const l of lines) o.log?.(`PlanSimulator: ${l}`);
    return engine;
  };
  return sc;
}
