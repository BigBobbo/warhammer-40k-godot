// MissionManager's 11e read helpers (autoloads/MissionManager.gd 1757-1822,
// 2097-2166, 2881-3276, 3320-3354): controlled objectives, home / central /
// enemy-territory lookups, "unit in range of objective", the terrain-area
// helpers of Death Trap / Vanguard / Extract Relic and the kill-location checks.
//
// TerrainManager.terrain_features is `state.board.terrain_features` (GameState
// mirrors it there, GameState.gd:78-79, 1482-1483); the deployment zones are
// SecondaryMissionManager._get_deployment_zone_polygon (missions/zones.ts).
// Positions are Godot px, float32 Vector2 (compat/f32.ts) where Godot holds a
// Vector2.

import { str } from '../../compat/format.ts';
import { dist, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { godotSortCustom } from '../../compat/sort.ts';
import { isPointInPolygonPx } from '../../geometry/godot2d.ts';
import type { TerrainPiece } from '../../geometry/terrain.ts';
import type { State } from '../../core/registry.ts';
import { areaInDeploymentZone, areaInTerritory, areaObjective, modelWithinArea, officialAreas, unitsWithinArea, unitWhollyWithin, unitWithinArea } from '../areas.ts';
import type { OfficialArea } from '../areas.ts';
import { killsThisTurn11e } from '../kills.ts';
import { objectiveById, objectiveIdsByDesignation, stateObjectives } from '../objectives.ts';
import { modelDistanceToObjectivePx, modelInRangeOfHosts, objectiveHostAreas11e, objectivePosPx } from '../objectiveRange.ts';
import { missionState, objectiveControlKeysInGodotOrder } from '../state.ts';
import { arrOf, dictOf, gdIntOf, get, isAlive, isDict, polygonPx, posPx, stateTerrainPieces } from '../util.ts';
import type { Dict } from '../util.ts';
import { boardTerritoryPx, deploymentZonePolygonPx, isUnitWhollyInZone } from '../zones.ts';
import { condemnable, destroyedUnitIds, killsThisTurnPublished, publishedMissions, startedInArea, startedOnObjective } from './published.ts';
import type { MmDump } from './state.ts';

/** What the read helpers need: the state and the (working or live) manager dump. */
export interface MmRead {
  readonly state: State;
  readonly d: MmDump;
}

/** A read-only view of the live state (pure queries). */
export function mmView(state: State): MmRead {
  return { state, d: missionState(state) as MmDump };
}

export function unitsOf(state: State): Dict {
  return dictOf(get(state, 'units', {}));
}

/** GameState.get_battle_round(). */
export function battleRound(state: State): number {
  return Number(get(dictOf(get(state, 'meta', {})), 'battle_round', 1));
}

/** GameState.get_active_player(). */
export function activePlayer(state: State): number {
  return Number(get(dictOf(get(state, 'meta', {})), 'active_player', 1));
}

/** GameState.is_last_turn_of_round(player): player != get_first_turn_player(). */
export function isLastTurnOfRound(state: State, player: number): boolean {
  const ftp = gdIntOf(get(dictOf(get(state, 'meta', {})), 'first_turn_player', 0));
  return player !== (ftp === 1 || ftp === 2 ? ftp : 1);
}

/** Godot `==` between a stored controller (int or float) and a player int. */
export function eqInt(a: unknown, b: number): boolean {
  return typeof a === 'number' && a === b;
}

/** `x in arr` over string ids (Godot `in` on an Array compares by value). */
export function inArr(arr: unknown, v: unknown): boolean {
  return arrOf(arr).some((x) => x === v);
}

/** MissionManager._get_controlled_objectives (excluding removed / burned). */
export function controlledObjectives(v: MmRead, player: number): string[] {
  const out: string[] = [];
  const ocs = dictOf(v.d.objective_control_state);
  for (const objId of objectiveControlKeysInGodotOrder(v.state, ocs)) {
    if (inArr(v.d.removed_objectives, objId) || inArr(v.d.burned_objectives_arr, objId)) continue;
    if (eqInt(ocs[objId], player)) out.push(objId);
  }
  return out;
}

/** objective_control_state.get(id, 0). */
export function controllerOf(v: MmRead, objId: string): unknown {
  return get(dictOf(v.d.objective_control_state), objId, 0);
}

/** MissionManager._get_controlled_nml_objectives. */
export function controlledNmlObjectives(v: MmRead, player: number): string[] {
  const out: string[] = [];
  for (const obj of stateObjectives(v.state)) {
    if (get<unknown>(obj, 'zone', '') !== 'no_mans_land') continue;
    const id = get<unknown>(obj, 'id', undefined);
    if (inArr(v.d.removed_objectives, id)) continue;
    if (eqInt(controllerOf(v, id as string), player)) out.push(id as string);
  }
  return out;
}

/** MissionManager._is_home_objective_11e. */
export function isHomeObjective11e(state: State, objId: string, player: number): boolean {
  return get<unknown>(objectiveById(state, objId), 'zone', '') === `player${player}`;
}

/** MissionManager._controls_enemy_home_11e. */
export function controlsEnemyHome11e(v: MmRead, player: number): boolean {
  const opponent = 3 - player;
  for (const obj of stateObjectives(v.state)) {
    if (get<unknown>(obj, 'zone', '') === `player${opponent}` && eqInt(controllerOf(v, get(obj, 'id', '')), player)) return true;
  }
  return false;
}

/**
 * Every central objective: the "central" designation, else the objective nearest the board centre. Godot knows one
 * (MissionManager._get_central_objective_id_11e); the official cards can have two, and the missions score for "one or
 * more central objectives".
 */
export function centralObjectiveIds11e(state: State): string[] {
  const centrals = objectiveIdsByDesignation(state, 'central') as string[];
  if (centrals.length > 0) return centrals;
  const size = dictOf(get(dictOf(get(state, 'board', {})), 'size', {}));
  const center = vec((Number(get(size, 'width', 44)) / 2.0) * 40, (Number(get(size, 'height', 60)) / 2.0) * 40);
  let bestId = '';
  let best = Infinity;
  for (const obj of stateObjectives(state)) {
    const p = posPx(get(obj, 'position', null));
    if (p === null) continue;
    const d = dist(p, center);
    if (d < best) {
      best = d;
      bestId = get(obj, 'id', '');
    }
  }
  return bestId === '' ? [] : [bestId];
}

/** The central objectives the player controls. */
export function controlledCentrals11e(v: MmRead, player: number): string[] {
  return centralObjectiveIds11e(v.state).filter((id) => eqInt(controllerOf(v, id), player));
}

/**
 * Vital Link: the player's operation markers within range of the central objectives in `ids`. A board with one central
 * objective has them all on it (Godot's single count); with two, operation_markers_at says where each one is.
 */
export function operationMarkersAt11e(state: State, st: Dict, ids: readonly string[]): number {
  if (centralObjectiveIds11e(state).length <= 1) return ids.length > 0 ? gdIntOf(get(st, 'operation_markers', 0)) : 0;
  const at = dictOf(get(st, 'operation_markers_at', {}));
  return ids.reduce((n, id) => n + gdIntOf(get(at, id, 0)), 0);
}

/** MissionManager._get_home_objective_id_11e. */
export function homeObjectiveId11e(state: State, player: number): string {
  for (const obj of stateObjectives(state)) if (get<unknown>(obj, 'zone', '') === `player${player}`) return get(obj, 'id', '');
  return '';
}

/**
 * MissionManager._objective_in_enemy_territory_11e: in the enemy zone, or the Central objective. On an official board: any
 * part of the objective's terrain area in the opponent's territory.
 */
export function objectiveInEnemyTerritory11e(state: State, objId: string, player: number): boolean {
  const obj = objectiveById(state, objId);
  const areas = officialAreas(state);
  if (areas !== null) return areas.some((a) => areaObjective(state, a)?.id === objId && areaInTerritory(state, a, 3 - player));
  if (get<unknown>(obj, 'zone', '') === `player${3 - player}`) return true;
  return get<unknown>(obj, 'designation', '') === 'central';
}

function terrain(state: State): TerrainPiece[] {
  return stateTerrainPieces(state);
}

/** MissionManager._any_unit_in_range_of_objective_11e (radius_px kept by Godot only for the signature). */
export function anyUnitInRangeOfObjective11e(state: State, owner: number, objId: string): boolean {
  const obj = objectiveById(state, objId);
  if (get<unknown>(obj, 'position', null) === null) return false;
  const hosts = objectiveHostAreas11e(obj, terrain(state));
  const objPx = objectivePosPx(obj);
  const units = unitsOf(state);
  for (const unitId of Object.keys(units)) {
    const unit = dictOf(units[unitId]);
    if (gdIntOf(get(unit, 'owner', 0)) !== owner) continue;
    for (const m of arrOf(get(unit, 'models', []))) {
      if (!isAlive(m) || get<unknown>(m, 'position', null) === null) continue;
      if (modelInRangeOfHosts(dictOf(m), objPx, hosts)) return true;
    }
  }
  return false;
}

/** MissionManager._friendly_unit_in_range_of_objective_11e. */
export function friendlyUnitInRangeOfObjective11e(state: State, player: number, objId: string): boolean {
  return anyUnitInRangeOfObjective11e(state, player, objId);
}

/** MissionManager._enemy_unit_in_range_of_objective_11e. */
export function enemyUnitInRangeOfObjective11e(state: State, player: number, objId: string): boolean {
  return anyUnitInRangeOfObjective11e(state, 3 - player, objId);
}

/** MissionManager._unit_on_battlefield_11e: not embarked, an alive model with a position. */
export function unitOnBattlefield11e(state: State, unitId: string): boolean {
  const unit = dictOf(get(unitsOf(state), unitId, {}));
  const emb = get<unknown>(unit, 'embarked_in', null);
  if (emb !== null && str(emb) !== '') return false;
  for (const m of arrOf(get(unit, 'models', []))) {
    if (isAlive(m) && get<unknown>(m, 'position', null) !== null) return true;
  }
  return false;
}

/** MissionManager._unit_within_of_any_objective_11e. */
export function unitWithinOfAnyObjective11e(state: State, unitId: string): boolean {
  const unit = dictOf(get(unitsOf(state), unitId, {}));
  const features = terrain(state);
  for (const obj of stateObjectives(state)) {
    const hosts = objectiveHostAreas11e(obj, features);
    const objPx = objectivePosPx(obj);
    for (const m of arrOf(get(unit, 'models', []))) {
      if (!isAlive(m) || get<unknown>(m, 'position', null) === null) continue;
      if (modelInRangeOfHosts(dictOf(m), objPx, hosts)) return true;
    }
  }
  return false;
}

/** MissionManager._condemn_eligible_units_11e: enemy units on the battlefield in range of an objective. */
export function condemnEligibleUnits11e(state: State, player: number): string[] {
  if (publishedMissions(state)) return condemnable(state, player).ids; // GODOT DEFECT MISSION-CARDS fixed: Punishment as printed
  const opponent = 3 - player;
  const out: string[] = [];
  const units = unitsOf(state);
  for (const unitId of Object.keys(units)) {
    const unit = dictOf(units[unitId]);
    if (gdIntOf(get(unit, 'owner', 0)) !== opponent || !unitOnBattlefield11e(state, unitId)) continue;
    if (unitWithinOfAnyObjective11e(state, unitId)) out.push(unitId);
  }
  return out;
}

/** MissionManager._nearest_objective_in_range_11e(unit_id, radius, filter "non_home" | "nml" | other, player). */
export function nearestObjectiveInRange11e(state: State, unitId: string, objFilter: string, player: number): string {
  const unit = dictOf(get(unitsOf(state), unitId, {}));
  const features = terrain(state);
  let bestId = '';
  let best = Infinity;
  for (const obj of stateObjectives(state)) {
    const objId = get<string>(obj, 'id', '');
    if (objFilter === 'non_home' && isHomeObjective11e(state, objId, player)) continue;
    if (objFilter === 'nml' && get<unknown>(obj, 'zone', '') !== 'no_mans_land') continue;
    const hosts = objectiveHostAreas11e(obj, features);
    const objPx = objectivePosPx(obj);
    for (const m of arrOf(get(unit, 'models', []))) {
      if (!isAlive(m) || get<unknown>(m, 'position', null) === null) continue;
      if (!modelInRangeOfHosts(dictOf(m), objPx, hosts)) continue;
      const d = modelDistanceToObjectivePx(dictOf(m), obj, features);
      if (d < best) {
        best = d;
        bestId = objId;
      }
    }
  }
  return bestId;
}

// ------------------------------------------------------------ terrain features

/** TerrainManager.terrain_features: the raw feature dicts (px). */
export function terrainFeatures(state: State): Dict[] {
  return arrOf(get(dictOf(get(state, 'board', {})), 'terrain_features', [])).filter(isDict) as Dict[];
}

/** `feature.get("position", Vector2.ZERO)` (Vector2 or {x, y}) as a float32 Vector2. */
export function featurePos(feature: Dict): V {
  return posPx(get(feature, 'position', null)) ?? vec(0, 0);
}

/** `feature.get("polygon", PackedVector2Array())` as float32 px points. */
export function featurePoly(feature: Dict): V[] {
  return polygonPx(get(feature, 'polygon', []));
}

/** TerrainManager.get_terrain_at_position: the first feature whose polygon contains the point ({} when none). */
export function terrainAtPosition(state: State, pos: V): Dict {
  for (const f of terrainFeatures(state)) if (isPointInPolygonPx(pos, featurePoly(f))) return f;
  return {};
}

/** The official board's terrain area a base belongs to (null on other boards). */
function officialAreaOf(state: State, featureId: string): OfficialArea | null {
  return officialAreas(state)?.find((a) => a.ids.includes(featureId)) ?? null;
}

/** MissionManager._unit_terrain_area_in_enemy_territory_11e (Vanguard Operation). */
export function unitTerrainAreaInEnemyTerritory11e(state: State, unitId: string, player: number): string {
  const unit = dictOf(get(unitsOf(state), unitId, {}));
  const areas = officialAreas(state);
  if (areas !== null) return areas.find((a) => areaInTerritory(state, a, 3 - player) && unitWithinArea(unit, a))?.id ?? '';
  const enemyZone = deploymentZonePolygonPx(state, 3 - player);
  if (enemyZone.length === 0) return '';
  for (const feature of terrainFeatures(state)) {
    if (!isPointInPolygonPx(featurePos(feature), enemyZone)) continue;
    const polygon = featurePoly(feature);
    if (polygon.length === 0) continue;
    for (const m of arrOf(get(unit, 'models', []))) {
      if (!isAlive(m) || get<unknown>(m, 'position', null) === null) continue;
      const p = posPx(get(m, 'position', null));
      if (p !== null && isPointInPolygonPx(p, polygon)) return str(get(feature, 'id', ''));
    }
  }
  return '';
}

/** MissionManager._player_model_in_terrain_11e: an alive model's centre inside the feature polygon. */
export function playerModelInTerrain11e(state: State, player: number, feature: Dict): boolean {
  const area = officialAreaOf(state, str(get(feature, 'id', '')));
  if (area !== null) return unitsWithinArea(state, player, area).length > 0;
  const polygon = featurePoly(feature);
  if (polygon.length === 0) return false;
  const units = unitsOf(state);
  for (const unitId of Object.keys(units)) {
    const unit = dictOf(units[unitId]);
    if (gdIntOf(get(unit, 'owner', 0)) !== player) continue;
    for (const m of arrOf(get(unit, 'models', []))) {
      if (!isAlive(m) || get<unknown>(m, 'position', null) === null) continue;
      const p = posPx(get(m, 'position', null));
      if (p !== null && isPointInPolygonPx(p, polygon)) return true;
    }
  }
  return false;
}

/** MissionManager._layout_defines_terrain_areas_11e: any piece_class "area" feature. */
export function layoutDefinesTerrainAreas11e(state: State): boolean {
  for (const f of terrainFeatures(state)) if (str(get(f, 'piece_class', '')) === 'area') return true;
  return false;
}

/** MissionManager._units_with_model_in_terrain_11e. */
export function unitsWithModelInTerrain11e(state: State, player: number, feature: Dict): string[] {
  const area = officialAreaOf(state, str(get(feature, 'id', '')));
  if (area !== null) return unitsWithinArea(state, player, area);
  const polygon = featurePoly(feature);
  const out: string[] = [];
  if (polygon.length === 0) return out;
  const units = unitsOf(state);
  for (const unitId of Object.keys(units)) {
    const unit = dictOf(units[unitId]);
    if (gdIntOf(get(unit, 'owner', 0)) !== player) continue;
    if (!unitOnBattlefield11e(state, unitId)) continue;
    for (const m of arrOf(get(unit, 'models', []))) {
      if (!isAlive(m) || get<unknown>(m, 'position', null) === null) continue;
      const p = posPx(get(m, 'position', null));
      if (p !== null && isPointInPolygonPx(p, polygon)) {
        out.push(str(unitId));
        break;
      }
    }
  }
  return out;
}

/** MissionManager._terrain_objective_ids_11e: objectives naming the area in source_pieces, else markers inside its polygon. */
export function terrainObjectiveIds11e(state: State, featureId: string): string[] {
  const out: string[] = [];
  for (const obj of stateObjectives(state)) {
    if (inArr(get(obj, 'source_pieces', []), featureId)) out.push(str(get(obj, 'id', '')));
  }
  if (out.length > 0) return out;
  for (const feature of terrainFeatures(state)) {
    if (str(get(feature, 'id', '')) !== featureId) continue;
    const polygon = featurePoly(feature);
    if (polygon.length === 0) continue;
    for (const obj of stateObjectives(state)) {
      const p = posPx(get(obj, 'position', null));
      if (p !== null && isPointInPolygonPx(p, polygon)) out.push(str(get(obj, 'id', '')));
    }
  }
  return out;
}

/** MissionManager._terrain_contains_objective_11e. */
export function terrainContainsObjective11e(state: State, featureId: string): boolean {
  return terrainObjectiveIds11e(state, featureId).length > 0;
}

/**
 * GDScript String.capitalize (ustring.cpp): camelCase / snake_case split into
 * words, each word's first letter upper-cased and the rest lower-cased. Covers
 * the ASCII ids and designations it is called on here.
 */
export function gdCapitalize(s: string): string {
  // _camelcase_to_underscore, then replace("_", " ").strip_edges()
  let snake = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const prev = i > 0 ? s[i - 1] : '';
    const next = i + 1 < s.length ? s[i + 1] : '';
    const isUpper = c >= 'A' && c <= 'Z';
    const prevLower = prev >= 'a' && prev <= 'z';
    const prevDigit = prev >= '0' && prev <= '9';
    const prevUpper = prev >= 'A' && prev <= 'Z';
    const nextLower = next >= 'a' && next <= 'z';
    if (i > 0 && ((isUpper && (prevLower || prevDigit)) || (isUpper && prevUpper && nextLower))) snake += '_';
    snake += c;
  }
  const words = snake.toLowerCase().replaceAll('_', ' ').trim().split(' ');
  return words.map((w) => (w === '' ? '' : w[0].toUpperCase() + w.slice(1))).join(' ');
}

