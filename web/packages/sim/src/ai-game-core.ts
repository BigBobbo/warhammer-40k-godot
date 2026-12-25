// The real game played by the AI (AI4's AiDriver), host-independent: the
// ctx.data tables, the AI data and the driver modules are given, so the same
// scenario runs in Node (ai-game.ts: data from disk, driver loaded at run
// time) and in browser Web Workers (ai-game-browser.ts: data fetched by URL,
// driver imported statically). The drive() body is ai-game.ts's, unchanged:
//
// Per play-out, as AI4 specified: ONE AiMemory shared by the driver, the
// window decider and the in-action decider, seeded from the play-out seed
// (aiSeed(seed, 0)); every submit goes through env.dispatch; both seats are AI.
// AI4 e89b51e: the context gets the AI installed when it is created
// (installAi: window decider, in-action decider, the Command phase's
// secondary-card responder), so a what-if option's own actions (e.g. a
// hand-ended Command phase) already have them; drive() reuses that memory.

import type { Action, DispatchResult, EngineContext, State } from '@w40k/engine/core';
import type { LoadoutContext } from '@w40k/engine/data';
import type { EngineData } from '@w40k/engine/engine';
import { configLayers } from '@w40k/ai/data';
import type { AiData } from '@w40k/ai/data';
import { createAiMemory } from '@w40k/ai/memory';
import type { AiMemory } from '@w40k/ai/memory';
import { loadConfigOverrides } from '@w40k/ai/params';
import { setAiSeed } from '@w40k/ai/rng';
import type { AbilityEffectsTable } from '@w40k/ai/eval/abilities';
import { createGameScenario } from './game.ts';
import { aiSeed } from './seeds.ts';
import type { Scenario } from './scenario.ts';

export interface DeciderOptions {
  mem: AiMemory;
  data: AiData;
  abilityEffects: AbilityEffectsTable;
  loadout: LoadoutContext;
  engine: EngineContext;
}

/** AI4's driver classes (@w40k/ai/driver/loop, reactive/window-decider, reactive/decider). */
export interface DriverModules {
  AiDriver: new (o: DeciderOptions & { state: State; dispatch: (a: Action) => DispatchResult; maxSteps?: number; beforeSubmit?: (s: State) => void }) => { start(): void; runGame(): { stopped: string } };
  AiWindowDecider: new (o: DeciderOptions) => NonNullable<EngineContext['windowDecider']>;
  AiDecider: new (o: DeciderOptions) => NonNullable<EngineContext['decider']>;
  /** @w40k/ai/driver/install (AI4 e89b51e): install the AI on a context at creation; absent = installed in drive(). */
  installAi?: (engine: EngineContext, o: Omit<DeciderOptions, 'engine'> & { isAi?: (player: number) => boolean }) => EngineContext;
}

export interface AiGameOptions {
  id?: string;
  /** Godot's UI token-loadout stamping before every submit (only for parity with recorded Godot games). Default false. */
  stampLoadout?: boolean;
  /** Safety bound on driver steps per play-out. */
  maxSteps?: number;
}

export interface AiGameInputs extends AiGameOptions {
  /** The engine's ctx.data tables (nodeGameData / loadEngineData). */
  data: EngineData;
  aiData: AiData;
  driver: DriverModules;
  /** applyTokenLoadoutStamping, when stampLoadout. */
  stamp?: ((s: State) => unknown) | null;
}

export function createAiGameScenarioFrom(o: AiGameInputs): Scenario {
  const mods = o.driver;
  const data = o.aiData;
  const stamp = o.stampLoadout ? (o.stamp ?? null) : null;
  // The memory of each play-out's context (installAi at createContext; drive() reuses it).
  const memOf = new WeakMap<EngineContext, AiMemory>();
  const deciderOptions = (engine: EngineContext, mem: AiMemory): DeciderOptions => ({
    mem,
    data,
    abilityEffects: (engine.data.abilityTables as { ABILITY_EFFECTS: AbilityEffectsTable }).ABILITY_EFFECTS,
    loadout: engine.data.loadout as LoadoutContext,
    engine,
  });
  const sc = createGameScenario({
    data: o.data,
    id: o.id ?? 'w40k-ai',
    // Both seats AI, except while a what-if option's actions are applied (holdAi: human, as the builder).
    contextParts: () => {
      const seats: HeldSeats = { held: false, isAi: () => !seats.held, networked: false };
      return { seats };
    },
    drive(env) {
      const engine = env.ctx;
      let mem = memOf.get(engine);
      if (mem === undefined) {
        mem = createAiMemory();
        loadConfigOverrides(mem, configLayers(data));
      }
      setAiSeed(mem, env.aiSeed(0));
      const opts = deciderOptions(engine, mem);
      if (!mods.installAi) {
        engine.windowDecider = new mods.AiWindowDecider(opts);
        engine.decider = new mods.AiDecider(opts);
      }
      const drv = new mods.AiDriver({
        ...opts,
        state: env.state,
        dispatch: env.dispatch,
        beforeSubmit: stamp ? (s) => void stamp(s) : undefined,
        maxSteps: o.maxSteps,
      });
      if (env.startPhase) drv.start();
      const r = drv.runGame();
      return r.stopped === 'game_over' ? undefined : r.stopped;
    },
  });
  if (mods.installAi) {
    const install = mods.installAi;
    const create = sc.createContext.bind(sc);
    sc.createContext = (seeds, state) => {
      const engine = create(seeds, state);
      const mem = createAiMemory();
      loadConfigOverrides(mem, configLayers(data));
      // A what-if option's actions run before drive(): seed their AI decisions from the play-out
      // seed too (SIM cfaed43c; the same value drive() sets, so baselines are unchanged).
      setAiSeed(mem, aiSeed(seeds.base, 0));
      memOf.set(engine, mem);
      const { engine: _e, ...rest } = deciderOptions(engine, mem);
      const seats = engine.seats as Partial<HeldSeats>;
      install(engine, { ...rest, isAi: () => seats.held !== true });
      return engine;
    };
  }
  sc.holdAi = (ctx, held) => {
    const seats = ctx.seats as Partial<HeldSeats>;
    if (typeof seats.held === 'boolean') seats.held = held;
  };
  return sc;
}

/** The AI scenario's seats: AI unless `held` (a what-if option's actions are being applied). */
interface HeldSeats {
  held: boolean;
  isAi: (player: number) => boolean;
  networked: boolean;
}
