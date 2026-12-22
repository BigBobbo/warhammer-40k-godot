// GameState / CommandPhase read-only helpers the Command phase uses
// (GameState.gd:510-514, 1249-1253, 1308-1440, 1668-1671; CommandPhase.gd
// 376-399 _has_battle_shock_immunity, 948-972 _get_effective_leadership,
// 1081-1100 _battle_shock_group_other_ids). Pure functions over the live state.

import type { EngineContext } from '../../engine/context.ts';
import { attachedUnitComponentIds, attachedUnitTargetId } from '../../rules/attached.ts';
import { arrOf, dictOf, gdIntOf, get, gdStr, isAlive, truthy } from '../../missions/util.ts';

type Dict = { [key: string]: any };
type State = { [key: string]: any };

/** GameState.COMMAND_START_RESOLVED_KEY. */
export const COMMAND_START_RESOLVED_KEY = 'command_start_resolved';

/** GameState.command_start_key(battle_round, player): "R<round>P<player>". */
export function commandStartKey(battleRound: number, player: number): string {
  return `R${Math.trunc(battleRound)}P${Math.trunc(player)}`;
}

/** GameState.get_unit(unit_id): {} when missing. */
export function unitOf(state: State, unitId: string): Dict {
  return dictOf(get(dictOf(get(state, 'units', {})), unitId, {}));
}

/** GameState.get_first_turn_player: meta.first_turn_player when 1 or 2, else 1. */
export function firstTurnPlayer(state: State): number {
  const ftp = gdIntOf(get(dictOf(state.meta), 'first_turn_player', 0));
  return ftp === 1 || ftp === 2 ? ftp : 1;
}

/** GameState.get_battle_round. */
export function battleRoundOf(state: State): number {
  return gdIntOf(get(dictOf(state.meta), 'battle_round', 1));
}

/** GameState.get_attached_characters(unit_id): the forward list (attachment_data.attached_characters). */
export function attachedCharacters(state: State, unitId: string): unknown[] {
  const unit = unitOf(state, unitId);
  if (Object.keys(unit).length === 0) return [];
  return arrOf(get(dictOf(get(unit, 'attachment_data', {})), 'attached_characters', []));
}

function aliveCount(models: unknown[]): number {
  let n = 0;
  for (const m of models) if (isAlive(m)) n += 1;
  return n;
}

/** GameState.is_below_half_strength(unit). */
export function isBelowHalfStrength(unit: Dict): boolean {
  const models = arrOf(get(unit, 'models', []));
  if (models.length === 0) return false;
  const alive = aliveCount(models);
  if (alive === 0) return false;
  if (models.length === 1) {
    const model = dictOf(models[0]);
    const maxW = get(model, 'wounds', 1);
    const curW = get(model, 'current_wounds', maxW);
    return Number(curW) * 2 < Number(maxW);
  }
  return alive * 2 < models.length;
}

/** The bodyguard + attached-characters model tally of the *_combined checks (attached chars that exist). */
function combinedTally(state: State, unitId: string, unit: Dict): { total: number; alive: number } {
  let total = arrOf(get(unit, 'models', [])).length;
  let alive = aliveCount(arrOf(get(unit, 'models', [])));
  for (const cid of attachedCharacters(state, unitId)) {
    const cu = unitOf(state, gdStr(cid));
    if (Object.keys(cu).length === 0) continue;
    for (const m of arrOf(get(cu, 'models', []))) {
      total += 1;
      if (isAlive(m)) alive += 1;
    }
  }
  return { total, alive };
}

/** GameState.is_below_half_strength_combined(unit_id). */
export function isBelowHalfStrengthCombined(state: State, unitId: string): boolean {
  const unit = unitOf(state, unitId);
  if (Object.keys(unit).length === 0) return false;
  if (attachedCharacters(state, unitId).length === 0) return isBelowHalfStrength(unit);
  const { total, alive } = combinedTally(state, unitId, unit);
  if (alive === 0) return false;
  return alive * 2 < total;
}