/** MissionManager._terrain_area_size_word_11e. */
export function terrainAreaSizeWord11e(feature: Dict): string {
  const fid = str(get(feature, 'id', ''));
  if (fid.startsWith('area-large')) return 'Large';
  if (fid.startsWith('area-medium')) return 'Medium';
  if (fid.startsWith('area-trapezoid')) return 'Angled';
  if (fid.startsWith('area-long-line')) return 'Long';
  if (fid.startsWith('area-short-line')) return 'Small';
  return gdCapitalize(str(get(feature, 'type', 'terrain')));
}

/** MissionManager._terrain_area_label_11e (player-facing label; plain data). */
export function terrainAreaLabel11e(state: State, feature: Dict, player: number): string {
  const pos = featurePos(feature);
  let territory = "No Man's Land";
  const mine = deploymentZonePolygonPx(state, player);
  const theirs = deploymentZonePolygonPx(state, 3 - player);
  if (mine.length > 0 && isPointInPolygonPx(pos, mine)) territory = 'your territory';
  else if (theirs.length > 0 && isPointInPolygonPx(pos, theirs)) territory = 'enemy territory';
  const size = dictOf(get(dictOf(get(state, 'board', {})), 'size', {}));
  const boardW = Number(get(size, 'width', 44)) * 40;
  let flank = 'centre';
  if (boardW > 0) {
    if (pos.x < boardW / 3.0) flank = 'left';
    else if (pos.x > (boardW * 2.0) / 3.0) flank = 'right';
  }
  const label = `${terrainAreaSizeWord11e(feature)} area \u2014 ${flank}, ${territory}`;
  const objIds = terrainObjectiveIds11e(state, str(get(feature, 'id', '')));
  if (objIds.length === 0) return `${label} (2 VP)`;
  const designation = str(get(objectiveById(state, objIds[0]), 'designation', ''));
  if (designation !== '') return `${label} \u2014 holds the ${gdCapitalize(designation)} objective (5 VP)`;
  return `${label} \u2014 holds an objective (5 VP)`;
}

