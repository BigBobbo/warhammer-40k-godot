// Helpers of AIDecisionMaker.gd shared by the charge and fight deciders (and
// the reactive charge / fight windows): kill threshold and trade efficiency
// (:17411-17448), faction aggression (:2854-2894), engagement range (:43),
// the charge terrain penalty wrapper (:99), rollout overrides (:402),
// deployed-model splits (:16362-16437), engaging enemies (:12379-12435), and
// the small utility-block helpers (:13580, :14048, :24462, :24557, :25035,
// :25929, :28041-28089).
//
// 11th edition only (§10 decision 1): GameConstants.engagement_range_inches()
// is 2", GameConstants.edition is 11.

import { dist, gdFormat, str, vec, type V } from '@w40k/engine/compat';
import { isValidFloat, isValidInt, toFloat, toInt } from '@w40k/engine/compat';
import { UnitStatus } from '@w40k/engine/state';
import type { AiContext } from '../context.ts';
import type { AiMemory } from '../memory.ts';
import { getParam } from '../params.ts';
import { gdContains, gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { PIXELS_PER_INCH } from '../util.ts';
import { getAliveModels, getModelPosition, parseAverageDamage } from './damage.ts';

type Unit = Dict;

/** GameConstants.engagement_range_inches() at 11e. */
export const ENGAGEMENT_RANGE_INCHES = 2.0;
/** GameConstants.edition */
export const EDITION = 11;
/** ChargeMove11e.WITHIN_TOLERANCE_INCHES */
export const CHARGE_WITHIN_TOLERANCE_INCHES = 0.02;

/** _engagement_range_px */
export function engagementRangePx(): number {
  return ENGAGEMENT_RANGE_INCHES * PIXELS_PER_INCH;
}

/** _estimate_charge_terrain_penalty (TerrainManager.calculate_charge_terrain_penalty). */
export function estimateChargeTerrainPenalty(c: AiContext, from: V | null, to: V | null, hasFly: boolean, keywords: readonly unknown[] = []): number {
  // Godot passes Vector2.INF through when a unit has no positioned model; the
  // TerrainManager query then sees INF. The callers never reach that (they
  // pick a closest pair of positioned models), so INF is passed as Infinity.
  const inf = vec(Infinity, Infinity);
  return c.terrain.calculateChargeTerrainPenalty(from ?? inf, to ?? inf, hasFly, keywords);
}

/** _calculate_kill_threshold: remaining wounds of the alive models. */
export function calculateKillThreshold(unit: Unit): number {
  let total = 0.0;
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (truthy(get(m, 'alive', true))) total += gdFloat(get(m, 'current_wounds', get(m, 'wounds', 1)));
  }
  return total;
}

/** _estimate_unit_remaining_wounds */
export function estimateUnitRemainingWounds(unit: Unit): number {
  let total = 0.0;
  const wpm = gdInt(get(get(get(unit, 'meta', {}), 'stats', {}), 'wounds', 1));
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (truthy(get(m, 'alive', true))) total += gdFloat(get(m, 'current_wounds', get(m, 'wounds', wpm)));
  }
  return total;
}

/** _get_points_per_wound */
export function getPointsPerWound(unit: Unit): number {
  const meta = get(unit, 'meta', {});
  const points = gdInt(get(meta, 'points', 0));
  if (points <= 0) return 0.0;
  const wpm = gdInt(get(get(meta, 'stats', {}), 'wounds', 1));
  const alive = getAliveModels(unit).length;
  const total = wpm * Math.max(alive, 1);
  if (total <= 0) return 0.0;
  return points / total;
}

/** _get_trade_efficiency */
export function getTradeEfficiency(m: AiMemory, attacker: Unit, target: Unit): number {
  const a = getPointsPerWound(attacker);
  const t = getPointsPerWound(target);
  if (a <= 0.0 || t <= 0.0) return 1.0;
  const ratio = t / a;
  const lo = getParam(m, 'TRADE_UNFAVORABLE_PENALTY');
  const hi = getParam(m, 'TRADE_FAVORABLE_BONUS');
  return Math.min(Math.max(ratio, lo), hi);
}

/** _get_player_faction_name */
export function getPlayerFactionName(snapshot: Dict, player: number): string {
  const config = get(get(snapshot, 'meta', {}), 'game_config', {});
  const armyName = get(config, `player${player}_army`, '');
  if (armyName !== '') return str(armyName);
  const units = get(snapshot, 'units', {}) as Dict;
  for (const uid of Object.keys(units)) {
    const unit = units[uid];
    if (gdInt(get(unit, 'owner', 0)) !== player) continue;
    for (const kw of get(get(unit, 'meta', {}), 'keywords', []) as string[]) {
      const up = str(kw).toUpperCase();
      if (up === 'ORKS' || up === 'ORK') return 'Orks';
      if (up === 'WORLD EATERS') return 'World Eaters';
    }
    const faction = get(get(unit, 'meta', {}), 'faction_keyword', '');
    if (faction !== '') return str(faction);
  }
  return '';
}

