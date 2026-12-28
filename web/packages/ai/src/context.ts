// AiContext: the injected replacement for AIDecisionMaker's late-bound autoload
// getters (AIDecisionMaker.gd:51-100, 3264, 22853 and ~20 inline
// `Engine.get_main_loop().root.get_node_or_null(...)` sites). Godot reaches 11
// autoloads that way (port inventory ai.md §2.1 row 1, §6 risk 2); here every
// one of them is a field of this object, built once per decision from the
// engine context and the live state (plan §2.3 rule 5: no globals).
//
// Rules:
//  - The AI never re-implements a rule. Each port method calls the engine's
//    query API for the Godot method of the same name (named in its comment).
//  - Where that engine query is not ported yet the method throws
//    NotPortedError naming the owning session (O = LoS / targeting /
//    RulesEngine, R = movement / terrain movement / engagement, S = stratagems,
//    U = codex / faction & unit abilities), so a game that reaches it stops
//    with a clear reason instead of a guessed answer. createAiContext accepts
//    overrides for every port, which is how the owners plug theirs in.
//  - `log` is Godot's `print(...)`, `debug` is DebugLogger.info (CLAUDE.md: the
//    AI's debug logging is kept, routed through these sinks; a bulk sim passes
//    no-ops).

import { isTrackedState, stateEpoch, type EngineContext, type State } from '@w40k/engine/core';
import { setupQueries, placement } from '@w40k/engine/phases/setup';
import { modelOverlapsAnyWallMemo } from '@w40k/engine/rules/wall-overlap';
import { makeShape, shapesOverlapPx, type GeomModel } from '@w40k/engine/geometry';
import {
  modelInRangeOfHosts,
  objectivePosPx,
  type HostArea,
  modelWithinInchesOfObjective,
  modelOc,
  modelEdgeToPointPx,
  modelGapToObjectiveRangePx as missionsModelGapPx,
  objectiveHostAreas11e,
  objectiveIdsByDesignation,
  isObjectiveSecured,
  getStickyObjectives,
  stateTerrainPieces,
} from '@w40k/engine/missions';
import type { V } from '@w40k/engine/compat';
import { polyToPx, toPx } from '@w40k/engine/compat';
import { chargePenaltyCandidates, pxBoxOf, type PxBox } from './eval/terrain-reject.ts';
import { chargeTerrainPenalty, isPointInPolygonPx, legacyHeightInches, movementTerrainPenalty, type TerrainPiece } from '@w40k/engine/geometry';
import { findFactionStratagemByName } from '@w40k/engine/stratagems';
import { godotDefect } from '@w40k/engine/engine';
import { orks } from '@w40k/engine/codex';
import { createTargetingMemo, detectionRangeBaseInches, isModelHidden, terrainOf } from '@w40k/engine/targeting';
import type { LoadoutContext } from '@w40k/engine/weapons';
import { engineHiddenTerrain, engineRules, engineStratagems as engineStratagemsPorts } from './ports/engine-ports.ts';
import * as secondaryQ from '@w40k/engine/missions/secondary';
import type { AiData } from './data.ts';
import type { AbilityEffectsTable } from './eval/abilities.ts';
import type { AiLogger, AiMemory, Dict } from './memory.ts';
import { SILENT_AI_LOG } from './memory.ts';

/** Which porting session owns a not-yet-ported engine query (coordinator's session letters). */
export type PortOwner = 'O (LoS / targeting / RulesEngine)' | 'R (movement / terrain movement / engagement)' | 'S (stratagems)' | 'U (codex / faction & unit abilities)' | 'missions (secondary deck)' | 'phases (phase_state)';

export class NotPortedError extends Error {
  readonly owner: PortOwner;
  readonly site: string;
  constructor(owner: PortOwner, site: string) {
    super(`NOT-PORTED (${owner}): ${site}`);
    this.name = 'NotPortedError';
    this.owner = owner;
    this.site = site;
  }
}

function notPorted(owner: PortOwner, site: string): never {
  throw new NotPortedError(owner, site);
}

/** A Godot Vector2 in board px (float32 components). */
export type Vec = V;

// ---------------------------------------------------------------- ports