/** GameState.is_at_half_strength(unit) (ISS-065: an odd starting strength / W cannot be at half). */
export function isAtHalfStrength(unit: Dict): boolean {
  const models = arrOf(get(unit, 'models', []));
  if (models.length === 0) return false;
  const alive = aliveCount(models);
  if (alive === 0) return false;
  if (models.length === 1) {
    const model = dictOf(models[0]);
    const maxW = gdIntOf(get(model, 'wounds', 1));
    const curW = gdIntOf(get(model, 'current_wounds', maxW));
    if (maxW % 2 !== 0) return false;
    return curW * 2 === maxW;
  }
  if (models.length % 2 !== 0) return false;
  return alive * 2 === models.length;
}

/** GameState.is_at_half_strength_combined(unit_id). */
export function isAtHalfStrengthCombined(state: State, unitId: string): boolean {
  const unit = unitOf(state, unitId);
  if (Object.keys(unit).length === 0) return false;
  if (attachedCharacters(state, unitId).length === 0) return isAtHalfStrength(unit);
  const { total, alive } = combinedTally(state, unitId, unit);
  if (alive === 0) return false;
  if (total % 2 !== 0) return false;
  return alive * 2 === total;
}

/** CommandPhase._has_battle_shock_immunity(keywords, abilities): FEARLESS / AND THEY SHALL KNOW NO FEAR. */
export function hasBattleShockImmunity(keywords: unknown[], abilities: unknown[]): boolean {
  const hit = (s: string): boolean => s === 'FEARLESS' || s === 'AND THEY SHALL KNOW NO FEAR';
  for (const kw of keywords) if (hit(gdStr(kw).toUpperCase())) return true;
  for (const ab of abilities) {
    const name = ab !== null && typeof ab === 'object' && !Array.isArray(ab) ? gdStr(get(ab, 'name', '')) : gdStr(ab);
    if (hit(name.toUpperCase())) return true;
  }
  return false;
}

/**
 * CommandPhase._get_effective_leadership(unit_id) (Issue #369): the highest
 * Leadership of the Attached unit's models (codex fold `leadership`: SM Seeker
 * of the Unfound), improved by flags.effect_improve_leadership, worsened by the
 * codex `leadership_penalty` (Ork MADCAP ARTILLERY) unless a codex
 * `ignores_ld_modifiers` (Custodes Vexilla) says so.
 */
export function effectiveLeadership(ctx: EngineContext, state: State, unitId: string): number {
  const env = { ctx, state };
  const unit = unitOf(state, unitId);
  const ldOf = (u: Dict): number => gdIntOf(get(dictOf(get(dictOf(get(u, 'meta', {})), 'stats', {})), 'leadership', 7));
  let ld = gdIntOf(ctx.codex.fold('leadership', env, unit, ldOf(unit)));
  for (const cid of arrOf(get(dictOf(get(unit, 'attachment_data', {})), 'attached_characters', []))) {
    const cu = unitOf(state, gdStr(cid));
    if (Object.keys(cu).length === 0) continue;
    const cld = gdIntOf(ctx.codex.fold('leadership', env, cu, ldOf(cu)));
    if (cld > ld) ld = cld;
  }
  ld -= gdIntOf(get(dictOf(get(unit, 'flags', {})), 'effect_improve_leadership', 0));
  if (!ctx.codex.any('ignores_ld_modifiers', env, unitId)) ld += gdIntOf(ctx.codex.sum('leadership_penalty', env, unitId));
  return ld;
}

/**
 * CommandPhase._battle_shock_group_other_ids(unit_id) (19.01): the other
 * components of the Attached unit (RulesEngine attached_unit_target_id /
 * attached_unit_component_ids) unioned with the forward attached_characters.
 */
export function battleShockGroupOtherIds(state: State, unitId: string): string[] {
  const board = { units: dictOf(get(state, 'units', {})) };
  const head = attachedUnitTargetId(unitId, board);
  const ids: string[] = [];
  for (const gid of attachedUnitComponentIds(gdStr(head), board)) {
    const s = gdStr(gid);
    if (s !== unitId && !ids.includes(s)) ids.push(s);
  }
  for (const cid of attachedCharacters(state, unitId)) {
    const s = gdStr(cid);
    if (s !== unitId && !ids.includes(s)) ids.push(s);
  }
  return ids;
}

/** `unit.get("flags", {}).get(name, false)` as a condition. */
export function flagOn(unit: Dict, name: string): boolean {
  return truthy(get(dictOf(get(unit, 'flags', {})), name, false));
}