/** _get_faction_aggression */
export function getFactionAggression(m: AiMemory, snapshot: Dict, player: number): number {
  const name = getPlayerFactionName(snapshot, player).toUpperCase();
  if (gdContains(name, 'ORK')) return getParam(m, 'FACTION_AGGRESSION_ORKS');
  if (gdContains(name, 'CUSTODES') || gdContains(name, 'ADEPTUS CUSTODES')) return getParam(m, 'FACTION_AGGRESSION_CUSTODES');
  if (gdContains(name, 'WORLD EATER')) return getParam(m, 'FACTION_AGGRESSION_WORLD_EATERS');
  if (gdContains(name, 'KHORNE')) return getParam(m, 'FACTION_AGGRESSION_KHORNE');
  return getParam(m, 'FACTION_AGGRESSION_DEFAULT');
}

/** _take_rollout_override (ROLLOUT forced decisions; `used` written in place). */
export function takeRolloutOverride(c: AiContext, kind: string, player: number, unitId: string, battleRound: number): Dict {
  for (const ov of c.mem.config.rolloutOverrides) {
    if (truthy(get(ov, 'used', false))) continue;
    if (str(get(ov, 'kind', '')) !== kind || gdInt(get(ov, 'player', 0)) !== player || str(get(ov, 'unit', '')) !== unitId) continue;
    if (Object.hasOwn(ov, 'round') && gdInt(get(ov, 'round', 0)) !== battleRound) continue;
    ov.used = true;
    c.log(`AIDecisionMaker: [ROLLOUT] override applied: ${str(ov)}`);
    return ov;
  }
  return {};
}

/** _get_alive_models_with_positions */
export function getAliveModelsWithPositions(unit: Unit): Dict[] {
  const out: Dict[] = [];
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (truthy(get(m, 'alive', true)) && get(m, 'position', null) !== null) out.push(m);
  }
  return out;
}

/** _get_max_weapon_range */
export function getMaxWeaponRange(unit: Unit): number {
  let max = 0.0;
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    const r = str(get(w, 'range', '0'));
    if (isValidFloat(r)) max = Math.max(max, toFloat(r));
    else if (isValidInt(r)) max = Math.max(max, toInt(r));
  }
  return max;
}

/** _estimate_unit_ranged_strength */
export function estimateUnitRangedStrength(unit: Unit): number {
  let total = 0.0;
  const count = getAliveModels(unit).length;
  if (count === 0) return 0.0;
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    const attacks = parseAverageDamage(str(get(w, 'attacks', '1')));
    const dmg = parseAverageDamage(get(w, 'damage', '1') as string);
    const bsStr = get(w, 'bs', '4+') as string;
    const bs = bsStr.includes('+') ? toInt(bsStr.replace('+', '')) : 4;
    const hit = Math.max(0.0, (7.0 - bs) / 6.0);
    total += attacks * hit * 0.5 * 0.5 * dmg * count;
  }
  return total;
}

/** _count_unit_ranged_shots */
export function countUnitRangedShots(unit: Unit): number {
  let total = 0.0;
  const count = getAliveModels(unit).length;
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    const s = get(w, 'attacks', '1') as string;
    let a: number;
    if (isValidFloat(s)) a = toFloat(s);
    else if (isValidInt(s)) a = toFloat(s);
    else if (s.toLowerCase().includes('d')) a = parseAverageDamage(s);
    else a = 1.0;
    total += a * count;
  }
  return total;
}

/** _estimate_unit_value */
export function estimateUnitValue(unit: Unit): number {
  const meta = get(unit, 'meta', {});
  const wpm = gdInt(get(get(meta, 'stats', {}), 'wounds', 1));
  let value = getAliveModels(unit).length * wpm * 0.5;
  for (const kw of get(meta, 'keywords', []) as string[]) {
    const up = str(kw).toUpperCase();
    if (up === 'CHARACTER') value += 3.0;
    else if (up === 'VEHICLE') value += 2.0;
    else if (up === 'MONSTER') value += 2.0;
  }
  return value;
}

