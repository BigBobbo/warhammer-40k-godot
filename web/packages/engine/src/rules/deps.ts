// Narrow interfaces to rules modules other sessions port in checklist 2.1/2.2
// (session H: weapons/AbilityRegistry, catalog, keywords, unit-abilities,
// attached; targeting/engagement: item 2.2). The modules in this branch
// (effects, modifier stack, attack sequence/gather, thresholds) take these as
// injected functions instead of importing modules that do not exist here yet.
// Every member names the Godot function it stands for; at merge each one is
// wired to the real port (`RulesDeps` built once per context).

import { str } from '../compat/format.ts';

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
   * (RulesEngine.gd:11007); return null to model "no node".
   */
  attachedUnitKeywords(unitId: string): unknown[] | null;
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

/** AbilityRegistry.has_ability: is there an entry with this id? (4 lines; duplicated here on purpose.) */
export function hasAbility(abilities: readonly unknown[], id: string): boolean {
  for (const entry of abilities) {
    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
      const v = Object.hasOwn(entry, 'id') ? (entry as Dict).id : '';
      if (str(v) === id) return true;
    }
  }
  return false;
}
