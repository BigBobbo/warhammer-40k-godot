// Narrow dependency interfaces the injected rules modules (effects, modifier
// stack, attack sequence/gather, thresholds, attack keywords) take instead of
// importing weapons / units / engagement directly, so the phases can call them
// through ctx and tests can answer from Godot-recorded deps.
// Every member names the Godot function it stands for. defaultRulesDeps
// (./default-deps.ts) wires WeaponDeps / UnitDeps to the real ports; the
// EngagementDeps geometry queries arrive with checklist items 2.2 / 2.7.

type Dict = { [key: string]: any };

/** RulesEngine weapon look-ups and keyword predicates (session H: src/weapons/*). */
export interface WeaponDeps {
  /** RulesEngine.get_weapon_profile(weapon_id, board) ({} when unresolved). */
  getWeaponProfile(weaponId: string, board: Dict): Dict;
  /** AbilityRegistry.from_weapon(profile): structured ability entries ({id, …}). */
  fromWeapon(profile: Dict): Dict[];
  /** RulesEngine.has_lethal_hits(weapon_id, board) */
  hasLethalHits(weaponId: string, board: Dict): boolean;
  /** RulesEngine.has_sustained_hits(weapon_id, board) */
  hasSustainedHits(weaponId: string, board: Dict): boolean;
  /** RulesEngine.get_anti_keyword_data(weapon_id, board): [{keyword, threshold} | {negated: [...], threshold}] */
  getAntiKeywordData(weaponId: string, board: Dict): Dict[];
  /** RulesEngine.get_unit_weapons(unit_id, board): model id -> weapon ids */
  getUnitWeapons(unitId: string, board: Dict): { [modelId: string]: string[] };
}

/** Unit predicates (session H: src/rules/unit-abilities.ts, keywords, attached). */
export interface UnitDeps {
  /** UnitAbilities.unit_has(unit, ability) (datasheet ability or the effect flag that grants it). */
  unitHas(unit: Dict, ability: string): boolean;
  /** RulesEngine.unit_has_keyword(unit, keyword) */
  unitHasKeyword(unit: Dict, keyword: string): boolean;
  /**
   * CharacterAttachmentManager.attached_unit_keywords(unit_id): the Attached
   * unit's keyword union. Godot only consults it when the autoload node exists
   * (RulesEngine.gd:11007); return null to model "no node". Godot's manager
   * reads the live GameState; the port passes the board it is evaluating.
   */
  attachedUnitKeywords(unitId: string, board: Dict): unknown[] | null;
  /** RulesEngine.resolve_bearer_model(actor_unit, bearer_id, board) ({} if none). */
  resolveBearerModel(actorUnit: Dict, bearerId: string, board: Dict): Dict;
}

/** Engagement and range queries (item 2.2 targeting / 2.7 charge). */
export interface EngagementDeps {
  /** RulesEngine.check_units_in_engagement_range(unit1, unit2, board) */
  checkUnitsInEngagementRange(unit1: Dict, unit2: Dict, board: Dict): boolean;
  /** RulesEngine.is_unit_engaged(unit_id, board) */
  isUnitEngaged(unitId: string, board: Dict): boolean;
  /** RulesEngine.is_unit_unengaged(unit_id, board) */
  isUnitUnengaged(unitId: string, board: Dict): boolean;
  /** RulesEngine.is_target_within_range_inches(actor_unit, target_unit, inches) */
  isTargetWithinRangeInches(actorUnit: Dict, targetUnit: Dict, inches: number): boolean;
  /** RulesEngine._has_los_to_target_unit(actor_unit_id, target_unit_id, board) */
  hasLosToTargetUnit(actorUnitId: string, targetUnitId: string, board: Dict): boolean;
}
