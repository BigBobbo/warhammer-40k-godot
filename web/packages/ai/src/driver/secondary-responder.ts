// The Command phase's when-drawn interaction responder (engine
// phases/command/missions-port.ts SecondaryInteractionResponder), backed by the
// AI's Decider: AIPlayer._on_secondary_requires_interaction (AIPlayer.gd:3434-3560)
// answers inside the draw. The engine's draw (Y1, drawMissionsToHand) already asks
// ctx.decider; the Command phase calls this responder for a card still pending
// after a draw (entry draw, 1CP replace, New Orders). It asks the same decider and
// applies a real answer through the missions port's resolve_* calls; {kind: 'none'}
// (no candidate, or a human seat answers) leaves the card pending, as Godot does.

import type { Decider, EngineContext } from '@w40k/engine/engine';
import type { State } from '@w40k/engine/core';
import { commandMissionsOf, type SecondaryInteractionResponder } from '@w40k/engine/phases/command';
import { get, type Dict } from '../gd.ts';

export function aiInteractionResponder(fallback: Decider): SecondaryInteractionResponder {
  return (ctx: EngineContext, state: State, tx, drawer: number, mission: Dict): void => {
    const decider = ctx.decider ?? fallback;
    const ans = decider.decide(state, {
      kind: 'secondary_interaction',
      player: drawer,
      data: { mission_id: String(get(mission, 'id', '')), interaction_type: String(get(mission, 'interaction_type', '')), details: get(mission, 'interaction_details', {}) },
    }) as Dict;
    const port = commandMissionsOf(ctx);
    switch (String(get(ans, 'kind', 'none'))) {
      case 'marked_for_death':
        port.resolve_marked_for_death(ctx, state, tx, drawer, (get(ans, 'alpha_targets', []) as unknown[]).slice(), String(get(ans, 'gamma_target', '')));
        break;
      case 'tempting_target':
        port.resolve_tempting_target(ctx, state, tx, drawer, String(get(ans, 'objective_id', '')));
        break;
      case 'beacon':
        port.resolve_beacon_unit(ctx, state, tx, drawer, String(get(ans, 'unit_id', '')));
        break;
      default:
        break;
    }
  };
}
