// The engine context a recorded game replays with in engine mode, for Node
// hosts (replay CLI, coverage, segments, tests, the simulator's Node runs):
// createEngineContext (context.ts, browser-safe; what the context holds is
// documented there) over every ctx.data table read from src/data/generated
// (node-data.ts). A browser host calls createEngineContext itself with
// engineDataFromJson tables (`@w40k/engine/engine-context`).

import type { createContext } from '../core/registry.ts';
import type { EngineContext } from '../core/registry.ts';
import { nodeEngineData } from './node-data.ts';
import { createEngineContext } from './context.ts';
import type { EngineContextOptions, EngineContextSource } from './context.ts';

export { scriptedWindowDecider } from './context.ts';
export type { EngineContextOptions } from './context.ts';

export function engineContextFor(source: EngineContextSource, parts: Partial<Parameters<typeof createContext>[0]> = {}, opts: EngineContextOptions = {}): EngineContext {
  return createEngineContext(nodeEngineData(), source, parts, opts);
}
