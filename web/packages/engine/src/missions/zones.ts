// Deployment-zone and unit helpers shared by primary and secondary missions
// (SecondaryMissionManager.gd:2864-3155). MissionManager reached into the
// private `_get_deployment_zone_polygon` six times; extracting it here breaks
// the MM <-> SMM cycle (port-inventory missions.md R5).
//
// Positions are Godot px; every model position becomes a float32 Vector2 as in
// Godot (`Vector2(pos.x, pos.y)`), and Geometry2D.is_point_in_polygon /
// Vector2.distance_to are the bit-exact float32 ports.

import { isPointInPolygonPx } from '../geometry/godot2d.ts';
import { baseRadiusPx } from '../geometry/bases.ts';
import { add, dist, divS, sub, vec } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import { UnitStatus } from '../state/schema.ts';
import { arrOf, dictOf, gdIntOf, get, hasAliveModel, isAlive, posPx, truthy } from './util.ts';
import type { Dict } from './util.ts';
import { stateObjectives } from './objectives.ts';

function units(state: Dict): Dict {
  return dictOf(get(state, 'units', {}));
}

function opponentOf(player: number): number {
  return player === 1 ? 2 : 1;
}

function isUndeployed(unit: Dict): boolean {
  return get(unit, 'status', UnitStatus.UNDEPLOYED) === UnitStatus.UNDEPLOYED;
}

/** String.to_upper for keyword compares (ASCII keywords; JS toUpperCase is a superset). */
function upper(v: unknown): string {
  return String(v).toUpperCase();
}

/** SMM._get_deployment_zone_polygon(player): board.deployment_zones[player].poly (inches) as px, [] when absent. */
export function deploymentZonePolygonPx(state: Dict, player: number): V[] {
  for (const z of arrOf(get(dictOf(get(state, 'board', {})), 'deployment_zones', []))) {
    const zone = dictOf(z);
    if (get(zone, 'player', 0) === player) {
      return arrOf(get(zone, 'poly', [])).map((pt) => vec(Number(get(pt, 'x', 0)) * 40, Number(get(pt, 'y', 0)) * 40));
    }
  }
  return [];
}

/** SMM._unit_has_excluded_keyword: keyword-only exclusion ("Battle-shocked" entries skipped). */
export function unitHasExcludedKeyword(unit: Dict, exclusions: readonly unknown[]): boolean {
  const keywords = arrOf(get(dictOf(get(unit, 'meta', {})), 'keywords', []));
  for (const excl of exclusions) {
    if (excl === 'Battle-shocked') continue;
    for (const kw of keywords) if (upper(kw) === upper(excl)) return true;
  }
  return false;
}

/** SMM._is_unit_excluded: excluded keyword or battle-shock entry, undeployed, or no alive model. */
export function isUnitExcluded(unit: Dict, exclusions: readonly unknown[]): boolean {
  const keywords = arrOf(get(dictOf(get(unit, 'meta', {})), 'keywords', []));
  const flags = dictOf(get(unit, 'flags', {}));
  for (const excl of exclusions) {
    if (excl === 'Battle-shocked' && truthy(get(flags, 'battle_shocked', false))) return true;
    for (const kw of keywords) if (upper(kw) === upper(excl)) return true;
  }
  if (isUndeployed(unit)) return true;
  if (!hasAliveModel(unit)) return true;
  return false;
}

/** SMM._is_unit_wholly_in_zone: every alive model's CENTRE inside the polygon (false for an empty polygon or a null position). */
export function isUnitWhollyInZone(unit: Dict, zonePx: readonly V[]): boolean {
  if (zonePx.length === 0) return false;
  for (const m of arrOf(get(unit, 'models', []))) {
    if (!isAlive(m)) continue;
    const raw = get<unknown>(m, 'position', null);
    if (raw === null) return false;
    const p = posPx(raw);
    if (p === null || !isPointInPolygonPx(p, zonePx)) return false;
  }
  return true;
}

/** SMM._is_unit_wholly_in_rect: every alive model's centre within [min, max] (inclusive). */
export function isUnitWhollyInRect(unit: Dict, rectMin: V, rectMax: V): boolean {
  for (const m of arrOf(get(unit, 'models', []))) {
    if (!isAlive(m)) continue;
    const raw = get<unknown>(m, 'position', null);
    if (raw === null) return false;
    const p = posPx(raw);
    if (p === null) return false;
    if (p.x < rectMin.x || p.x > rectMax.x || p.y < rectMin.y || p.y > rectMax.y) return false;
  }
  return true;
}

