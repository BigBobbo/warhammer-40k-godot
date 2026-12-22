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

import type { EngineContext, State } from '@w40k/engine/core';
import { setupQueries, placement } from '@w40k/engine/phases/setup';
import { gapToObjectiveRangePx, makeShape, shapesOverlapPx, type GeomModel } from '@w40k/engine/geometry';
import {
  modelInObjectiveRange,
  modelWithinInchesOfObjective,
  modelOc,
  modelEdgeToPointPx,
  geomModel,
  geomObjective,
  objectiveHostAreas11e,
  objectiveIdsByDesignation,
  isObjectiveSecured,
  getStickyObjectives,
  stateTerrainPieces,
} from '@w40k/engine/missions';
import type { V } from '@w40k/engine/compat';
import type { LoadoutContext } from '@w40k/engine/weapons';
import { getUsedOncePerBattleAbilities } from '@w40k/engine/abilities';
import { codexHandles } from '@w40k/engine/stratagems';
import { codexHandlerFor } from './codex/stratagem-ai.ts';
import { CUSTODES_ABILITY_PREFIX, custodesAbilityAiScore } from './codex/custodes-katah.ts';
import { engineHiddenTerrain, engineRules, engineStratagems } from './ports/engine-ports.ts';
import type { AiData } from './data.ts';
import type { AbilityEffectsTable } from './eval/abilities.ts';
import type { AiLogger, AiMemory, Dict } from './memory.ts';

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

