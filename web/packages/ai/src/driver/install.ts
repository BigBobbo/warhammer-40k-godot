// Install the AI on an engine context (AI4): Godot's AIPlayer answers three kinds of
// questions the engine asks while an action runs, so a host that dispatches actions
// before an AiDriver exists (a what-if option, a scripted prefix) installs them first:
//   engine.windowDecider                     stratagem windows (AIDecisionMaker.decide_window_stratagem)
//   engine.decider                           in-action decisions (when-drawn secondary interactions, ...)
//   services.SecondaryInteractionResponder   the Command phase's pending-card responder, backed by engine.decider
//   services.AIDecisionMaker                 AIDecisionMaker helpers a phase calls for an AI seat:
//     .computeDisembarkPositions               _compute_disembark_positions (READIED BRAWLERS' AI set-up, Z1)
// Each is set only where the context has none (`force` replaces them).

import type { EngineContext } from '@w40k/engine/engine';
import type { LoadoutContext } from '@w40k/engine/data';
import type { AiData } from '../data.ts';
import type { AbilityEffectsTable } from '../eval/abilities.ts';
import type { AiLogger, AiMemory } from '../memory.ts';
import { createAiMemory } from '../memory.ts';
import { AiDecider } from '../reactive/decider.ts';
import { AiWindowDecider } from '../reactive/window-decider.ts';
import { aiInteractionResponder } from './secondary-responder.ts';
import { createAiContext } from '../context.ts';
import { enginePorts } from '../ports/engine.ts';
import { computeDisembarkPositions } from '../phases/disembark.ts';
import type { State } from '@w40k/engine/core';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

export interface InstallAiOptions {
  mem: AiMemory;
  data: AiData;
  abilityEffects: AbilityEffectsTable;
  loadout: LoadoutContext;
  isAi?: (player: number) => boolean;
  log?: AiLogger;
  /** Also install the window decider (default true). */
  windowDecider?: boolean;
  /** Replace what the context already has (default false). */
  force?: boolean;
}

export function installAi(engine: EngineContext, o: InstallAiOptions): EngineContext {
  const base = { mem: o.mem, data: o.data, abilityEffects: o.abilityEffects, loadout: o.loadout, engine, log: o.log };
  if ((o.windowDecider ?? true) && (o.force === true || engine.windowDecider === null || engine.windowDecider === undefined)) {
    engine.windowDecider = new AiWindowDecider(base);
  }
  if (o.force === true || engine.decider === null || engine.decider === undefined) {
    engine.decider = new AiDecider({ ...base, isAi: o.isAi });
  }
  if (o.force === true || engine.services.SecondaryInteractionResponder === undefined) {
    engine.services.SecondaryInteractionResponder = aiInteractionResponder(engine.decider!);
  }
  installAiServices(engine, o);
  return engine;
}

export interface InstallAiServicesOptions {
  /** AI memory (default: a fresh one; computeDisembarkPositions reads no memory, cache or RNG). */
  mem?: AiMemory;
  data: AiData;
  abilityEffects: AbilityEffectsTable;
  loadout: LoadoutContext;
  log?: AiLogger;
  /** Replace what the context already has (default false). */
  force?: boolean;
}

/**
 * Only the AIDecisionMaker statics the ENGINE calls inside an action (ctx.services.AIDecisionMaker):
 * a context that hosts the game while the AI plays elsewhere (a room's authoritative engine, the AI
 * in a seat / worker of its own) still resolves the AI-owned steps Godot's host computes with
 * AIDecisionMaker (READIED BRAWLERS' assault disembark: _compute_disembark_positions), without an
 * AI decider or window decider.
 */
export function installAiServices(engine: EngineContext, o: InstallAiServicesOptions): EngineContext {
  const services = engine.services as { AIDecisionMaker?: unknown };
  if (o.force !== true && services.AIDecisionMaker !== undefined) return engine;
  const mem = o.mem ?? createAiMemory();
  const base = { mem, data: o.data, abilityEffects: o.abilityEffects, loadout: o.loadout, engine, log: o.log };
  services.AIDecisionMaker = {
    // the AI context over the state the phase hands in (its ports read that state)
    computeDisembarkPositions: (unit: Dict, transport: Dict, units: Dict, player: number, state: Dict) =>
      computeDisembarkPositions(createAiContext({ ...base, state: state as State, ports: enginePorts(engine, state as State, o.loadout) }), unit, transport, units, player, state),
  };
  return engine;
}
