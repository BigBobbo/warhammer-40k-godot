// The Godot oracles' _decider(phase, uid) (export_reactive_normal_move / export_readied_brawlers /
// export_snap_human_saves): MovementPhase.get_pending_stratagem_window_decider (:5910) and, per seat
// over the same probe set, allows_cross_turn_action (:5929), from the engine's movementPhase hooks.
import type { EngineContext, State } from '../../src/core/index.ts';
import { movementPhase } from '../../src/phases/movement/index.ts';

export const DECIDER_PROBES = ['CONFIRM_UNIT_MOVE', 'STAGE_MODEL_MOVE', 'BEGIN_NORMAL_MOVE', 'CONFIRM_DISEMBARK', 'SKIP_ASSAULT_DISEMBARK', 'APPLY_SAVES', 'USE_RAPID_INGRESS', 'END_MOVEMENT'];

export function movementDeciderView(ctx: EngineContext, state: State, uid: string): { decider: number; cross_turn: Record<string, boolean> } {
  const cross: Record<string, boolean> = {};
  for (const t of DECIDER_PROBES) for (const p of [1, 2]) cross[`${t}:${p}`] = movementPhase.allowsCrossTurnAction(ctx, state, { type: t, actor_unit_id: uid, player: p });
  return { decider: movementPhase.pendingStratagemWindowDecider(ctx, state), cross_turn: cross };
}