function edgeDist(model: Dict, p: V, point: V): number {
  const r = baseRadiusPx(gdIntOf(get(model, 'base_mm', 32)));
  return Math.max(0.0, dist(p, point) - r);
}

/** SMM._is_unit_far_from_point: every alive model's base edge (circle approximation) farther than `minDistancePx`. */
export function isUnitFarFromPoint(unit: Dict, pointPx: V, minDistancePx: number): boolean {
  for (const m of arrOf(get(unit, 'models', []))) {
    if (!isAlive(m)) continue;
    const raw = get<unknown>(m, 'position', null);
    if (raw === null) return false;
    const p = posPx(raw);
    if (p === null) return false;
    if (edgeDist(dictOf(m), p, pointPx) <= minDistancePx) return false;
  }
  return true;
}

/** SMM._has_model_within_range: any alive model's base edge (circle approximation) within `maxRangePx`. */
export function hasModelWithinRange(unit: Dict, pointPx: V, maxRangePx: number): boolean {
  for (const m of arrOf(get(unit, 'models', []))) {
    if (!isAlive(m)) continue;
    const p = posPx(get(m, 'position', null));
    if (p === null) continue;
    if (edgeDist(dictOf(m), p, pointPx) <= maxRangePx) return true;
  }
  return false;
}

/** SMM._count_units_wholly_in_nml(player, exclude): units with no alive-model centre in either deployment zone. */
export function countUnitsWhollyInNml(state: Dict, player: number, exclude: readonly unknown[] = []): number {
  const p1 = deploymentZonePolygonPx(state, 1);
  const p2 = deploymentZonePolygonPx(state, 2);
  let count = 0;
  const us = units(state);
  for (const unitId of Object.keys(us)) {
    const unit = dictOf(us[unitId]);
    if (get(unit, 'owner', 0) !== player) continue;
    if (isUnitExcluded(unit, exclude)) continue;
    let inP1 = false;
    let inP2 = false;
    let valid = true;
    for (const m of arrOf(get(unit, 'models', []))) {
      if (!isAlive(m)) continue;
      const raw = get<unknown>(m, 'position', null);
      const p = raw === null ? null : posPx(raw);
      if (p === null) {
        valid = false;
        break;
      }
      if (p1.length > 0 && isPointInPolygonPx(p, p1)) inP1 = true;
      if (p2.length > 0 && isPointInPolygonPx(p, p2)) inP2 = true;
    }
    if (valid && !inP1 && !inP2) count += 1;
  }
  return count;
}

/** SMM._has_enemy_infantry_13_plus: an enemy INFANTRY unit whose model list has 13+ entries (starting strength). */
export function hasEnemyInfantry13Plus(state: Dict, player: number): boolean {
  const opp = opponentOf(player);
  const us = units(state);
  for (const unitId of Object.keys(us)) {
    const unit = dictOf(us[unitId]);
    if (get(unit, 'owner', 0) !== opp) continue;
    const keywords = arrOf(get(dictOf(get(unit, 'meta', {})), 'keywords', []));
    if (!keywords.some((kw) => upper(kw) === 'INFANTRY')) continue;
    if (arrOf(get(unit, 'models', [])).length >= 13) return true;
  }
  return false;
}

/** SMM._has_enemy_model_with_wounds (Bring it Down): a deployed enemy unit with an alive model of W >= minWounds. */
export function hasEnemyModelWithWounds(state: Dict, player: number, minWounds: number): boolean {
  const opp = opponentOf(player);
  const us = units(state);
  for (const unitId of Object.keys(us)) {
    const unit = dictOf(us[unitId]);
    if (get(unit, 'owner', 0) !== opp) continue;
    if (isUndeployed(unit)) continue;
    for (const m of arrOf(get(unit, 'models', []))) if (isAlive(m) && gdIntOf(get(m, 'wounds', 1)) >= minWounds) return true;
  }
  return false;
}