/** _nearest_objective_pos (null = Vector2.INF) */
export function nearestObjectivePos(pos: V, objectives: readonly V[]): V | null {
  let best: V | null = null;
  let bestD = Infinity;
  for (const o of objectives) {
    const d = dist(pos, o);
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return best;
}

/** _generate_weapon_id */
export function generateWeaponId(name: string, type = ''): string {
  let id = name.toLowerCase();
  id = id.replaceAll(' ', '_').replaceAll('-', '_').replaceAll('–', '_').replaceAll("'", '');
  if (type !== '') id += '_' + type.toLowerCase();
  return id;
}

/** _attached_unit_target_id */
export function attachedUnitTargetId(unitId: string, snapshot: Dict): string {
  const units = get(snapshot, 'units', {}) as Dict;
  const unit = get(units, unitId, {});
  if (isEmpty(unit)) return unitId;
  const back = get(unit, 'attached_to', null);
  if (back !== null && str(back) !== '' && getAliveModels(get(units, str(back), {})).length > 0) return str(back);
  for (const other of Object.keys(units)) {
    if (other === unitId) continue;
    const chars = get(get(units[other], 'attachment_data', {}), 'attached_characters', []) as unknown[];
    if (chars.includes(unitId) && getAliveModels(units[other] as Dict).length > 0) return other;
  }
  return unitId;
}

/** A deployed model entry of _get_deployed_models_split / _excluding_unit. */
export interface DeployedModel {
  position: V;
  base_mm: unknown;
  base_type: unknown;
  base_dimensions: unknown;
  rotation: unknown;
  unit_id?: string;
  model_id?: string;
}

function onBoard(u: unknown): boolean {
  const s = gdInt(get(u, 'status', 0));
  return s !== UnitStatus.UNDEPLOYED && s !== UnitStatus.IN_RESERVES;
}

function entryOf(m: Dict): DeployedModel | null {
  const p = get(m, 'position', null);
  if (p === null) return null;
  return {
    position: vec(gdFloat(get(p, 'x', 0)), gdFloat(get(p, 'y', 0))),
    base_mm: get(m, 'base_mm', 32),
    base_type: get(m, 'base_type', 'circular'),
    base_dimensions: get(m, 'base_dimensions', {}),
    rotation: get(m, 'rotation', 0.0),
  };
}

/** _get_deployed_models_split: on-board alive models by allegiance (pile-in / consolidation obstacles). */
export function getDeployedModelsSplit(snapshot: Dict, excludeUnitId: string, owner: number): { friendly: DeployedModel[]; enemy: DeployedModel[] } {
  const friendly: DeployedModel[] = [];
  const enemy: DeployedModel[] = [];
  const units = get(snapshot, 'units', {}) as Dict;
  for (const uid of Object.keys(units)) {
    if (uid === excludeUnitId) continue;
    const u = units[uid];
    if (!onBoard(u)) continue;
    const isFriendly = gdInt(get(u, 'owner', 0)) === owner;
    for (const m of get(u, 'models', []) as Dict[]) {
      if (!truthy(get(m, 'alive', true))) continue;
      const e = entryOf(m);
      if (e === null) continue;
      (isFriendly ? friendly : enemy).push(e);
    }
  }
  return { friendly, enemy };
}

/** _get_deployed_models_excluding_unit (with unit / model identity). */
export function getDeployedModelsExcludingUnit(snapshot: Dict, excludeUnitId: string): DeployedModel[] {
  const out: DeployedModel[] = [];
  const units = get(snapshot, 'units', {}) as Dict;
  for (const uid of Object.keys(units)) {
    if (uid === excludeUnitId) continue;
    const u = units[uid];
    if (!onBoard(u)) continue;
    for (const m of get(u, 'models', []) as Dict[]) {
      if (!truthy(get(m, 'alive', true))) continue;
      const e = entryOf(m);
      if (e === null) continue;
      e.unit_id = uid;
      e.model_id = str(get(m, 'id', ''));
      out.push(e);
    }
  }
  return out;
}

/** _get_engaging_enemy_units: enemies with a model within ER of this unit (round-base approximation). */
export function getEngagingEnemyUnits(unit: Unit, _unitId: string, enemies: Dict): { enemy_id: string; enemy_unit: Unit }[] {
  const out: { enemy_id: string; enemy_unit: Unit }[] = [];
  const alive = getAliveModelsWithPositions(unit);
  const own = get(unit, 'models', []) as Dict[];
  const ownMm = own.length > 0 ? get(own[0], 'base_mm', 32) : 32;
  const ownR = (gdFloat(ownMm) / 2.0) * (PIXELS_PER_INCH / 25.4);
  for (const eid of Object.keys(enemies)) {
    const enemy = enemies[eid] as Unit;
    let engaging = false;
    for (const em of get(enemy, 'models', []) as Dict[]) {
      if (engaging) break;
      if (!truthy(get(em, 'alive', true))) continue;
      const ep = getModelPosition(em);
      if (ep === null) continue;
      const eR = (gdFloat(get(em, 'base_mm', 32)) / 2.0) * (PIXELS_PER_INCH / 25.4);
      const thr = ownR + eR + engagementRangePx();
      for (const om of alive) {
        const op = getModelPosition(om);
        if (op === null) continue;
        if (dist(op, ep) < thr) {
          engaging = true;
          break;
        }
      }
    }
    if (engaging) out.push({ enemy_id: eid, enemy_unit: enemy });
  }
  return out;
}

/** gdFormat re-export for the deciders' print lines. */
export { gdFormat };