/** Measurement autoload (the methods AIDecisionMaker calls). Positions are float32 px. */
export interface MeasurementPort {
  /** Measurement.model_overlaps_any_wall(model with position/rotation, keywords) */
  modelOverlapsAnyWall(model: Dict, pos: Vec, rotation: number, keywords: readonly unknown[]): boolean;
  /** Measurement.shape_wholly_in_polygon(center, model, rotation, polygon) */
  shapeWhollyInPolygon(center: Vec, model: Dict, rotation: number, poly: readonly Vec[]): boolean;
  /** Measurement.model_outside_board(pos, model) */
  modelOutsideBoard(pos: Vec, model: Dict): boolean;
  /** Measurement.create_base_shape(a).overlaps_with(create_base_shape(b), posA, rotA, posB, rotB) */
  shapesOverlap(posA: Vec, modelA: Dict, rotA: number, posB: Vec, modelB: Dict, rotB: number): boolean;
  /** AttackSequence.check_unit_coherency({models}) (11e), models carry px positions. */
  checkUnitCoherency(models: Dict[]): { coherent: boolean; offenders: string[] };
  /** Measurement.is_in_engagement_range_shape_aware */
  isInEngagementRangeShapeAware(a: Dict, b: Dict): boolean;
  /** Measurement.model_to_model_distance_inches */
  modelToModelDistanceInches(a: Dict, b: Dict): number;
}

/** GameState autoload. */
export interface GameStatePort {
  /** GameState.state (the live dictionary; Godot reads it directly at _objective_at_pos and friends). */
  readonly state: State;
  /** GameState.get_active_player() */
  getActivePlayer(): number;
  /** GameState.unit_has_deep_strike(unit_id) */
  unitHasDeepStrike(unitId: string): boolean;
}

/** MissionManager autoload (objective range / OC / secured locks). */
export interface MissionPort {
  modelInObjectiveRange(model: Dict, objective: Dict): boolean;
  modelGapToObjectiveRangePx(model: Dict, objective: Dict): number;
  modelWithinInchesOfObjective(model: Dict, objective: Dict, inches: number): boolean;
  modelOc(unit: Dict, model: Dict): number;
  /** Measurement.model_edge_to_point_distance_px(model, point) */
  modelEdgeToPointPx(model: Dict, point: Vec): number;
  /** MissionManager._objective_host_areas_for_edition(objective): the hosting areas' px polygons. */
  objectiveHostAreaPolygons(objective: Dict): Vec[][];
  isObjectiveSecured(objId: string): { secured: boolean; player: number };
  getStickyObjectives(): { [id: string]: Dict };
  getObjectiveIdsByDesignation(designation: string): unknown[];
}

/**
 * RulesEngine (targeting, weapon profiles, LoS, snap shooting). Godot calls
 * these on the AI's snapshot (`board`); src/ports/engine-ports.ts backs them
 * with the engine's query API (src/rules/targeting.ts, src/weapons,
 * src/attack/overwatch.ts).
 */
export interface RulesPort {
  /** RulesEngine.get_eligible_targets(unit_id, board): target id -> {weapons_in_range, ...}, board order. */
  getEligibleTargets(unitId: string, board: Dict): Dict;
  /** RulesEngine._check_target_visibility(shooter, target, weapon_id, board) -> {visible, reason}. */
  checkTargetVisibility(shooterId: string, targetId: string, weaponId: string, board: Dict): Dict;
  /**
   * RulesEngine.get_eligible_shooter_models(shooter, weapon_id, target, board): the model ids carrying the weapon that
   * can fire it at the target (range / LoS per model). Used with GODOT DEFECT Y4-19 fixed; absent: not filtered.
   */
  eligibleShooterModels?(shooterId: string, weaponId: string, targetId: string, board: Dict): string[];
  /**
   * validate_shoot's 10.05 check for one weapon: the unit Advanced this turn, the weapon is not [ASSAULT] and no effect
   * lets it shoot after Advancing, so the engine refuses the weapon. Used with GODOT DEFECT AI1-ADVANCED-ASSAULT fixed;
   * absent: not filtered.
   */
  advanceForbidsWeapon?(unitId: string, weaponId: string, board: Dict): boolean;
  /** RulesEngine.get_unit_weapons(unit_id, board): model id -> weapon ids. */
  getUnitWeapons(unitId: string, board: Dict): { [modelId: string]: string[] };
  /** RulesEngine.get_weapon_profile(weapon_id, board) ({} when unknown). */
  getWeaponProfile(weaponId: string, board: Dict): Dict;
  /** RulesEngine.validate_blast_targeting(unit_id, target_id, weapon_id, board) -> {valid, errors}. */
  validateBlastTargeting(unitId: string, targetId: string, weaponId: string, board: Dict): Dict;
  /** RulesEngine.build_snap_assignments_11e(shooter_id, target_id, board). */
  buildSnapAssignments11e(shooterId: string, targetId: string, board: Dict): Dict[];
  /** RulesEngine.weapon_profile_can_target(weapon_id, target_unit, board) (Hunter profiles, 04.01.03). */
  weaponProfileCanTarget(weaponId: string, targetUnit: Dict, board: Dict): boolean;
  /** RulesEngine.is_one_shot_weapon / has_fired_one_shot. */
  isOneShotWeapon(weaponId: string, board: Dict): boolean;
  hasFiredOneShot(unit: Dict, modelId: string, weaponId: string): boolean;
  /** RulesEngine.is_pistol_weapon / is_torrent_weapon / is_monster_or_vehicle. */
  isPistolWeapon(weaponId: string, board: Dict): boolean;
  isTorrentWeapon(weaponId: string, board: Dict): boolean;
  isMonsterOrVehicle(unit: Dict): boolean;
  /** AbilityRegistry.has_ability(AbilityRegistry.from_weapon(get_weapon_profile(weapon_id, board)), ability_id). */
  weaponHasAbility(weaponId: string, board: Dict, abilityId: string): boolean;
  /** RulesEngine.get_grenade_eligible_targets(actor_unit_id, board) -> [{unit_id, unit_name, model_count}]. */
  getGrenadeEligibleTargets(actorUnitId: string, board: Dict): Dict[];
}

