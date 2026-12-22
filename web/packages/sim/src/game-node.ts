// Node hosts of the real-game scenario: the ctx.data tables read from the
// engine's generated files (same tables as the replayer's engineContextFor).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { EngineData } from '@w40k/engine/engine';
import { ENGINE_DATA_FILES, engineDataFromJson } from '@w40k/engine/engine-context';
import type { EngineDataFile } from '@w40k/engine/engine-context';
import { createGameScenario } from './game.ts';
import type { GameScenarioOptions } from './game.ts';
import type { Scenario } from './scenario.ts';

/** Directory of the engine's generated data files (@w40k/engine/data -> src/data/generated/). */
export function engineGeneratedDir(): string {
  return fileURLToPath(new URL('./generated/', import.meta.resolve('@w40k/engine/data')));
}

let cached: EngineData | null = null;

/** Every ctx.data table, read once per process. */
export function nodeGameData(): EngineData {
  if (cached === null) {
    const dir = engineGeneratedDir();
    const files = Object.fromEntries(ENGINE_DATA_FILES.map((f) => [f, JSON.parse(readFileSync(dir + f, 'utf8'))])) as { [F in EngineDataFile]: unknown };
    cached = engineDataFromJson(files);
  }
  return cached;
}

/** createGameScenario with the tables from disk. */
export function createNodeGameScenario(o: Omit<GameScenarioOptions, 'data'>): Scenario {
  return createGameScenario({ ...o, data: nodeGameData() });
}