/** SMM._has_enemy_unit_with_models (A Grievous Blow): a deployed enemy unit of starting strength >= minModels with an alive model. */
export function hasEnemyUnitWithModels(state: Dict, player: number, minModels: number): boolean {
  const opp = opponentOf(player);
  const us = units(state);
  for (const unitId of Object.keys(us)) {
    const unit = dictOf(us[unitId]);
    if (get(unit, 'owner', 0) !== opp) continue;
    if (isUndeployed(unit)) continue;
    if (arrOf(get(unit, 'models', [])).length < minModels) continue;
    if (hasAliveModel(unit)) return true;
  }
  return false;
}

/** SMM._has_enemy_monster_or_vehicle: a deployed enemy MONSTER or VEHICLE unit (alive or not). */
export function hasEnemyMonsterOrVehicle(state: Dict, player: number): boolean {
  const opp = opponentOf(player);
  const us = units(state);
  for (const unitId of Object.keys(us)) {
    const unit = dictOf(us[unitId]);
    if (get(unit, 'owner', 0) !== opp) continue;
    if (isUndeployed(unit)) continue;
    for (const kw of arrOf(get(dictOf(get(unit, 'meta', {})), 'keywords', []))) {
      const u = upper(kw);
      if (u === 'MONSTER' || u === 'VEHICLE') return true;
    }
  }
  return false;
}

/** SMM._count_player_units_on_battlefield: deployed units of `player` with an alive model. */
export function countPlayerUnitsOnBattlefield(state: Dict, player: number): number {
  let n = 0;
  const us = units(state);
  for (const unitId of Object.keys(us)) {
    const unit = dictOf(us[unitId]);
    if (get(unit, 'owner', 0) !== player) continue;
    if (isUndeployed(unit)) continue;
    if (hasAliveModel(unit)) n += 1;
  }
  return n;
}

/** SMM._get_opponent_units_on_battlefield: ids of the opponent's deployed units with an alive model (state order). */
export function opponentUnitsOnBattlefield(state: Dict, player: number): string[] {
  const opp = opponentOf(player);
  const out: string[] = [];
  const us = units(state);
  for (const unitId of Object.keys(us)) {
    const unit = dictOf(us[unitId]);
    if (get(unit, 'owner', 0) !== opp) continue;
    if (isUndeployed(unit)) continue;
    if (hasAliveModel(unit)) out.push(unitId);
  }
  return out;
}

/** SMM._get_no_mans_land_objectives: the objective dicts in zone "no_mans_land". */
export function noMansLandObjectives(state: Dict): Dict[] {
  return stateObjectives(state).filter((o) => get<unknown>(o, 'zone', '') === 'no_mans_land');
}

/**
 * SMM._check_table_quarter_presence(player, params) (SecondaryMissionManager.gd:1080-1121),
 * shared with MissionManager's 11e primary evaluator (MissionManager.gd:2724):
 * the number of table quarters holding a friendly, non-excluded unit wholly
 * within the quarter and with every model's base farther than
 * `min_distance_from_center` (6") from the centre, compared with `count`.
 */
export function checkTableQuarterPresence(state: Dict, player: number, params: Dict): boolean {
  const required = Number(get(params, 'count', 1));
  const minDist = Number(get(params, 'min_distance_from_center', 6.0));
  const exclude = arrOf(get(params, 'exclude', []));
  const size = dictOf(get(dictOf(get(state, 'board', {})), 'size', {}));
  const bw = Number(get(size, 'width', 44));
  const bh = Number(get(size, 'height', 60));
  const cx = bw / 2.0;
  const cy = bh / 2.0;
  const quarters = [
    { min_x: 0, max_x: cx, min_y: 0, max_y: cy },
    { min_x: cx, max_x: bw, min_y: 0, max_y: cy },
    { min_x: 0, max_x: cx, min_y: cy, max_y: bh },
    { min_x: cx, max_x: bw, min_y: cy, max_y: bh },
  ];
  const all = units(state);
  const minDistPx = minDist * 40.0;
  const centre = vec(cx * 40.0, cy * 40.0);
  let withPresence = 0;
  for (const q of quarters) {
    const qMin = vec(q.min_x * 40.0, q.min_y * 40.0);
    const qMax = vec(q.max_x * 40.0, q.max_y * 40.0);
    let has = false;
    for (const unitId of Object.keys(all)) {
      if (has) break;
      const unit = dictOf(all[unitId]);
      if (get(unit, 'owner', 0) !== player) continue;
      if (isUnitExcluded(unit, exclude)) continue;
      if (isUnitWhollyInRect(unit, qMin, qMax) && isUnitFarFromPoint(unit, centre, minDistPx)) has = true;
    }
    if (has) withPresence += 1;
  }
  return withPresence >= required;
}

