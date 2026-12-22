// Engine reads the fight-phase deciders need that AiContext does not carry
// (AIDecisionMaker.gd fight block :20387-22558, :29059-29175). Each is the
// engine query / codex hook site for the Godot call named in its comment, built
// from c.engine (codex hooks, neutral when nothing is registered = codex-free)
// and the live state (c.gameState.state: Godot's FightPhase instance members
// live in state.phase_state.fight).
//
// Override any of them by setting `fightPorts` on the context
// (FightAiContext); the default implementation is used for the rest.

import type { HookEnv } from '@w40k/engine/codex';
import { getMoveType, type MoveEnv } from '@w40k/engine/rules/movetypes';
import { createTargetingMemo, engagementDeps } from '@w40k/engine/targeting';
import { getImplementedFactionStratagemsForPlayer, playerFactionStratagemIds } from '@w40k/engine/stratagems';
import type { State } from '@w40k/engine/core';
import { NotPortedError, type AiContext } from '../context.ts';
import { get, has, type Dict } from '../gd.ts';

export interface FightPorts {
  /**
   * AIPlayer.is_ai_player(player) (:20427, APPLY_MELEE_SAVES defender guard).
   * null = the AIPlayer node is absent (Godot then always answers the window).
   */
  isAiPlayer: ((player: number) => boolean) | null;
  /** CustodesDetachments.fight_move_cap(unit_id, base_in) — codex hook `fight_move_cap` (fold). */
  fightMoveCap(unitId: string, baseIn: number): number;
  /** CustodesCodex11e.pile_in_inches(unit_id) — codex hook `pile_in_inches` (sum, neutral 0). */
  pileInInches(unitId: string): number;
  /** CustodesCodex11e.consolidation_objective_override(unit_id) — codex hook (any). */
  consolidationObjectiveOverride(unitId: string): boolean;
  /** CustodesCodex11e / SMCodex11e .player_has_window_stratagem(player, window_id) — codex hook (any). */
  playerHasWindowStratagem(player: number, windowId: string): boolean;
  /**
   * PhaseManager.current_phase_instance.cus11e_step_unit_asked(kind, unit_id);
   * null when the current phase has no such method (not the fight phase).
   */
  cus11eStepUnitAsked(kind: string, unitId: string): boolean | null;
  /** MoveTypes.get_type("pile_in").before_moving(head, board, null, {}) (null = no template). */
  pileInBeforeMoving(head: string, board: Dict): Dict | null;
  /** AIDecisionMaker.evaluate_proactive_faction_stratagems(snapshot, player, phase_name) (:26321). */
  evaluateProactiveFactionStratagems(snapshot: Dict, player: number, phaseName: string): Dict;
}

/** An AiContext that may carry fight-port overrides. */
export type FightAiContext = AiContext & { fightPorts?: Partial<FightPorts> };

function hookEnv(c: AiContext): HookEnv {
  return { ctx: c.engine, state: c.gameState.state as State };
}

/** The default ports over the engine (codex hooks + live state). */
export function defaultFightPorts(c: AiContext): FightPorts {
  return {
    isAiPlayer: null,
    fightMoveCap: (unitId, baseIn) => Number(c.engine.codex.fold('fight_move_cap', hookEnv(c), unitId, baseIn)),
    pileInInches: (unitId) => c.engine.codex.sum('pile_in_inches', hookEnv(c), unitId),
    consolidationObjectiveOverride: (unitId) => c.engine.codex.any('consolidation_objective_override', hookEnv(c), unitId),
    playerHasWindowStratagem: (player, windowId) => c.engine.codex.any('player_has_window_stratagem', hookEnv(c), player, windowId),
    cus11eStepUnitAsked: (kind, unitId) => {
      // FightPhase._cus11e_step_asked lives in state.phase_state.fight (phases/state.generated.ts).
      const ps = get(c.gameState.state, 'phase_state', null);
      if (!has(ps, 'fight')) return null;
      const asked = get(get(ps, 'fight', {}), '_cus11e_step_asked', {});
      return has(asked, `${kind}:${unitId}`);
    },
    pileInBeforeMoving: (head, board) => {
      const tmpl = getMoveType('pile_in');
      if (tmpl === null) return null;
      const env = hookEnv(c);
      const moveEnv: MoveEnv = { ...env, eng: engagementDeps({ memo: createTargetingMemo(), env }) };
      return tmpl.beforeMoving(moveEnv, head, board, null, {});
    },
    evaluateProactiveFactionStratagems: (_snapshot, player, phaseName) => {
      // evaluate_proactive_faction_stratagems starts with `if strats.is_empty(): return {}`;
      // a codex-free army has no implemented faction stratagems. The ranking
      // heuristics (:26341-26400, shared with the command / movement / shooting
      // deciders) are not ported here.
      const state = c.gameState.state as State;
      // No faction stratagem ids at all: the implemented list is empty without
      // reading the stratagem tables (a codex-free engine context may not load them).
      if (playerFactionStratagemIds(state, player).length === 0) return {};
      const strats = getImplementedFactionStratagemsForPlayer(c.engine, state, player);
      if (strats.length === 0) return {};
      throw new NotPortedError('U (codex / faction & unit abilities)', `AIDecisionMaker.evaluate_proactive_faction_stratagems (${phaseName}) with ${strats.length} implemented faction stratagem(s)`);
    },
  };
}

/** The context's fight ports: overrides on top of the defaults. */
export function fightPorts(c: FightAiContext): FightPorts {
  const d = defaultFightPorts(c);
  return c.fightPorts ? { ...d, ...c.fightPorts } : d;
}
