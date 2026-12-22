// The AI's engine Decider (ctx.decider, AI4): decisions Godot's AI takes INSIDE
// an action without recording it (engine DecisionRequest {kind, player, data}).
// Kinds answered:
//   secondary_interaction  data {mission_id, interaction_type, details}
//                          -> SecondaryInteractionAnswer (src/reactive/secondaries.ts)
// Any other kind throws NotPortedError naming it.

import type { Decider, DecisionRequest, EngineContext } from '@w40k/engine/engine';
import type { State } from '@w40k/engine/core';
import type { LoadoutContext } from '@w40k/engine/data';
import { createAiContext, NotPortedError } from '../context.ts';
import type { AiData } from '../data.ts';
import type { AbilityEffectsTable } from '../eval/abilities.ts';
import type { AiLogger, AiMemory, Dict } from '../memory.ts';
import { enginePorts } from '../ports/engine.ts';
import { decideSecondaryInteraction } from './secondaries.ts';

export interface AiDeciderOptions {
  mem: AiMemory;
  data: AiData;
  abilityEffects: AbilityEffectsTable;
  loadout: LoadoutContext;
  engine: EngineContext;
  isAi?: (player: number) => boolean;
  log?: AiLogger;
}

export class AiDecider implements Decider {
  readonly o: AiDeciderOptions;
  constructor(o: AiDeciderOptions) {
    this.o = o;
  }

  decide(state: State, request: DecisionRequest): unknown {
    const o = this.o;
    const isAi = o.isAi ?? ((p: number) => o.engine.seats.isAi(p));
    const c = createAiContext({ mem: o.mem, data: o.data, abilityEffects: o.abilityEffects, engine: o.engine, state, log: o.log, ports: enginePorts(o.engine, state, o.loadout) });
    const d = request.data as Dict;
    switch (request.kind) {
      case 'secondary_interaction':
        return decideSecondaryInteraction(c, isAi, request.player, String(d.mission_id ?? ''), String(d.interaction_type ?? ''), (d.details ?? {}) as Dict);
    }
    throw new NotPortedError('phases (phase_state)', `AI decider for in-action decision kind '${request.kind}' (AI4)`);
  }
}