/** A `{min, max}` rect (px, float32 Vector2 corners) as SMM._get_own_territory_rect returns it; null = Godot's {}. */
export interface PxRect {
  min: V;
  max: V;
  /** The territory's real outline, on a board that has one (board.territories: the official boards). It wins over min / max. */
  poly?: V[];
}

/** The player's territory as the board gives it (px), else null. */
export function boardTerritoryPx(state: Dict, player: number): V[] | null {
  const t = arrOf(get(dictOf(get(state, 'board', {})), 'territories', [])).map(dictOf).find((x) => Number(x.player) === player);
  return t === undefined ? null : arrOf(t.poly).map((p) => vec(Number(dictOf(p).x), Number(dictOf(p).y)));
}

/**
 * SMM._get_own_territory_rect (SecondaryMissionManager.gd:1838-1859), also read
 * by ShootingPhase (Plunder, ShootingPhase.gd:2685): "your territory"
 * approximated as the board half holding the player's deployment zone, split
 * along the axis where the zone centroid (float32 Vector2 sum / point count)
 * deviates most from the board centre. null when the player has no zone.
 */
export function ownTerritoryRect(state: Dict, player: number): PxRect | null {
  const own = boardTerritoryPx(state, player);
  if (own !== null) {
    const xs = own.map((p) => p.x);
    const ys = own.map((p) => p.y);
    return { min: vec(Math.min(...xs), Math.min(...ys)), max: vec(Math.max(...xs), Math.max(...ys)), poly: own };
  }
  const zone = deploymentZonePolygonPx(state, player);
  if (zone.length === 0) return null;
  const size = dictOf(get(dictOf(get(state, 'board', {})), 'size', {}));
  const boardW = Number(get(size, 'width', 44)) * 40.0;
  const boardH = Number(get(size, 'height', 60)) * 40.0;
  let centroid: V = vec(0, 0);
  for (const p of zone) centroid = add(centroid, p);
  centroid = divS(centroid, zone.length);
  const center = vec(boardW / 2.0, boardH / 2.0);
  const d = sub(centroid, center);
  if (Math.abs(d.x) >= Math.abs(d.y)) {
    if (d.x <= 0) return { min: vec(0, 0), max: vec(center.x, boardH) };
    return { min: vec(center.x, 0), max: vec(boardW, boardH) };
  }
  if (d.y <= 0) return { min: vec(0, 0), max: vec(boardW, center.y) };
  return { min: vec(0, center.y), max: vec(boardW, boardH) };
}

/** Two simple polygons (px) share a point: a corner of one in the other, or edges that cross. */
export function polygonsOverlapPx(a: readonly V[], b: readonly V[]): boolean {
  if (a.some((p) => isPointInPolygonPx(p, b as V[])) || b.some((p) => isPointInPolygonPx(p, a as V[]))) return true;
  const side = (p: V, q: V, r: V): number => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return a.some((p, i) => {
    const q = a[(i + 1) % a.length];
    return b.some((r, j) => {
      const s = b[(j + 1) % b.length];
      return side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0;
    });
  });
}

/** SMM._is_unit_partly_in_rect: any alive positioned model's centre (float32) inside the rect (inclusive); false for null. */
export function isUnitPartlyInRect(unit: Dict, rect: PxRect | null): boolean {
  if (rect === null) return false;
  for (const m of arrOf(get(unit, 'models', []))) {
    if (!isAlive(m)) continue;
    const p = posPx(get(m, 'position', null));
    if (p === null) continue;
    if (rect.poly !== undefined) {
      if (isPointInPolygonPx(p, rect.poly)) return true;
      continue;
    }
    if (p.x >= rect.min.x && p.x <= rect.max.x && p.y >= rect.min.y && p.y <= rect.max.y) return true;
  }
  return false;
}