export interface BoobyTrapCandidate {
  id: string;
  label: string;
  holds_objective: boolean;
  units: string[];
}

/** MissionManager.get_booby_trap_candidates_11e: untrapped areas holding a model of the player, objective areas first. */
export function boobyTrapCandidates11e(v: MmRead, player: number): BoobyTrapCandidate[] {
  const already = arrOf(get(dictOf(get(v.d.primary_state_11e, String(player), {})), 'trapped', []));
  const layoutHasAreas = layoutDefinesTerrainAreas11e(v.state);
  const official = officialAreas(v.state);
  const out: BoobyTrapCandidate[] = [];
  for (const feature of terrainFeatures(v.state)) {
    const fid = str(get(feature, 'id', ''));
    if (fid === '' || already.includes(fid)) continue;
    if (layoutHasAreas && str(get(feature, 'piece_class', '')) !== 'area') continue;
    if (official !== null) {
      // one entry for joined bases; "one objective (excluding your home objective) or ... one terrain area that is not
      // within your deployment zone"
      const area = official.find((a) => a.id === fid);
      if (area === undefined) continue;
      const obj = areaObjective(v.state, area);
      const objective = obj !== null && !isHomeObjective11e(v.state, str(obj.id), player);
      if (!objective && areaInDeploymentZone(v.state, area, player)) continue;
    }
    const units = unitsWithModelInTerrain11e(v.state, player, feature);
    if (units.length === 0) continue;
    out.push({
      id: fid,
      label: terrainAreaLabel11e(v.state, feature, player),
      holds_objective: terrainObjectiveIds11e(v.state, fid).length > 0,
      units,
    });
  }
  godotSortCustom(out, (a, b) => {
    if (a.holds_objective !== b.holds_objective) return a.holds_objective;
    return a.id < b.id;
  });
  return out;
}

