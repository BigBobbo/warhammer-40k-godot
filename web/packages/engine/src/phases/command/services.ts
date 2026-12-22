// CommandPhase statics other modules call (Godot called them on the class:
// CommandPhase._get_effective_leadership / _has_battle_shock_immunity), as the
// ctx.services.CommandPhase service: Custodes Huntress' Eye / Shadowkeepers
// Kaptaris (src/codex/custodes/common.ts commandPhaseQueries), Space Marines
// SUPPRESSION VOLLEYS / ADAMANTINE TERROR. Bound to a context: the effective
// Leadership runs the codex Leadership hooks.

import type { EngineContext } from '../../engine/context.ts';
import { effectiveLeadership, hasBattleShockImmunity } from './queries.ts';

type State = { [key: string]: any };

export interface CommandPhaseService {
  /** CommandPhase._get_effective_leadership(unit_id) over `state`. */
  _get_effective_leadership(state: State, unitId: string): number;
  /** CommandPhase._has_battle_shock_immunity(keywords, abilities). */
  _has_battle_shock_immunity(keywords: unknown[], abilities: unknown[]): boolean;
}

export function commandPhaseService(ctx: EngineContext): CommandPhaseService {
  return {
    _get_effective_leadership: (state, unitId) => effectiveLeadership(ctx, state, unitId),
    _has_battle_shock_immunity: (keywords, abilities) => hasBattleShockImmunity(keywords, abilities),
  };
}

/** ctx with ctx.services.CommandPhase bound to it (kept when one is already injected). */
export function withCommandPhaseService(ctx: EngineContext): EngineContext {
  if (ctx.services.CommandPhase === undefined) ctx.services = { ...ctx.services, CommandPhase: commandPhaseService(ctx) };
  return ctx;
}