/** TerrainManager movement/charge/hidden queries — R (movement) and O (hidden / detection). */
export interface TerrainPort {
  calculateMovementTerrainPenalty(from: Vec, to: Vec, keywords: readonly unknown[], unit: Dict): number;
  calculateChargeTerrainPenalty(from: Vec, to: Vec, hasFly: boolean, keywords: readonly unknown[]): number;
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
  /** UnitAbilityManager.get_used_once_per_battle_abilities(unit_id): spent abilities, oldest first. */
  getUsedOncePerBattleAbilities(unitId: string): string[];
  /** FormationsPhase / detachment helpers the formations decider reaches through `load()` (Custodes / SM). */
  formationsHint(kind: string, ...args: unknown[]): unknown;
  /**
   * decide_window_stratagem's free codex rule choices after the ka'tah pick, in Godot's order:
   * OrkDetachments11e / CustodesDetachments / SWDetachments11e / SMDetachmentsA / B .ai_decide.
   * {} = no pick, else {pick, kind ("Ork rule choice", ...), step_prefix ("Rule choice" | "Codex rule choice")}.
   */
  windowRulePick(player: number, windowId: string, offers: readonly Dict[], ctx: Dict): Dict;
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
  isInitialized(): boolean;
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

const noLog: AiLogger = () => {};

/** Measurement over the engine's setup-placement and geometry kernels (bit-exact ports). */
export function engineMeasurement(engine: EngineContext, state: State): MeasurementPort {
  return {
    modelOverlapsAnyWall: (model, pos, rotation, keywords) => placement.modelOverlapsAnyWall(engine, state, model, pos, rotation, keywords),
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

export function engineMissions(engine: EngineContext, state: State): MissionPort {
  const features = () => stateTerrainPieces(state);
  return {
    modelInObjectiveRange: (model, objective) => modelInObjectiveRange(model, objective, features()),
    // Not missions.modelGapToObjectiveRangePx: that one returns inches * 40, an ulp off Godot's px on some inputs.
    modelGapToObjectiveRangePx: (model, objective) => gapToObjectiveRangePx(geomModel(model), geomObjective(objective), features(), 11),
    modelWithinInchesOfObjective: (model, objective, inches) => modelWithinInchesOfObjective(model, objective, inches, features()),
    modelOc: (unit, model) => modelOc(unit, model, engine, state),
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

function stubTerrain(): TerrainPort {
  const r = 'R (movement / terrain movement / engagement)' as const;
  const o = 'O (LoS / targeting / RulesEngine)' as const;
  return {
    calculateMovementTerrainPenalty: () => notPorted(r, 'TerrainManager.calculate_movement_terrain_penalty'),
    calculateChargeTerrainPenalty: () => notPorted(r, 'TerrainManager.calculate_charge_terrain_penalty'),
    canMoveThrough11e: () => notPorted(r, 'TerrainManager.can_move_through_11e'),
    isModelHidden: () => notPorted(o, 'TerrainManager.is_model_hidden'),
    detectionRangeBaseInches: () => notPorted(o, 'TerrainManager.detection_range_base_inches'),
  };
}

function stubStratagems(): StratagemPort {
  const s = 'S (stratagems)' as const;
  return {
    getPlayerCp: () => notPorted(s, 'StratagemManager.get_player_cp'),
    canUseStratagem: () => notPorted(s, 'StratagemManager.can_use_stratagem'),
    getStratagem: () => notPorted(s, 'StratagemManager.get_stratagem'),
    getImplementedFactionStratagemsForPlayer: () => notPorted(s, 'StratagemManager.get_implemented_faction_stratagems_for_player'),
    getGrenadeEligibleUnits: () => notPorted(s, 'StratagemManager.get_grenade_eligible_units'),
    stratagemCpCost: () => notPorted(s, 'StratagemManager.stratagems[id].cp_cost'),
  };
}

/** A free codex rule-choice offer (ai_decide of the Ork / Custodes / SW / SM detachment modules). */
export function isCodexRuleOffer(o: Dict): boolean {
  return o.rule === true || /^(ork11e_rule_|cus11e_rule_|sw11e_rule_|sm11e_rule_)/.test(String(o.stratagem_id ?? ''));
}

function stubCodex(): CodexPort {
  const u = 'U (codex / faction & unit abilities)' as const;
  return {
    waaaghMeleeBonusApplies: () => notPorted(u, 'FactionAbilityManager.waaagh_melee_bonus_applies'),
    waaaghEffectsSummary: () => notPorted(u, 'FactionAbilityManager.waaagh_effects_summary'),
    unitHasDetachmentChargeReroll: () => notPorted(u, 'FactionAbilityManager.unit_has_detachment_charge_reroll'),
    getUsedOncePerBattleAbilities: () => notPorted(u, 'UnitAbilityManager.get_used_once_per_battle_abilities'),
    formationsHint: (kind) => notPorted(u, `formations codex hook ${kind}`),
    // Window hooks: a codex-free window carries only core offers, for which every
    // Godot codex hook answers "no pick" / keeps the offer; a codex offer stops here.
    windowRulePick: (_p, windowId, offers) => {
      for (const o of offers) if (isCodexRuleOffer(o)) notPorted(u, `decide_window_stratagem codex rule choice ai_decide (${windowId}: ${String(o.stratagem_id ?? '')})`);
      return {};
    },
    codexForStrat: (strat) => notPorted(u, `AIDecisionMaker._codex_for_strat(${String(strat.id ?? '')}) without an engine context`),
    abilityAiScore: (_p, sid) => notPorted(u, `codex ability offer ai_score (${sid})`),
  };
}

function stubSecondaries(): SecondaryPort {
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
  let terrain: TerrainPort = p.terrain ?? stubTerrain();
  let stratagems: StratagemPort = p.stratagems ?? stubStratagems();
  if (o.loadout !== undefined) {
    const er = engineRules(o.engine, o.state, o.loadout);
    if (p.rules === undefined) rules = er;
    if (p.terrain === undefined) terrain = engineHiddenTerrain(terrain, er, o.state);
    if (p.stratagems === undefined) stratagems = engineStratagems(o.engine, o.state);
  }
  // UnitAbilityManager state lives in the engine state (src/abilities/unit.ts).
  // _codex_for_strat: a row a codex dispatcher owns (engine codexHandles) needs that codex's AI
  // handler (ai_kind / ai_score: Z sessions), not ported yet; a core row has none.
  const codex: CodexPort = p.codex ?? {
    ...stubCodex(),
    getUsedOncePerBattleAbilities: (unitId) => getUsedOncePerBattleAbilities(o.state, unitId),
    // decide_window_stratagem's ability offers: CustodesAbilities when it handles the id, else
    // OrkAbilities11e; SW / SM ability modules override when they handle it.
    abilityAiScore: (_p, sid, tid) => {
      if (/^(sw11e_ab_|sm11e_ab_)/.test(sid) || sid.startsWith('sm11e_abc_')) notPorted('U (codex / faction & unit abilities)', `SW / SM ability offer ai_score (${sid})`);
      if (sid.startsWith(CUSTODES_ABILITY_PREFIX)) return custodesAbilityAiScore(o.state, sid, tid);
      return notPorted('U (codex / faction & unit abilities)', `OrkAbilities11e.ai_score (${sid})`);
    },
    codexForStrat: (strat) => (codexHandles(o.engine, o.state, strat) ? codexHandlerFor(ctxRef, strat) ?? notPorted('U (codex / faction & unit abilities)', `AIDecisionMaker._codex_for_strat(${String(strat.id ?? '')}): a codex row with no dispatcher`) : null),
  };
  const ctxRef: AiContext = {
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
    codex,
    secondaries: p.secondaries ?? stubSecondaries(),
  };
  return ctxRef;
}

/** _debug_log_info / _plan_log style: print + DebugLogger.info. */
export function logBoth(c: AiContext, printed: string, debugged: string = printed): void {
  c.log(printed);
  c.debug(debugged);
}
