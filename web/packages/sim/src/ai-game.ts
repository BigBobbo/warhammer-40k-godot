// The real game played by the AI (AI4's AiDriver) in driver mode: what the
// what-if runs. Node host (the tables and the AI data are read from disk);
// a browser host does the same with createGameScenario({ data }) and the AI
// data imported.
//
// Per play-out, as AI4 specified: ONE AiMemory shared by the driver, the
// window decider and the in-action decider (Godot's AIDecisionMaker statics
// are one per process; one AI RNG stream for both seats), seeded from the
// play-out seed (aiSeed(seed, 0)). Every submit goes through env.dispatch
// (keyed dice, horizon, budget). Both seats are AI whatever the root's
// game_config says. The driver's snapshot mode is its default ('view').
//
// The driver modules (@w40k/ai/driver/loop, reactive/*) are loaded at
// runtime: until AI4 is merged, createAiGameScenario rejects with
// AiDriverMissingError (test/ai-game.test.ts checks both cases).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Action, DispatchResult, EngineContext, State } from '@w40k/engine/core';
import type { LoadoutContext } from '@w40k/engine/data';
import { aiDataFrom, configLayers } from '@w40k/ai/data';
import type { AiData } from '@w40k/ai/data';
import { createAiMemory } from '@w40k/ai/memory';
import type { AiMemory } from '@w40k/ai/memory';
import { loadConfigOverrides } from '@w40k/ai/params';
import { setAiSeed } from '@w40k/ai/rng';
import type { AbilityEffectsTable } from '@w40k/ai/eval/abilities';
import { createNodeGameScenario } from './game-node.ts';
import type { Scenario } from './scenario.ts';

/** AI4's driver is not in this tree yet. */
export class AiDriverMissingError extends Error {
  constructor(cause: string) {
    super(`AI driver not available (AI4 not merged): ${cause}`);
    this.name = 'AiDriverMissingError';
  }
}

type Dict = { [k: string]: unknown };
interface DeciderOptions {
  mem: AiMemory;
  data: AiData;
  abilityEffects: AbilityEffectsTable;
  loadout: LoadoutContext;
  engine: EngineContext;
}
interface DriverModules {
  AiDriver: new (o: DeciderOptions & { state: State; dispatch: (a: Action) => DispatchResult; maxSteps?: number; beforeSubmit?: (s: State) => void }) => { start(): void; runGame(): { stopped: string } };
  AiWindowDecider: new (o: DeciderOptions) => NonNullable<EngineContext['windowDecider']>;
  AiDecider: new (o: DeciderOptions) => NonNullable<EngineContext['decider']>;
}

async function loadDriver(): Promise<DriverModules> {
  // Variable specifiers: these subpaths exist only once AI4 is merged (typed by DriverModules above).
  const spec = (s: string): string => s;
  try {
    const [loop, wd, d] = await Promise.all([import(spec('@w40k/ai/driver/loop')), import(spec('@w40k/ai/reactive/window-decider')), import(spec('@w40k/ai/reactive/decider'))]);
    return { AiDriver: (loop as Dict).AiDriver, AiWindowDecider: (wd as Dict).AiWindowDecider, AiDecider: (d as Dict).AiDecider } as DriverModules;
  } catch (e) {
    throw new AiDriverMissingError(e instanceof Error ? e.message : String(e));
  }
}

let aiData: AiData | null = null;
function loadAiData(): AiData {
  // @w40k/ai/data -> packages/ai/src/data.ts; the generated table sits next to it.
  aiData ??= aiDataFrom(JSON.parse(readFileSync(fileURLToPath(new URL('./data/generated/ai-data.json', import.meta.resolve('@w40k/ai/data'))), 'utf8')));
  return aiData;
}

export interface AiGameOptions {
  id?: string;
  /** Godot's UI token-loadout stamping before every submit (only for parity with recorded Godot games). Default false. */
  stampLoadout?: boolean;
  /** Safety bound on driver steps per play-out. */
  maxSteps?: number;
}

export async function createAiGameScenario(o: AiGameOptions = {}): Promise<Scenario> {
  const mods = await loadDriver();
  const data = loadAiData();
  const stamp = o.stampLoadout
    ? ((await import('@w40k/engine/replay')) as { applyTokenLoadoutStamping(s: State): unknown }).applyTokenLoadoutStamping
    : null;
  return createNodeGameScenario({
    id: o.id ?? 'w40k-ai',
    contextParts: () => ({ seats: { isAi: () => true, networked: false } }),
    drive(env) {
      const engine = env.ctx;
      const abilityEffects = (engine.data.abilityTables as { ABILITY_EFFECTS: AbilityEffectsTable }).ABILITY_EFFECTS;
      const loadout = engine.data.loadout as LoadoutContext;
      const mem = createAiMemory();
      loadConfigOverrides(mem, configLayers(data));
      setAiSeed(mem, env.aiSeed(0));
      const opts = { mem, data, abilityEffects, loadout, engine };
      engine.windowDecider = new mods.AiWindowDecider(opts);
      engine.decider = new mods.AiDecider(opts);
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
}

/** ScenarioRef target: {module: '<url of this file>'} (options: AiGameOptions). */
export function createScenario(options?: unknown): Promise<Scenario> {
  return createAiGameScenario((options ?? {}) as AiGameOptions);
}
