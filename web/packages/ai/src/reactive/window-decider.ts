// The AI's WindowDecider (AI4): the engine's window queue calls
// ctx.windowDecider.decide(window, offers, state) for an AI seat
// (BasePhase._ai_decide_window -> AIDecisionMaker.decide_window_stratagem).
// This builds the AiContext over the live state and answers with
// decideWindowStratagem. Godot's AIDecisionMaker is static, so both seats
// share one AiMemory (thinking steps / records land in it, as in Godot).

import type { EngineContext, State } from '@w40k/engine/core';
import type { WindowDecider, WindowDecision, WindowRequest } from '@w40k/engine/engine';
import type { LoadoutContext } from '@w40k/engine/data';
import { createAiContext, type AiContext, type AiContextOptions } from '../context.ts';
import type { AiData } from '../data.ts';
import type { AbilityEffectsTable } from '../eval/abilities.ts';
import type { AiLogger, AiMemory, Dict } from '../memory.ts';
import { enginePorts } from '../ports/engine.ts';
import { CURRENT_DM, type SeatDecisionMakers } from '../driver/decision-maker.ts';
import { defaultWindowCodexAi, type WindowCodexAi } from './codex-ai.ts';

export interface AiWindowDeciderOptions {
  mem: AiMemory;
  data: AiData;
  abilityEffects: AbilityEffectsTable;
  loadout: LoadoutContext;
  /** The engine context the windows are opened in (the decider is installed as its windowDecider). */
  engine: EngineContext;
  log?: AiLogger;
  debug?: AiLogger;
  codexAi?: WindowCodexAi;
  /** Extra / replacement ports (tests, other sessions' wiring). */
  ports?: AiContextOptions['ports'];
  /** Called with every decision (the bundle's ai_window_decisions shape), e.g. to record a game. */
  onDecision?: (rec: Dict) => void;
  /** AB-SEAT (BasePhase._ai_dm): per-seat decision maker versions (src/driver/decision-maker.ts). */
  seatDecisionMakers?: SeatDecisionMakers;
}

export class AiWindowDecider implements WindowDecider {
  readonly o: AiWindowDeciderOptions;
  readonly codexAi: WindowCodexAi;
  seq = 0;

  constructor(o: AiWindowDeciderOptions) {
    this.o = o;
    this.codexAi = o.codexAi ?? defaultWindowCodexAi();
  }

  #options(state: State): AiContextOptions {
    const o = this.o;
    return { mem: o.mem, data: o.data, abilityEffects: o.abilityEffects, engine: o.engine, state, log: o.log, debug: o.debug,
      ports: { ...enginePorts(o.engine, state, o.loadout), ...(o.ports ?? {}) } };
  }

  context(state: State): AiContext {
    return createAiContext(this.#options(state));
  }

  decide(window: WindowRequest, offers: ReadonlyArray<{ [key: string]: unknown }>, state: State): WindowDecision {
    const seat = this.o.seatDecisionMakers?.[window.player];
    // _ai_dm(player): a seat's version gets its own context (its own memory) over the state.
    const c = seat === undefined ? this.context(state) : seat.context(this.#options(state));
    const decision = (seat ?? CURRENT_DM).decideWindowStratagem(c, window.player, window.window_id, offers as Dict[], window.ctx as Dict, this.codexAi) as WindowDecision;
    this.o.onDecision?.({ seq: this.seq++, player: window.player, window_id: window.window_id, phase_type: window.phase_type, offers: structuredClone(offers), ctx: structuredClone(window.ctx), decision: structuredClone(decision) });
    return decision;
  }
}
