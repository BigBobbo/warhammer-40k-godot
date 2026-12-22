// Install the AI on an engine context (AI4): Godot's AIPlayer answers three kinds of
// questions the engine asks while an action runs, so a host that dispatches actions
// before an AiDriver exists (a what-if option, a scripted prefix) installs them first:
//   engine.windowDecider                     stratagem windows (AIDecisionMaker.decide_window_stratagem)
//   engine.decider                           in-action decisions (when-drawn secondary interactions, ...)
//   services.SecondaryInteractionResponder   the Command phase's pending-card responder, backed by engine.decider
// Each is set only where the context has none (`force` replaces them).

import type { EngineContext } from '@w40k/engine/engine';
import type { LoadoutContext } from '@w40k/engine/data';
import type { AiData } from '../data.ts';
import type { AbilityEffectsTable } from '../eval/abilities.ts';
import type { AiLogger, AiMemory } from '../memory.ts';
import { AiDecider } from '../reactive/decider.ts';
import { AiWindowDecider } from '../reactive/window-decider.ts';
import { aiInteractionResponder } from './secondary-responder.ts';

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
  return engine;
}