/** TerrainManager movement/charge/hidden queries (positions are Godot px, float32). */
export interface TerrainPort {
  /** TerrainManager.calculate_movement_terrain_penalty(from, to, has_fly, unit_keywords) -> inches */
  calculateMovementTerrainPenalty(from: Vec, to: Vec, hasFly: boolean, keywords: readonly unknown[]): number;
  /** TerrainManager.calculate_charge_terrain_penalty(from, to, has_fly, unit_keywords) -> inches */
  calculateChargeTerrainPenalty(from: Vec, to: Vec, hasFly: boolean, keywords: readonly unknown[]): number;
  /** TerrainManager.get_terrain_at_position(pos): the first piece whose polygon contains pos, or null ({}). */
  getTerrainAtPosition(pos: Vec): TerrainPiece | null;
  /** TerrainManager.can_unit_move_through_terrain(keywords, piece) */
  canUnitMoveThroughTerrain(keywords: readonly unknown[], piece: TerrainPiece): boolean;
  /** TerrainManager.get_height_inches(piece): category only, default tall (6"). */
  getHeightInches(piece: TerrainPiece): number;
  /** TerrainManager.terrain_features (the board's pieces). */
  terrainFeatures(): TerrainPiece[];
  canMoveThrough11e(...args: unknown[]): boolean;
  /** TerrainManager.is_model_hidden(model, unit) (13.09; reads the live battle round / active player). */
  isModelHidden(model: Dict, unit: Dict): boolean;
  /** TerrainManager.detection_range_base_inches(unit). */
  detectionRangeBaseInches(unit: Dict): number;
}

/** StratagemManager — session S (src/stratagems). */
export interface StratagemPort {
  getPlayerCp(player: number): number;
  canUseStratagem(player: number, stratagemId: string, unitId?: string): Dict;
  getStratagem(stratagemId: string): Dict;
  getImplementedFactionStratagemsForPlayer(player: number): unknown[];
  /** StratagemManager.find_faction_stratagem_by_name(player, name) -> id or "" */
  findFactionStratagemByName?(player: number, name: string): string;
  /** StratagemManager.get_grenade_eligible_units(player) -> [{unit_id, unit_name, ...}]. */
  getGrenadeEligibleUnits(player: number): Dict[];
  /** StratagemManager.stratagems.has(id) ? stratagems[id].cp_cost : default (AIDecisionMaker._get_stratagem_cp_cost). */
  stratagemCpCost(stratagemId: string, defaultCp: number): number;
}

/** FactionAbilityManager / UnitAbilityManager / codex modules — session U. */
export interface CodexPort {
  waaaghMeleeBonusApplies(unit: Dict): boolean;
  waaaghEffectsSummary(): string;
  unitHasDetachmentChargeReroll(unitId: string): boolean;
  getUsedOncePerBattleAbilities(): Dict;
  /** FormationsPhase / detachment helpers the formations decider reaches through `load()` (Custodes / SM). */
  formationsHint(kind: string, ...args: unknown[]): unknown;
  /**
   * decide_window_stratagem's free codex picks, in Godot's order: CustodesKatah.ai_pick,
   * OrkDetachments11e / CustodesDetachments / SWDetachments11e / SMDetachmentsA / B .ai_decide.
   * {} (or {use: false}) = no pick.
   */
  windowRulePick(player: number, windowId: string, offers: readonly Dict[], ctx: Dict): Dict;
  /** CustodesKatah.strip_katah_offers + `not OrkDetachments11e.is_rule_offer(o)`. */
  stripRuleOffers(offers: readonly Dict[]): Dict[];
  /** AIDecisionMaker._codex_for_strat(strat): the codex handler of a stratagem row, or null for a core one. */
  codexForStrat(strat: Dict): CodexStratHandler | null;
  /** Datasheet ability offers (is_ability): CustodesAbilities / OrkAbilities11e / SW / SM ai_score. */
  abilityAiScore(player: number, stratagemId: string, targetUnitId: string, windowId: string, ctx: Dict): number;
}

