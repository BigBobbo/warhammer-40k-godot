// The real-game scenario, BROWSER-SAFE: the engine context exactly as the
// replayer builds it in engine mode (C1's createEngineContext: the registry of
// every ported phase handler, every codex module, the mission core hooks, the
// core turn-ending hooks, live stratagem rules, seats from meta.game_config)
// over the ctx.data tables the HOST passes, with the play-out's
// KeyedSeedSource as ctx.seeds. Phases register themselves in engineRegistry
// (src/replay/registry.ts) as they land, so this scenario plays whatever is
// ported.
//
// Data: Node hosts use @w40k/sim/game-node (createNodeGameScenario, the
// generated files read from disk); browser hosts load them with
// loadEngineData(url) (fetch) and pass `data`.
//
// The policies are injected (pull-style createPolicies, or driver mode: the
// AI4 AiDriver through `drive`). A phase without a handler leaves the game in
// that phase and the play-out ends with stop "stuck" or "error"
// (AiNotPortedError / UnportedRuleError), reported in summary.errors.

import type { Action, EngineContext, State } from '@w40k/engine/core';
import type { ContextParts, EngineData } from '@w40k/engine/engine';
import { ENGINE_DATA_FILES, createEngineContext, engineDataFromJson } from '@w40k/engine/engine-context';
import type { EngineDataFile } from '@w40k/engine/engine-context';
import type { Scenario } from './scenario.ts';

export interface GameScenarioOptions {
  /** The ctx.data tables (engineDataFromJson over the generated files). */
  data: EngineData;
  id?: string;
  /** Pull-style policies, or: */
  createPolicies?: Scenario['createPolicies'];
  /** Driver mode: the AI4 AiDriver loop, submitting through env.dispatch (see Scenario.drive). */
  drive?: Scenario['drive'];
  legalActions?: (ctx: EngineContext, state: State, player: number) => Action[];
  actor?: Scenario['actor'];
  prepare?: Scenario['prepare'];
  beforeDispatch?: Scenario['beforeDispatch'];
  /** Extra context parts per play-out (decider, windowDecider, seats, logger, ...). `seeds` is always the sim's. */
  contextParts?: (state: State) => Partial<Omit<ContextParts, 'seeds' | 'registry'>>;
}

export function createGameScenario(o: GameScenarioOptions): Scenario {
  const sc: Scenario = {
    id: o.id ?? 'w40k',
    createContext(seeds, state) {
      return createEngineContext(o.data, { initialState: state }, { ...(o.contextParts?.(state) ?? {}), seeds });
    },
  };
  if (o.createPolicies) sc.createPolicies = o.createPolicies;
  if (o.drive) sc.drive = o.drive;
  if (!o.createPolicies && !o.drive) throw new Error('createGameScenario: give createPolicies or drive');
  if (o.legalActions) sc.legalActions = o.legalActions;
  if (o.actor) sc.actor = o.actor;
  if (o.prepare) sc.prepare = o.prepare;
  if (o.beforeDispatch) sc.beforeDispatch = o.beforeDispatch;
  return sc;
}

/** The engine's ctx.data tables from a URL that serves the generated files (browser hosts: `${base}${file}`). */
/** Where the engine's generated data files are served: a URL prefix (+ file name), or one URL per file (bundler-hashed assets). */
export type EngineDataUrls = string | { readonly [file: string]: string };

export async function loadEngineData(base: EngineDataUrls, fetchFn: (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> = (u) => fetch(u)): Promise<EngineData> {
  const urlOf = (f: string): string => {
    if (typeof base === 'string') return `${base}${f}`;
    const u = base[f];
    if (u === undefined) throw new Error(`loadEngineData: no URL for ${f}`);
    return u;
  };
  const files = await Promise.all(
    ENGINE_DATA_FILES.map(async (f) => {
      const url = urlOf(f);
      const r = await fetchFn(url);
      if (!r.ok) throw new Error(`loadEngineData: ${url} -> ${r.status}`);
      return [f, await r.json()] as const;
    }),
  );
  return engineDataFromJson(Object.fromEntries(files) as { [F in EngineDataFile]: unknown });
}

export { ENGINE_DATA_FILES };
