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
import type { State } from '@w40k/engine/core';
import { aiDataFrom } from '@w40k/ai/data';
import type { AiData } from '@w40k/ai/data';
import { createAiGameScenarioFrom } from './ai-game-core.ts';
import type { AiGameOptions, DriverModules } from './ai-game-core.ts';
import { nodeGameData } from './game-node.ts';
import type { Scenario } from './scenario.ts';

export type { AiGameOptions, DriverModules } from './ai-game-core.ts';

/** AI4's driver is not in this tree yet. */
export class AiDriverMissingError extends Error {
  constructor(cause: string) {
    super(`AI driver not available (AI4 not merged): ${cause}`);
    this.name = 'AiDriverMissingError';
  }
}

type Dict = { [k: string]: unknown };

async function loadDriver(): Promise<DriverModules> {
  // Variable specifiers: these subpaths exist only once AI4 is merged (typed by DriverModules).
  const spec = (s: string): string => s;
  try {
    const [loop, wd, d] = await Promise.all([import(spec('@w40k/ai/driver/loop')), import(spec('@w40k/ai/reactive/window-decider')), import(spec('@w40k/ai/reactive/decider'))]);
    // installAi (AI4 e89b51e): optional, older AI4 trees install in drive().
    const inst = (await import(spec('@w40k/ai/driver/install')).catch(() => null)) as Dict | null;
    return { AiDriver: (loop as Dict).AiDriver, AiWindowDecider: (wd as Dict).AiWindowDecider, AiDecider: (d as Dict).AiDecider, installAi: inst?.installAi } as DriverModules;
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

/** Node host: tables and AI data from disk, the driver loaded at run time (browser host: ai-game-browser.ts). */
export async function createAiGameScenario(o: AiGameOptions = {}): Promise<Scenario> {
  const driver = await loadDriver();
  const stamp = o.stampLoadout ? ((await import('@w40k/engine/replay')) as { applyTokenLoadoutStamping(s: State): unknown }).applyTokenLoadoutStamping : null;
  return createAiGameScenarioFrom({ ...o, data: nodeGameData(), aiData: loadAiData(), driver, stamp });
}

/** ScenarioRef target: {module: '<url of this file>'} (options: AiGameOptions). */
export function createScenario(options?: unknown): Promise<Scenario> {
  return createAiGameScenario((options ?? {}) as AiGameOptions);
}