/** A codex stratagem handler (OrkCodex11e, CustodesCodex11e, SWCodex11e, SMCodex11e). */
export interface CodexStratHandler {
  aiKind(strat: Dict): string;
  aiScore(strat: Dict, player: number, targetUnitId: string, windowId: string, ctx: Dict): number;
}

/** SecondaryMissionManager (deck state lives in state.secondary_missions). */
export interface SecondaryPort {
  getActiveMissions(player: number): unknown[];
  getDeckSize(player: number): number;
  /** SecondaryMissionManager.is_initialized(player) (Godot takes the player; the arg is optional for old callers). */
  isInitialized(player?: number): boolean;
  /** SecondaryMissionManager.is_fixed_mode(player) */
  isFixedMode?(player: number): boolean;
  /** SecondaryMissionManager.get_pending_secondary_scores(player): [{mission_id, mission_name, vp, held}] */
  getPendingSecondaryScores?(player: number): Dict[];
}

export interface AiContext {
  mem: AiMemory;
  /** Godot print(). */
  log: AiLogger;
  /** DebugLogger.info(). */
  debug: AiLogger;
  data: AiData;
  /** AbilityRegistry effects table (engine data generated/abilities-tables.json ABILITY_EFFECTS), for AIAbilityAnalyzer. */
  abilityEffects: AbilityEffectsTable;
  engine: EngineContext;
  measurement: MeasurementPort;
  gameState: GameStatePort;
  missions: MissionPort;
  rules: RulesPort;
  terrain: TerrainPort;
  stratagems: StratagemPort;
  codex: CodexPort;
  secondaries: SecondaryPort;
}

const noLog: AiLogger = SILENT_AI_LOG;

/**
 * MissionManager.model_oc(unit, model) (missions/oc.ts), memoised while the answer cannot change:
 * only for a TRACKED state (core/epoch.ts: every write goes through the diff appliers, which bump
 * its epoch) at the same epoch, and only for the state's own unit dict and one of its own model
 * dicts (the driver's snapshot views hand those out). A clone, a hypothetical dict or `{}` is asked
 * afresh every time. model_oc reads the unit / model dicts, their flags and the state (codex hooks):
 * all unchanged within one epoch.
 */
function modelOcMemo(engine: EngineContext, state: State): (unit: Dict, model: Dict) => number {
  let epoch = -1;
  let owned: WeakMap<object, object> | null = null; // model -> its unit (the state's own dicts)
  let cache = new WeakMap<object, number>();
  return (unit, model) => {
    if (!isTrackedState(state) || model === null || typeof model !== 'object' || unit === null || typeof unit !== 'object') return modelOc(unit, model, engine, state);
    const e = stateEpoch(state);
    if (e !== epoch) {
      epoch = e;
      owned = null;
      cache = new WeakMap();
    }
    if (owned === null) {
      owned = new WeakMap();
      const units = (state as Dict).units as Dict;
      if (units !== null && typeof units === 'object') {
        for (const uid of Object.keys(units)) {
          const u = units[uid] as Dict | null;
          const ms: unknown = u !== null && typeof u === 'object' ? u.models : null;
          if (u === null || !Array.isArray(ms)) continue;
          for (const m of ms as unknown[]) if (m !== null && typeof m === 'object') owned.set(m, u);
        }
      }
    }
    if (owned.get(model) !== unit) return modelOc(unit, model, engine, state);
    const hit = cache.get(model);
    if (hit !== undefined) return hit;
    const oc = modelOc(unit, model, engine, state);
    cache.set(model, oc);
    return oc;
  };
}

/** Measurement over the engine's setup-placement and geometry kernels (bit-exact ports). */
export function engineMeasurement(engine: EngineContext, state: State): MeasurementPort {
  return {
    // = placement.modelOverlapsAnyWall, the terrain conversion reused per (tracked state, epoch).
    modelOverlapsAnyWall: (model, pos, rotation, keywords) => modelOverlapsAnyWallMemo(engine, state, model, pos, rotation, keywords),
    shapeWhollyInPolygon: (center, model, rotation, poly) => placement.shapeWhollyInPolygon(center, model, rotation, poly),
    modelOutsideBoard: (pos, model) => placement.modelOutsideBoard(pos, model),
    shapesOverlap: (posA, modelA, rotA, posB, modelB, rotB) =>
      shapesOverlapPx(makeShape(modelA as GeomModel), posA, rotA, makeShape(modelB as GeomModel), posB, rotB),
    checkUnitCoherency: (models) => placement.checkUnitCoherency(models),
    isInEngagementRangeShapeAware: () => notPorted('R (movement / terrain movement / engagement)', 'Measurement.is_in_engagement_range_shape_aware (EngagementDeps, checklist 2.2 / 2.7)'),
    modelToModelDistanceInches: () => notPorted('R (movement / terrain movement / engagement)', 'Measurement.model_to_model_distance_inches'),
  };
}