export interface BoobyTrapAssignment {
  granted: string[];
  refused: string[];
  /** unit_id -> area id (Godot `used`, insertion order) */
  units: { [unitId: string]: string };
}

/** MissionManager._assign_booby_trap_units_11e: one distinct unit per trapped area, greedy in request order. */
export function assignBoobyTrapUnits11e(v: MmRead, player: number, areaIds: readonly unknown[]): BoobyTrapAssignment {
  const candidates = new Map<string, string[]>();
  for (const entry of boobyTrapCandidates11e(v, player)) candidates.set(entry.id, entry.units);
  const used: { [unitId: string]: string } = {};
  const granted: string[] = [];
  const refused: string[] = [];
  for (const aid of areaIds) {
    const aidS = str(aid);
    let assigned = '';
    for (const unitId of candidates.get(aidS) ?? []) {
      if (!Object.hasOwn(used, unitId)) {
        assigned = str(unitId);
        break;
      }
    }
    if (assigned === '') {
      refused.push(aidS);
      continue;
    }
    used[assigned] = aidS;
    granted.push(aidS);
  }
  return { granted, refused, units: used };
}

/** Dictionary.find_key(value): the first key holding the value, or null. */
export function findKey(d: { [k: string]: unknown }, value: unknown): string | null {
  for (const k of Object.keys(d)) if (d[k] === value) return k;
  return null;
}

