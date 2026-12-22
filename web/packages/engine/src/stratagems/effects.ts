// StratagemManager active effects and the turn/phase lifecycle
// (StratagemManager.gd:1773-1882): add/get/has, expiry by duration with the
// flags each expired stratagem set cleared, and the phase/turn/round hooks
// the phases call (on_phase_start/end, on_turn_start, on_battle_round_start).
// Out-of-phase flag (P1-59, :1806-1829) lives in state.phase_state.stratagem.
//
// Every function applies its diffs through `tx` in Godot's order (Godot
// mutates flags one expired effect at a time, so a later clear sees the
// earlier one's result) and returns them.

import type { Change } from '../core/diff.ts';
import type { Tx } from '../core/tx.ts';
import type { EngineContext } from '../engine/context.ts';
import { clearStratagemFlags } from './apply.ts';
import { activeEffects, addActiveEffectDiffs, get, gdInt, setActiveEffectsDiffs } from './registry.ts';
import type { ActiveEffect, State } from './registry.ts';

/** StratagemManager.get_active_effects_for_unit. */
export function getActiveEffectsForUnit(state: State, unitId: string): ActiveEffect[] {
  return activeEffects(state).filter((e) => get(e, 'target_unit_id', '') === unitId);
}

/** StratagemManager.has_active_effect(unit_id, effect_type). */
export function hasActiveEffect(state: State, unitId: string, effectType: string): boolean {
  for (const e of activeEffects(state)) {
    if (get(e, 'target_unit_id', '') !== unitId) continue;
    for (const x of get<unknown[]>(e, 'effects', [])) if (get(x, 'type', '') === effectType) return true;
  }
  return false;
}

/** StratagemManager.add_active_effect. */
export function addActiveEffect(state: State, tx: Tx, effect: ActiveEffect, source = 'mid_action'): Change[] {
  const d = addActiveEffectDiffs(state, effect);
  tx.apply(source, d);
  return d;
}

/**
 * StratagemManager._clear_expired_effects(expiry) / _clear_expired_effects_for_player:
 * every effect with that expiry (and owner, when given) is dropped and the
 * flags its stratagem set are cleared.
 */
export function clearExpiredEffects(ctx: EngineContext, state: State, tx: Tx, expiry: string, player: number | null = null, source = 'mid_action'): Change[] {
  const all = activeEffects(state);
  const remaining: ActiveEffect[] = [];
  const out: Change[] = [];
  for (const eff of all) {
    const match = get(eff, 'expires', '') === expiry && (player === null || gdInt(get(eff, 'player', 0)) === player);
    if (!match) {
      remaining.push(eff);
      continue;
    }
    const unitId = String(get(eff, 'target_unit_id', ''));
    if (unitId !== '') {
      const d = clearStratagemFlags(ctx, state, unitId, String(get(eff, 'stratagem_id', '')));
      tx.apply(source, d);
      out.push(...d);
    }
  }
  if (remaining.length !== all.length) {
    const d = setActiveEffectsDiffs(state, remaining);
    tx.apply(source, d);
    out.push(...d);
  }
  return out;
}

/** StratagemManager.on_phase_start(phase): phase-scoped effects end. */
export function onPhaseStart(ctx: EngineContext, state: State, tx: Tx, _phase: number, source = 'phase_enter'): Change[] {
  return clearExpiredEffects(ctx, state, tx, 'end_of_phase', null, source);
}

/** StratagemManager.on_phase_end(phase) (every phase's _on_phase_exit). */
export function onPhaseEnd(ctx: EngineContext, state: State, tx: Tx, _phase: number, source = 'phase_exit'): Change[] {
  return clearExpiredEffects(ctx, state, tx, 'end_of_phase', null, source);
}

/** StratagemManager.on_turn_start(player) (CommandPhase entry): end_of_turn, then the owner's next_own_command_phase effects. */
export function onTurnStart(ctx: EngineContext, state: State, tx: Tx, player: number, source = 'phase_enter'): Change[] {
  const out = clearExpiredEffects(ctx, state, tx, 'end_of_turn', null, source);
  out.push(...clearExpiredEffects(ctx, state, tx, 'next_own_command_phase', player, source));
  return out;
}

/** StratagemManager.on_battle_round_start(round) (P3-106). */
export function onBattleRoundStart(ctx: EngineContext, state: State, tx: Tx, _round: number, source = 'phase_enter'): Change[] {
  return clearExpiredEffects(ctx, state, tx, 'end_of_battle_round', null, source);
}

/** StratagemManager.can_player_gain_bonus_cp -> GameState.can_gain_bonus_cp (bonus CP this battle round). */
export function canPlayerGainBonusCp(state: State, player: number): boolean {
  const p = get<Record<string, unknown>>(state.players ?? {}, String(player), {});
  return Number(get(p, 'bonus_cp_gained_this_round', 0)) < 1; // GameState.BONUS_CP_CAP_PER_ROUND
}

/** StratagemManager.set_out_of_phase_active(active, player, unit_id) as diffs on phase_state.stratagem. */
export function setOutOfPhaseActive(state: State, tx: Tx, active: boolean, player = 0, unitId = ''): Change[] {
  const base = 'phase_state.stratagem';
  const d: Change[] = [];
  if (state.phase_state === undefined || state.phase_state === null) d.push({ op: 'set', path: 'phase_state', value: {} });
  d.push({ op: 'set', path: base, value: { _out_of_phase_action_active: active, _out_of_phase_player: active ? player : 0, _out_of_phase_unit_id: active ? unitId : '' } });
  tx.apply('mid_action', d);
  return d;
}

/** StratagemManager.is_out_of_phase_active. */
export function isOutOfPhaseActive(state: State): boolean {
  return !!get(get(state.phase_state ?? {}, 'stratagem', {}), '_out_of_phase_action_active', false);
}

/** StratagemManager.get_out_of_phase_unit_id. */
export function getOutOfPhaseUnitId(state: State): string {
  return String(get(get(state.phase_state ?? {}, 'stratagem', {}), '_out_of_phase_unit_id', ''));
}

/** StratagemManager.reset_for_new_game as diffs: usage, effects and the faction lists emptied, out-of-phase cleared. */
export function resetForNewGameDiffs(state: State): Change[] {
  const d: Change[] = [{ op: 'set', path: 'stratagem_manager', value: { usage_history: { '1': [], '2': [] }, active_effects: [], player_faction_stratagems: { '1': [], '2': [] } } }];
  if (state.phase_state?.stratagem !== undefined) d.push({ op: 'set', path: 'phase_state.stratagem', value: { _out_of_phase_action_active: false, _out_of_phase_player: 0, _out_of_phase_unit_id: '' } });
  return d;
}