export function engineGameState(engine: EngineContext, state: State): GameStatePort {
  return {
    state,
    getActivePlayer: () => Math.trunc(Number(state.meta?.active_player ?? 1)),
    unitHasDeepStrike: (unitId) => setupQueries.unitHasDeepStrike(engine, state, unitId),
  };
}

/** missions/util isDict for a model: a non-null, non-array object (geomModel reads nothing from anything else). */
function isMissionsDict(v: unknown): v is Dict {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function sameItems(a: readonly unknown[] | null, b: readonly unknown[] | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

export function engineMissions(engine: EngineContext, state: State): MissionPort {
  // stateTerrainPieces converts every piece (px -> in) on each call; the objective queries ask
  // it per model. Memoized per terrain array (the board's terrain is never edited in place:
  // a change replaces state.board.terrain_features), so the pieces are the same values.
  let memoRaw: unknown = undefined;
  let memoPieces: ReturnType<typeof stateTerrainPieces> = [];
  const features = () => {
    const raw = (state.board as { terrain_features?: unknown } | undefined)?.terrain_features;
    if (raw === undefined || raw !== memoRaw) {
      memoRaw = raw;
      memoPieces = stateTerrainPieces(state);
    }
    return memoPieces;
  };
  // objectiveHostAreas11e per objective: the objective queries ask it once per model. It reads
  // only the features and the objective's id, position and source_pieces, which a hit re-checks.
  interface HostMemo { features: readonly TerrainPiece[]; id: unknown; x: number; y: number; sp: unknown[] | null; hosts: HostArea[] }
  const hostMemo = new WeakMap<object, HostMemo>();
  const hosts = (objective: Dict): HostArea[] => {
    const f = features();
    const p = objectivePosPx(objective);
    const id = objective.id;
    const raw = objective.source_pieces;
    const sp = Array.isArray(raw) ? raw : null;
    const hit = hostMemo.get(objective);
    if (hit !== undefined && hit.features === f && Object.is(hit.id, id) && Object.is(hit.x, p.x) && Object.is(hit.y, p.y) && sameItems(hit.sp, sp)) return hit.hosts;
    const out = objectiveHostAreas11e(objective, f);
    hostMemo.set(objective, { features: f, id, x: p.x, y: p.y, sp: sp === null ? null : sp.slice(), hosts: out });
    return out;
  };
  // Per model: its in-range / gap answers per objective (perf, exact). Both are pure functions of
  // the fields geomModel reads (position x / y, base_type, base_mm, base_dimensions' length and
  // width, rotation) and of the objective's host areas and marker centre. A hit re-checks every
  // model field (Object.is on the raw values the geometry converts) and is keyed by the host
  // array `hosts(objective)` returns, which hostMemo replaces whenever the features or the
  // objective's id / position / source_pieces change. Models whose position is not an {x, y}
  // object are not cached. Most models do not move between two AI decisions, so the answers
  // carry over (the reserves arrival asks every model x objective once per decision).
  interface ModelGeo { x: unknown; y: unknown; bt: unknown; mm: unknown; dl: unknown; dw: unknown; rot: unknown; inRange: Map<HostArea[], boolean>; gap: Map<HostArea[], number> }
  const MISSING = Symbol('missing');
  const own = (m: Dict, k: string): unknown => (Object.hasOwn(m, k) ? m[k] : MISSING);
  const geoMemo = new WeakMap<object, ModelGeo>();
  const geoOf = (model: Dict): ModelGeo | null => {
    if (!isMissionsDict(model)) return null;
    const pos = own(model, 'position');
    if (pos === null || typeof pos !== 'object' || !('x' in pos) || !('y' in pos)) return null;
    const x = (pos as Dict).x;
    const y = (pos as Dict).y;
    const bt = own(model, 'base_type');
    const mm = own(model, 'base_mm');
    const d = own(model, 'base_dimensions');
    const dims = (d === MISSING || d === null || d === undefined ? {} : d) as Dict;
    const dl = dims.length;
    const dw = dims.width;
    const rot = own(model, 'rotation');
    const hit = geoMemo.get(model);
    if (hit !== undefined && Object.is(hit.x, x) && Object.is(hit.y, y) && Object.is(hit.bt, bt) && Object.is(hit.mm, mm)
      && Object.is(hit.dl, dl) && Object.is(hit.dw, dw) && Object.is(hit.rot, rot)) return hit;
    const e: ModelGeo = { x, y, bt, mm, dl, dw, rot, inRange: new Map(), gap: new Map() };
    geoMemo.set(model, e);
    return e;
  };
  return {
    // = missions.modelInObjectiveRange(model, objective, features()) with the host areas hoisted per objective.
    modelInObjectiveRange: (model, objective) => {
      const h = hosts(objective);
      const g = geoOf(model);
      if (g === null) return modelInRangeOfHosts(model, objectivePosPx(objective), h);
      let v = g.inRange.get(h);
      if (v === undefined) {
        v = modelInRangeOfHosts(model, objectivePosPx(objective), h);
        g.inRange.set(h, v);
      }
      return v;
    },
    modelGapToObjectiveRangePx: (model, objective) => {
      const g = geoOf(model);
      if (g === null) return missionsModelGapPx(model, objective, features());
      const h = hosts(objective);
      let v = g.gap.get(h);
      if (v === undefined) {
        v = missionsModelGapPx(model, objective, features());
        g.gap.set(h, v);
      }
      return v;
    },
    modelWithinInchesOfObjective: (model, objective, inches) => modelWithinInchesOfObjective(model, objective, inches, features()),
    modelOc: modelOcMemo(engine, state),
    objectiveHostAreaPolygons: (objective) => objectiveHostAreas11e(objective, features()).map((a) => a.poly),
    modelEdgeToPointPx: (model, point) => modelEdgeToPointPx(model, point),
    isObjectiveSecured: (objId) => isObjectiveSecured(state, objId),
    getStickyObjectives: () => getStickyObjectives(state) as unknown as { [id: string]: Dict },
    getObjectiveIdsByDesignation: (designation) => objectiveIdsByDesignation(state, designation),
  };
}

function stubRules(): RulesPort {
  const o = 'O (LoS / targeting / RulesEngine)' as const;
  return {
    getEligibleTargets: () => notPorted(o, 'RulesEngine.get_eligible_targets'),
    checkTargetVisibility: () => notPorted(o, 'RulesEngine._check_target_visibility'),
    getUnitWeapons: () => notPorted(o, 'RulesEngine.get_unit_weapons'),
    getWeaponProfile: () => notPorted(o, 'RulesEngine.get_weapon_profile'),
    validateBlastTargeting: () => notPorted(o, 'RulesEngine.validate_blast_targeting'),
    buildSnapAssignments11e: () => notPorted(o, 'RulesEngine.build_snap_assignments_11e'),
    weaponProfileCanTarget: () => notPorted(o, 'RulesEngine.weapon_profile_can_target'),
    isOneShotWeapon: () => notPorted(o, 'RulesEngine.is_one_shot_weapon'),
    hasFiredOneShot: () => notPorted(o, 'RulesEngine.has_fired_one_shot'),
    isPistolWeapon: () => notPorted(o, 'RulesEngine.is_pistol_weapon'),
    isTorrentWeapon: () => notPorted(o, 'RulesEngine.is_torrent_weapon'),
    isMonsterOrVehicle: () => notPorted(o, 'RulesEngine.is_monster_or_vehicle'),
    weaponHasAbility: () => notPorted(o, 'AbilityRegistry.has_ability(from_weapon(...))'),
    getGrenadeEligibleTargets: () => notPorted(o, 'RulesEngine.get_grenade_eligible_targets'),
  };
}

const pxToIn = (v: Vec): { x: number; y: number } => ({ x: v.x / 40, y: v.y / 40 });

/** TerrainManager over the engine's terrain geometry and 13.09 visibility (bit-exact ports). */
export function engineTerrain(engine: EngineContext, state: State): TerrainPort {
  // TerrainManager.terrain_features with every field (category, heights, traits,
  // can_move_through): the rules' converter, not missions' objective-area one.
  const memo = createTargetingMemo();
  const features = () => terrainOf(state, memo);
  // Per context: each piece's px polygon bbox, from the polygon the penalty converts (polyToPx).
  const chargeBoxes = new WeakMap<object, PxBox>();
  // getTerrainAtPosition's px polygons (+ bounding boxes), per piece object (terrainOf keeps them stable).
  const pxPolys = new WeakMap<object, PxPoly>();
  const chargeBoxOf = (piece: TerrainPiece): PxBox => {
    let box = chargeBoxes.get(piece);
    if (box === undefined) chargeBoxes.set(piece, (box = pxBoxOf(polyToPx(piece.polygon ?? []))));
    return box;
  };
  const pxPolyOf = (piece: TerrainPiece): PxPoly => {
    let pp = pxPolys.get(piece);
    if (pp === undefined) {
      const poly = (piece.polygon ?? []).map((p) => ({ x: Math.fround(p.x * 40), y: Math.fround(p.y * 40) }));
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const v of poly) {
        if (v.x < minX) minX = v.x;
        if (v.x > maxX) maxX = v.x;
        if (v.y < minY) minY = v.y;
        if (v.y > maxY) maxY = v.y;
      }
      pxPolys.set(piece, (pp = { poly, minX, maxX, minY, maxY }));
    }
    return pp;
  };
  const r = 'R (movement / terrain movement / engagement)' as const;
  const groundFree = (): boolean => !godotDefect(engine, 'R13-GROUND'); // GODOT DEFECT R13-GROUND: priced as the engine does
  return {
    calculateMovementTerrainPenalty: (from, to, hasFly, keywords) => groundFree() ? 0.0 : movementTerrainPenalty(pxToIn(from), pxToIn(to), hasFly, keywords.map(String), features()),
    calculateChargeTerrainPenalty: (from, to, hasFly, keywords) => {
      // Perf (not in Godot): drop the pieces the path provably does not touch (eval/terrain-reject.ts),
      // tested on the same px points / polygons the penalty uses; result and logs unchanged.
      const fromIn = pxToIn(from);
      const toIn = pxToIn(to);
      const pieces = chargePenaltyCandidates(toPx(fromIn), toPx(toIn), features(), chargeBoxOf);
      return chargeTerrainPenalty(fromIn, toIn, hasFly, keywords.map(String), pieces, 11, undefined, groundFree());
    },
    getTerrainAtPosition: (pos) => {
      // Perf (not in Godot): each piece's px polygon once (the same fround(x * 40) points), and a point
      // outside its bounding box (inclusive) cannot be inside it; same pieces, same order, same answer.
      for (const piece of features()) {
        const pp = pxPolyOf(piece);
        if (pos.x < pp.minX || pos.x > pp.maxX || pos.y < pp.minY || pos.y > pp.maxY) continue;
        if (isPointInPolygonPx(pos, pp.poly)) return piece;
      }
      return null;
    },
    canUnitMoveThroughTerrain: (keywords, piece) => {
      const cm = (piece.can_move_through ?? {}) as { [k: string]: unknown };
      return keywords.some((k) => Object.prototype.hasOwnProperty.call(cm, String(k)) && !!cm[String(k)]);
    },
    getHeightInches: (piece) => legacyHeightInches(piece),
    terrainFeatures: () => features(),
    canMoveThrough11e: () => notPorted(r, 'TerrainManager.can_move_through_11e'),
    isModelHidden: (model, unit) => isModelHidden(model, unit, state, { memo, env: { ctx: engine, state } }),
    detectionRangeBaseInches: (unit) => detectionRangeBaseInches(unit),
  };
}

type PxPoly = { poly: Array<{ x: number; y: number }>; minX: number; maxX: number; minY: number; maxY: number };

/** StratagemManager over the engine's stratagem registry / validation. */
export function engineStratagems(engine: EngineContext, state: State): StratagemPort {
  return {
    ...engineStratagemsPorts(engine, state),
    findFactionStratagemByName: (player, name) => findFactionStratagemByName(engine, state, player, name),
  };
}

/** A window offer only codex code answers: ka'tah, a free rule choice, a datasheet ability, a codex-prefixed id. */
export function isCodexWindowOffer(o: Dict): boolean {
  const sid = String(o.stratagem_id ?? o.id ?? '');
  if (o.katah_id !== undefined || o.rule === true || o.is_ability === true) return true;
  return /^(cus11e_|ork11e_|sw11e_|sm11e_|faction_)/.test(sid);
}

function stubCodex(): CodexPort {
  const u = 'U (codex / faction & unit abilities)' as const;
  return {
    // FactionAbilityManager's Waaagh! queries: the engine ports (codex/orks/army-rules.ts, session Z1).
    waaaghMeleeBonusApplies: (unit) => orks.orkArmyRules.waaaghMeleeBonusApplies(unit),
    waaaghEffectsSummary: () => orks.orkArmyRules.waaaghEffectsSummary(),
    unitHasDetachmentChargeReroll: () => notPorted(u, 'FactionAbilityManager.unit_has_detachment_charge_reroll'),
    getUsedOncePerBattleAbilities: () => notPorted(u, 'UnitAbilityManager.get_used_once_per_battle_abilities'),
    formationsHint: (kind) => notPorted(u, `formations codex hook ${kind}`),
    // Window hooks: a codex-free window carries only core offers, for which every
    // Godot codex hook answers "no pick" / keeps the offer; a codex offer stops here.
    windowRulePick: (_p, windowId, offers) => {
      for (const o of offers) if (isCodexWindowOffer(o)) notPorted(u, `decide_window_stratagem codex rule / ka'tah pick (${windowId}: ${String(o.stratagem_id ?? '')})`);
      return {};
    },
    stripRuleOffers: (offers) => offers.slice(),
    codexForStrat: (strat) => (String(strat.id ?? '').startsWith('faction_') || isCodexWindowOffer(strat) ? notPorted(u, `AIDecisionMaker._codex_for_strat(${String(strat.id ?? '')})`) : null),
    abilityAiScore: (_p, sid) => notPorted(u, `codex ability offer ai_score (${sid})`),
  };
}

/** SecondaryMissionManager read queries over the engine's secondary deck state (src/missions/secondary). */
export function engineSecondaries(state: State): SecondaryPort {
  return {
    getActiveMissions: (player) => secondaryQ.getActiveMissions(state, player),
    getDeckSize: (player) => secondaryQ.getDeckSize(state, player),
    isInitialized: (player = 1) => secondaryQ.isInitialized(state, player),
    isFixedMode: (player) => secondaryQ.isFixedMode(state, player),
    // get_pending_secondary_scores (SecondaryMissionManager.gd:784): active cards with pending_score_vp > 0.
    getPendingSecondaryScores: (player) => {
      const out: Dict[] = [];
      for (const m of secondaryQ.playerSecondaryState(state, player).active as Dict[]) {
        const vp = Math.trunc(Number(m.pending_score_vp ?? 0));
        if (vp > 0) out.push({ mission_id: m.id, mission_name: m.name, vp, held: Boolean(m.score_held ?? false) });
      }
      return out;
    },
  };
}

export function stubSecondaries(): SecondaryPort {
  const m = 'missions (secondary deck)' as const;
  return {
    getActiveMissions: () => notPorted(m, 'SecondaryMissionManager.get_active_missions'),
    getDeckSize: () => notPorted(m, 'SecondaryMissionManager.get_deck_size'),
    isInitialized: () => notPorted(m, 'SecondaryMissionManager.is_initialized'),
  };
}

export interface AiContextOptions {
  mem: AiMemory;
  data: AiData;
  abilityEffects: AbilityEffectsTable;
  engine: EngineContext;
  /** The live state (GameState.state). The snapshot passed to decide() is a copy of it. */
  state: State;
  log?: AiLogger;
  debug?: AiLogger;
  /**
   * The loadout resolver (RulesEngine.get_unit_weapons). Given, the RulesEngine,
   * StratagemManager and 13.09 Hidden ports are the engine's (src/ports/engine-ports.ts);
   * without it they stay NotPortedError stubs.
   */
  loadout?: LoadoutContext;
  /** Replace any port (how sessions O/R/S/U plug their queries in). */
  ports?: Partial<Pick<AiContext, 'measurement' | 'gameState' | 'missions' | 'rules' | 'terrain' | 'stratagems' | 'codex' | 'secondaries'>>;
}

export function createAiContext(o: AiContextOptions): AiContext {
  const p = o.ports ?? {};
  let rules: RulesPort = p.rules ?? stubRules();
  let terrain: TerrainPort = p.terrain ?? engineTerrain(o.engine, o.state);
  const stratagems: StratagemPort = p.stratagems ?? engineStratagems(o.engine, o.state);
  if (o.loadout !== undefined) {
    const er = engineRules(o.engine, o.state, o.loadout);
    if (p.rules === undefined) rules = er;
    if (p.terrain === undefined) terrain = engineHiddenTerrain(terrain, er, o.state);
  }
  return {
    mem: o.mem,
    log: o.log ?? noLog,
    debug: o.debug ?? noLog,
    data: o.data,
    abilityEffects: o.abilityEffects,
    engine: o.engine,
    measurement: p.measurement ?? engineMeasurement(o.engine, o.state),
    gameState: p.gameState ?? engineGameState(o.engine, o.state),
    missions: p.missions ?? engineMissions(o.engine, o.state),
    rules,
    terrain,
    stratagems,
    codex: p.codex ?? stubCodex(),
    secondaries: p.secondaries ?? engineSecondaries(o.state),
  };
}

/** _debug_log_info / _plan_log style: print + DebugLogger.info. */
export function logBoth(c: AiContext, printed: string, debugged: string = printed): void {
  c.log(printed);
  c.debug(debugged);
}