/** MissionManager._destroyed_enemy_units_this_turn_11e: units in the active player's turn-start snapshot owned by the enemy, now wiped. */
export function destroyedEnemyUnitsThisTurn11e(v: MmRead, player: number): string[] {
  // GODOT DEFECT MISSION-CARDS fixed: an Attached unit is destroyed with its last model (19.02)
  if (killsThisTurnPublished(v.state, player) !== null) return destroyedUnitIds(v.state, 3 - player);
  const out: string[] = [];
  const snapshot = dictOf(get(v.d.alive_at_turn_start_11e, str(activePlayer(v.state)), {}));
  const units = unitsOf(v.state);
  for (const unitId of Object.keys(snapshot)) {
    const unit = dictOf(get(units, unitId, {}));
    if (Object.keys(unit).length === 0 || gdIntOf(get(unit, 'owner', 0)) !== 3 - player) continue;
    let anyAlive = false;
    for (const m of arrOf(get(unit, 'models', []))) {
      if (isAlive(m)) {
        anyAlive = true;
        break;
      }
    }
    if (!anyAlive) out.push(unitId);
  }
  return out;
}

/** MissionManager._destroyed_enemy_near_objective_11e (dead models keep their positions). */
export function destroyedEnemyNearObjective11e(v: MmRead, player: number, objId: string): boolean {
  const obj = objectiveById(v.state, objId);
  if (get<unknown>(obj, 'position', null) === null) return false;
  const noted = startedOnObjective(v, player, destroyedEnemyUnitsThisTurn11e(v, player), [objId]);
  if (noted !== null) return noted; // GODOT DEFECT MISSION-CARDS fixed: where it started the turn, not where it died
  const hosts = objectiveHostAreas11e(obj, terrain(v.state));
  const objPx = objectivePosPx(obj);
  const units = unitsOf(v.state);
  for (const unitId of destroyedEnemyUnitsThisTurn11e(v, player)) {
    const unit = dictOf(units[unitId]);
    for (const m of arrOf(get(unit, 'models', []))) {
      if (get<unknown>(m, 'position', null) === null) continue;
      if (modelInRangeOfHosts(dictOf(m), objPx, hosts)) return true;
    }
  }
  return false;
}

