// Read-only state queries the core pipeline needs (GameState.gd accessors).
// Rules queries (formations, reserves, scout, ...) are Phase 2.

import { MAX_BATTLE_ROUNDS, UnitStatus } from '../state/schema.ts';
import type { State } from './registry.ts';

/** GameState.get_current_phase(). */
export function currentPhase(state: State): number {
  return Number(state.meta.phase);
}

/** GameState.get_active_player(). */
export function activePlayer(state: State): number {
  return Number(state.meta.active_player);
}

/** GameState.get_battle_round(). */
export function battleRound(state: State): number {
  return Number(state.meta.battle_round ?? 1);
}

/** GameState.get_first_turn_player(): meta.first_turn_player if 1 or 2, else 1. */
export function firstTurnPlayer(state: State): number {
  const ftp = Math.trunc(Number(state.meta.first_turn_player ?? 0));
  return ftp === 1 || ftp === 2 ? ftp : 1;
}

/** GameState.is_game_complete(). */
export function isGameComplete(state: State): boolean {
  if (truthy(state.meta?.game_ended ?? false)) return true;
  return battleRound(state) > MAX_BATTLE_ROUNDS;
}

/**
 * PhaseManager.game_ended: true once the core ran the game end
 * (_handle_game_end). Not the same as meta.game_ended: ScoringPhase sets
 * meta.game_ended in its own END_SCORING result, and Godot still records that
 * action (action_taken) because the member is false until _handle_game_end.
 * Stored in state.phase_state.core.game_end_handled (outside the hashed view);
 * Godot keeps it in memory only, so it is false after a load there.
 */
export function gameEndHandled(state: State): boolean {
  return truthy(state.phase_state?.core?.game_end_handled ?? false);
}

/** PhaseManager.is_plan_editor_session(). */
export function isPlanEditorSession(state: State): boolean {
  return truthy(state.meta?.game_config?.plan_editor ?? false);
}

/** GameState.get_undeployed_units_for_player(), in units-dict order. */
export function undeployedUnits(state: State, player: number): string[] {
  const out: string[] = [];
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (u.owner == player && u.status == UnitStatus.UNDEPLOYED) {
      if (u.attached_to !== undefined && u.attached_to !== null) continue;
      if (u.embarked_in !== undefined && u.embarked_in !== null) continue;
      out.push(id);
    }
  }
  return out;
}

export function hasUndeployedUnits(state: State, player: number): boolean {
  return undeployedUnits(state, player).length > 0;
}

/** GDScript truthiness for the values that appear in state (bool / number / string / null / containers). */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false) return false;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v as object).length > 0;
  return Boolean(v);
}
