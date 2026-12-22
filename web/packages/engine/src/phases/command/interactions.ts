// When-drawn secondary interactions raised while the Command phase draws
// (entry draw, 1CP replace, New Orders): Godot's SecondaryMissionManager emits
// when_drawn_requires_interaction inside the draw; the AI answers it there and
// then (AIPlayer._on_secondary_requires_interaction), a human seat through the
// Command-phase dialogs (RESOLVE_* actions). See missions-port.ts
// SecondaryInteractionResponder.

import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { get, gdStr } from '../../missions/util.ts';
import { commandMissionsOf, interactionResponder, interactionResponderOf } from './missions-port.ts';

type Dict = { [key: string]: any };

function pendingIds(ctx: EngineContext, state: State, player: number): Set<string> {
  const out = new Set<string>();
  for (const m of commandMissionsOf(ctx).get_active_missions(ctx, state, player)) if (get(m, 'pending_interaction', false)) out.add(gdStr(get(m, 'id', '')));
  return out;
}

/** Run a call that may draw cards for `player`, then answer each interaction it raised. */
export function withInteractionResponses<T>(ctx: EngineContext, state: State, tx: Tx, player: number, draw: () => T): T {
  const before = pendingIds(ctx, state, player);
  const out = draw();
  const missions = commandMissionsOf(ctx);
  for (const m of missions.get_active_missions(ctx, state, player) as Dict[]) {
    const id = gdStr(get(m, 'id', ''));
    if (!get(m, 'pending_interaction', false) || before.has(id)) continue;
    const type = gdStr(get(m, 'interaction_type', ''));
    ctx.logger.info(`CommandPhase: P${player} drew ${id} — when-drawn interaction ${type}`);
    interactionResponderOf(ctx)(ctx, state, tx, player, m);
    const still = missions.get_active_missions(ctx, state, player).some((x) => gdStr(get(x, 'id', '')) === id && get(x, 'pending_interaction', false));
    if (still) tx.emit({ type: 'decision_required', kind: 'secondary_interaction', player: interactionResponder(type, player), data: { drawer: player, mission_id: id, interaction_type: type, details: get(m, 'interaction_details', {}) } });
  }
  return out;
}
