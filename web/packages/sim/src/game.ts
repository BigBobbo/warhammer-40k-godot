// NODE-ONLY for now: engineContextFor (src/replay/engine-context.ts) loads the
// full ctx.data table set with node:fs (replay/node-data.ts), so this module is
// kept out of the '@w40k/sim' index (browser bundles stay clean). A browser
// what-if needs an engine-side browser-safe context builder (registry + codex
// + mission hooks with injected data); see .llm/whatif-ui-design.md D1.
//
// The real-game scenario: the engine context exactly as the replayer builds it
// in engine mode (engineContextFor: the registry of every ported phase
// handler, every codex module, the mission core hooks, seats from
// meta.game_config) with the play-out's KeyedSeedSource as ctx.seeds.
// Phases register themselves in engineRegistry (src/replay/registry.ts) as
// they land (Y2-Y6), so this scenario plays whatever is ported.
//
// The policies are injected: the AI4 driver (policyFromDriver) once it lands.
// A phase without a handler leaves the game in that phase; the policy then
// has nothing it can do, and the play-out ends with stop "stuck" or "error"
// (AiNotPortedError / UnportedRuleError), reported in summary.errors.

import type { Action, EngineContext, State } from '@w40k/engine/core';
import type { ContextParts } from '@w40k/engine/engine';
import { engineContextFor } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import type { Scenario } from './scenario.ts';

export interface GameScenarioOptions {
  id?: string;
  /** Pull-style policies, or: */
  createPolicies?: Scenario['createPolicies'];
  /** Driver mode: the AI4 AiDriver loop, submitting through env.dispatch (see Scenario.drive). */
  drive?: Scenario['drive'];
  legalActions?: (ctx: EngineContext, state: State, player: number) => Action[];
  actor?: Scenario['actor'];
  prepare?: Scenario['prepare'];
  /** Extra context parts per play-out (decider, windowDecider, data tables, logger, ...). `seeds` is always the sim's. */
  contextParts?: (state: State) => Partial<Omit<ContextParts, 'seeds' | 'registry'>>;
}

export function createGameScenario(o: GameScenarioOptions): Scenario {
  const sc: Scenario = {
    id: o.id ?? 'w40k',
    createContext(seeds, state) {
      const source = { initialState: state } as unknown as ReplaySource;
      return engineContextFor(source, { ...(o.contextParts?.(state) ?? {}), seeds });
    },
  };
  if (o.createPolicies) sc.createPolicies = o.createPolicies;
  if (o.drive) sc.drive = o.drive;
  if (!o.createPolicies && !o.drive) throw new Error('createGameScenario: give createPolicies or drive');
  if (o.legalActions) sc.legalActions = o.legalActions;
  if (o.actor) sc.actor = o.actor;
  if (o.prepare) sc.prepare = o.prepare;
  return sc;
}