/** MissionManager._destroyed_enemy_near_any_objective_11e. */
export function destroyedEnemyNearAnyObjective11e(v: MmRead, player: number): boolean {
  for (const obj of stateObjectives(v.state)) if (destroyedEnemyNearObjective11e(v, player, get(obj, 'id', ''))) return true;
  return false;
}

/** MissionManager._destroyed_enemy_in_terrain_11e(player, trapped_only). */
export function destroyedEnemyInTerrain11e(v: MmRead, player: number, trappedOnly: boolean): boolean {
  const trapped = trappedOnly ? arrOf(get(dictOf(get(v.d.primary_state_11e, str(player), {})), 'trapped', [])) : [];
  const noted = startedInArea(v, player, destroyedEnemyUnitsThisTurn11e(v, player), trappedOnly);
  if (noted !== null) return noted; // GODOT DEFECT MISSION-CARDS fixed: where it started the turn, not where it died
  const units = unitsOf(v.state);
  const areas = officialAreas(v.state)?.filter((a) => !trappedOnly || trapped.includes(a.id));
  for (const unitId of destroyedEnemyUnitsThisTurn11e(v, player)) {
    const unit = dictOf(units[unitId]);
    for (const m of arrOf(get(unit, 'models', []))) {
      if (areas !== undefined) {
        if (get<unknown>(m, 'position', null) !== null && areas.some((a) => modelWithinArea(dictOf(m), a))) return true;
        continue;
      }
      const p = posPx(get(m, 'position', null));
      if (p === null) continue;
      const t = terrainAtPosition(v.state, p);
      if (Object.keys(t).length === 0) continue;
      if (trappedOnly && !trapped.includes(str(get(t, 'id', '')))) continue;
      return true;
    }
  }
  return false;
}

