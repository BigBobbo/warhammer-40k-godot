// End-of-Turn hooks (PhaseManager.register_turn_ending_hook / run_turn_ending_hooks, ISS-038).
//
// 07.03: non-mission rules resolve before mission rules; registration order is
// kept within each class. Godot holds the registry on the PhaseManager
// autoload; here it is part of the injected EngineContext (an ordered list).
// The two hooks Godot registers itself (_enforce_coherency_11e,
// _complete_actions_11e) are rules, ported in Phase 2.

import type { EngineContext, State, TurnEndingHook } from './registry.ts';
import type { Tx } from './tx.ts';

/** The hooks in the order Godot runs them (stable: non-mission first, then registration order). */
export function orderedTurnEndingHooks(hooks: readonly TurnEndingHook[]): TurnEndingHook[] {
  return hooks
    .map((h, i) => ({ h, i }))
    .sort((a, b) => (a.h.missionRule !== b.h.missionRule ? (a.h.missionRule ? 1 : -1) : a.i - b.i))
    .map((x) => x.h);
}

/** PhaseManager.run_turn_ending_hooks(player). ScoringPhase calls it before the player switch. */
export function runTurnEndingHooks(ctx: EngineContext, state: State, tx: Tx, player: number): void {
  for (const h of orderedTurnEndingHooks(ctx.turnEndingHooks)) h.run(ctx, state, player, tx);
  tx.emit({ type: 'phase_signal', name: 'turn_ending', data: { player } });
  // turn_ending listeners (MissionManager._on_turn_ending_11e).
  tx.apply('turn_ending', ctx.hooks.onTurnEnding?.(ctx, state, player, tx) || null);
}
