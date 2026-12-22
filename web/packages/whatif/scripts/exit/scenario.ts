// Phase 4 exit harness: the 40k scenario the play-outs run (Node workers, and
// browser workers through the node-shims of browser/). Two policies:
//   'legal'  random legal actions from the engine phases' own available-actions
//            queries, both seats human (windows and interactions are actions too) (a handler's availableActions, else the phase sessions'
//            exported functions); a phase without one ends the play-out with
//            "no available-actions source for <PHASE>";
//   'ai'     the AI4 AiDriver in driver mode (@w40k/sim/ai-game), once AI4 is
//            merged; until then the factory throws "AI driver not merged".
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { commandAvailableActions } from '@w40k/engine/phases/command';
import { chargeAvailableActions } from '@w40k/engine/phases/charge';
import { deploymentAvailableActions, firstTurnAvailableActions, formationsAvailableActions, rollOffAvailableActions } from '@w40k/engine/phases/setup';
import { Phase, phaseName } from '@w40k/engine/state';
import { randomPolicy } from '@w40k/sim';
import type { Scenario } from '@w40k/sim';
import { createGameScenario, loadEngineData } from '@w40k/sim/game';
import type { EngineData } from '@w40k/engine/engine';

type Fn = (ctx: EngineContext, state: State) => unknown[];
const EXPORTED: ReadonlyMap<number, Fn> = new Map<number, Fn>([
  [Phase.FORMATIONS, (c, s) => formationsAvailableActions(c, s)],
  [Phase.DEPLOYMENT, (_c, s) => deploymentAvailableActions(s)],
  [Phase.ROLL_OFF, (_c, s) => rollOffAvailableActions(s)],
  [Phase.FIRST_TURN_ROLLOFF, (_c, s) => firstTurnAvailableActions(s)],
  [Phase.COMMAND, (c, s) => commandAvailableActions(c, s)],
  [Phase.CHARGE, (c, s) => chargeAvailableActions(c, s)],
]);

/** The engine's legal actions for the phase (throws when no phase session provides them yet). */
export function legalActions(ctx: EngineContext, state: State): Action[] {
  const phase = Number(state.meta.phase);
  const h = ctx.registry.get(phase) as unknown as { availableActions?: Fn } | undefined;
  if (h === undefined) throw new Error(`no phase handler for ${phaseName(phase) ?? phase}`);
  const fn: Fn | undefined = typeof h.availableActions === 'function' ? (c, s) => h.availableActions!(c, s) : EXPORTED.get(phase);
  if (fn === undefined) throw new Error(`no available-actions source for ${phaseName(phase) ?? phase}`);
  return fn(ctx, state) as Action[];
}

export interface ExitScenarioOptions {
  policy?: 'legal' | 'ai';
  /** Browser workers: URL serving the engine's generated data files (loadEngineData). Node: read from disk. */
  dataUrl?: string;
}

async function engineData(o: ExitScenarioOptions): Promise<EngineData> {
  if (o.dataUrl) return loadEngineData(o.dataUrl);
  const spec = '@w40k/sim/game-node'; // Node only: never bundled into a browser worker
  return ((await import(/* @vite-ignore */ spec)) as { nodeGameData(): EngineData }).nodeGameData();
}

export async function createScenario(options?: unknown): Promise<Scenario> {
  const o = (options ?? {}) as ExitScenarioOptions;
  if (o.policy === 'ai') {
    const spec = '@w40k/sim/ai-game'; // Node only (reads the AI data from disk); rejects until AI4 is merged
    const mod = (await import(/* @vite-ignore */ spec)) as { createAiGameScenario(): Promise<Scenario> };
    return mod.createAiGameScenario();
  }
  return createGameScenario({
    data: await engineData(o),
    id: 'exit-legal',
    // Both seats human: stratagem windows and secondary-card interactions are answered by actions
    // (the phases list them), which the random policy picks like any other.
    contextParts: () => ({ seats: { isAi: () => false, networked: false } }),
    legalActions: (ctx, state) => legalActions(ctx, state),
    createPolicies: () => ({ 1: randomPolicy(), 2: randomPolicy() }),
  });
}