/** MissionManager._vanguard_area_held_11e: a friendly model in an enemy-territory feature with no enemy model in it. */
export function vanguardAreaHeld11e(state: State, player: number): boolean {
  const areas = officialAreas(state);
  if (areas !== null) return areas.some((a) => areaInTerritory(state, a, 3 - player) && unitsWithinArea(state, player, a).length > 0 && unitsWithinArea(state, 3 - player, a).length === 0);
  const enemyZone = deploymentZonePolygonPx(state, 3 - player);
  if (enemyZone.length === 0) return false;
  for (const feature of terrainFeatures(state)) {
    if (!isPointInPolygonPx(featurePos(feature), enemyZone)) continue;
    if (playerModelInTerrain11e(state, player, feature) && !playerModelInTerrain11e(state, 3 - player, feature)) return true;
  }
  return false;
}

/** MissionManager._final_relic_marker_held_11e. */
export function finalRelicMarkerHeld11e(v: MmRead, player: number): boolean {
  const markers = arrOf(v.d.relic_markers_11e);
  if (markers.length !== 1) return false;
  for (const feature of terrainFeatures(v.state)) {
    if (get<unknown>(feature, 'id', '') !== markers[0]) continue;
    return playerModelInTerrain11e(v.state, player, feature) && !playerModelInTerrain11e(v.state, 3 - player, feature);
  }
  return false;
}

