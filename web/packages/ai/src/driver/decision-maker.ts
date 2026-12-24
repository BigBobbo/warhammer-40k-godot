// AB-SEAT (AIPlayer._seat_dm / _dm(player), BasePhase._ai_dm): an optional per-seat
// decision maker VERSION, for old-vs-new AI benchmarks (tools/ai_lab/ai_versions.py).
// Godot installs a copy of AIDecisionMaker.gd from a git ref (class_name removed, so it
// keeps its own static caches, profile and RNG); only the per-player decision entry points
// route through _dm(): decide, the reactive evaluators, decide_window_stratagem and
// clear_movement_intent. Shared helpers, the in-action decider, thinking steps and the
// K-card suggestion stay on the current decision maker.
//
// Here a seat decision maker is the same entry points taken from a copy of this package's
// src/ (web/tools/ai-lab/seat-dm.ts loads one), with its own AiMemory (its caches, config
// and RNG) and its own AiContext over the same state, engine and ports. No seat decision
// maker: CURRENT_DM with the driver's own context, so nothing changes.

import type { AiContext, AiContextOptions } from '../context.ts';
import type { Dict } from '../gd.ts';
import { decide } from '../decide.ts';
import { decideWindowStratagem } from '../reactive/window.ts';
import {
  evaluateCommandRerollAdvance,
  evaluateCommandRerollBattleshock,
  evaluateCommandRerollCharge,
  evaluateCounterOffensive,
  evaluateEpicChallenge,
  evaluateFireOverwatch,
  evaluateRapidIngress,
  evaluateReactiveStratagem,
} from '../reactive/evaluators.ts';
import { clearMovementIntent } from '../eval/turn-plan.ts';

/** The entry points AIPlayer / BasePhase call through _dm(player). */
export interface DecisionMakerEntryPoints {
  decide: typeof decide;
  decideWindowStratagem: typeof decideWindowStratagem;
  evaluateReactiveStratagem: typeof evaluateReactiveStratagem;
  evaluateFireOverwatch: typeof evaluateFireOverwatch;
  evaluateRapidIngress: typeof evaluateRapidIngress;
  evaluateCounterOffensive: typeof evaluateCounterOffensive;
  evaluateEpicChallenge: typeof evaluateEpicChallenge;
  evaluateCommandRerollCharge: typeof evaluateCommandRerollCharge;
  evaluateCommandRerollAdvance: typeof evaluateCommandRerollAdvance;
  evaluateCommandRerollBattleshock: typeof evaluateCommandRerollBattleshock;
  clearMovementIntent: typeof clearMovementIntent;
}

export interface SeatDecisionMaker extends DecisionMakerEntryPoints {
  /** AIPlayer: "AB-SEAT P%d plays with %s" (the copy's path). */
  readonly label: string;
  /** The copy's context for these options (its own memory replaces opts.mem). */
  context(opts: AiContextOptions): AiContext;
}

/** The current decision maker (AIDecisionMaker): this package's own entry points. */
export const CURRENT_DM: DecisionMakerEntryPoints = {
  decide,
  decideWindowStratagem,
  evaluateReactiveStratagem,
  evaluateFireOverwatch,
  evaluateRapidIngress,
  evaluateCounterOffensive,
  evaluateEpicChallenge,
  evaluateCommandRerollCharge,
  evaluateCommandRerollAdvance,
  evaluateCommandRerollBattleshock,
  clearMovementIntent,
};

/** Per-seat decision makers (AIPlayer._seat_dm); a seat that has none plays with CURRENT_DM. */
export type SeatDecisionMakers = Partial<Record<number, SeatDecisionMaker>>;

/** A decision maker and the context its calls get. */
export interface DmCall {
  dm: DecisionMakerEntryPoints;
  c: AiContext;
}

/**
 * _dm(player) with its context: the seat's copy (its context over `state`, cached per
 * state object) or the current decision maker with `current`.
 */
export function seatDmResolver(seats: SeatDecisionMakers | undefined, optsFor: (state: Dict) => AiContextOptions) {
  const cache = new Map<number, { state: Dict; c: AiContext }>();
  return (player: number, current: AiContext, state: Dict): DmCall => {
    const seat = seats?.[player];
    if (seat === undefined) return { dm: CURRENT_DM, c: current };
    const hit = cache.get(player);
    if (hit !== undefined && hit.state === state) return { dm: seat, c: hit.c };
    const c = seat.context(optsFor(state));
    cache.set(player, { state, c });
    return { dm: seat, c };
  };
}