/** MissionManager._enemy_wholly_in_my_dz_11e. On an official board: wholly within the player's territory, as the card says. */
export function enemyWhollyInMyDz11e(state: State, player: number): boolean {
  const territory = boardTerritoryPx(state, player);
  const myZone = territory ?? deploymentZonePolygonPx(state, player);
  if (myZone.length === 0) return false;
  const units = unitsOf(state);
  for (const unitId of Object.keys(units)) {
    const unit = dictOf(units[unitId]);
    if (gdIntOf(get(unit, 'owner', 0)) !== 3 - player || !unitOnBattlefield11e(state, unitId)) continue;
    if (territory !== null ? unitWhollyWithin(unit, territory) : isUnitWhollyInZone(unit, myZone)) return true;
  }
  return false;
}

/** MissionManager._relic_eligible_features_11e: feature ids whose position is outside the Disruption player's zone. */
export function relicEligibleFeatures11e(state: State, diPlayer: number): string[] {
  const areas = officialAreas(state);
  if (areas !== null) return areas.filter((a) => !areaInDeploymentZone(state, a, diPlayer)).map((a) => a.id);
  const diZone = deploymentZonePolygonPx(state, diPlayer);
  const out: string[] = [];
  for (const feature of terrainFeatures(state)) {
    const fid = str(get(feature, 'id', ''));
    if (fid === '') continue;
    if (diZone.length > 0 && isPointInPolygonPx(featurePos(feature), diZone)) continue;
    out.push(fid);
  }
  return out;
}

/** MissionManager._kills_this_turn_11e (missions/kills.ts). */
export function killsThisTurn(state: State, player: number): number {
  // GODOT DEFECT MISSION-CARDS fixed: this turn's, where Godot counts the whole battle round's
  return killsThisTurnPublished(state, player) ?? killsThisTurn11e(state, player);
}

/** MissionManager._get_objective_by_id. */
export { objectiveById };
