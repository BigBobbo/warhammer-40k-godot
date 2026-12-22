// The real implementations behind the injected rules interfaces (./deps.ts).
// defaultRulesDeps wires WeaponDeps / UnitDeps to the ported Godot functions
// (src/weapons/{catalog,ability-registry,keywords}.ts, ./unit-abilities.ts,
// ./attached.ts, ./model-stats.ts), so phases build one `RulesDeps` per context
// and pass it to thresholds / modifier stack / attack gather. Tests that replay
// Godot-recorded deps pass their own objects instead.
//
// EngagementDeps (engagement range, LoS, "within X inches") needs the geometry
// ports of checklist items 2.2 (targeting / LoS) and 2.7 (charge / engagement):
// until they land, NOT_PORTED_ENGAGEMENT throws `not ported: <godot fn>` so a
// caller can never silently get a default answer. Pass the real ones as the
// second argument once they exist.

import { fromWeapon } from '../weapons/ability-registry.ts';
import { getUnitWeapons, getWeaponProfile } from '../weapons/catalog.ts';
import type { LoadoutContext, WeaponTables } from '../weapons/catalog.ts';
import { getAntiKeywordData, hasLethalHits, hasSustainedHits, unitHasKeyword } from '../weapons/keywords.ts';
import { attachedUnitKeywords } from './attached.ts';
import { resolveBearerModel } from './model-stats.ts';
import { unitHas } from './unit-abilities.ts';
import type { EngagementDeps, UnitDeps, WeaponDeps } from './deps.ts';

type Dict = { [key: string]: any };

/** Everything the injected rules modules may ask for. */
export interface RulesDeps extends WeaponDeps, UnitDeps, EngagementDeps {}

function notPorted(godotFn: string): never {
  throw new Error(`not ported: ${godotFn} (engagement / LoS geometry, checklist 2.2 / 2.7)`);
}

/** EngagementDeps placeholder: every member throws `not ported: <godot fn>`. */
export const NOT_PORTED_ENGAGEMENT: EngagementDeps = Object.freeze({
  checkUnitsInEngagementRange: (): boolean => notPorted('RulesEngine.check_units_in_engagement_range'),
  isUnitEngaged: (): boolean => notPorted('RulesEngine.is_unit_engaged'),
  isUnitUnengaged: (): boolean => notPorted('RulesEngine.is_unit_unengaged'),
  isTargetWithinRangeInches: (): boolean => notPorted('RulesEngine.is_target_within_range_inches'),
  hasLosToTargetUnit: (): boolean => notPorted('RulesEngine._has_los_to_target_unit'),
});

const hasResolver = (t: WeaponTables | LoadoutContext): t is LoadoutContext => 'resolver' in t && t.resolver !== undefined;

/**
 * WeaponDeps / UnitDeps backed by the ported Godot functions. `tables` is what
 * get_weapon_profile reads besides the board (Godot's legacy WEAPON_PROFILES);
 * a LoadoutContext (tables + LoadoutResolver) is needed only for
 * getUnitWeapons, which throws without one.
 */
export function defaultRulesDeps(tables: WeaponTables | LoadoutContext = {}, engagement: EngagementDeps = NOT_PORTED_ENGAGEMENT): RulesDeps {
  return {
    // WeaponDeps
    getWeaponProfile: (weaponId: string, board: Dict): Dict => getWeaponProfile(weaponId, board, tables),
    fromWeapon: (profile: Dict): Dict[] => fromWeapon(profile),
    hasLethalHits: (weaponId: string, board: Dict): boolean => hasLethalHits(weaponId, board, {}, tables),
    hasSustainedHits: (weaponId: string, board: Dict): boolean => hasSustainedHits(weaponId, board, {}, tables),
    getAntiKeywordData: (weaponId: string, board: Dict): Dict[] => getAntiKeywordData(weaponId, board, tables),
    getUnitWeapons: (unitId: string, board: Dict): { [modelId: string]: string[] } => {
      if (!hasResolver(tables)) throw new Error('defaultRulesDeps: getUnitWeapons (RulesEngine.get_unit_weapons) needs a LoadoutContext with a resolver');
      return getUnitWeapons(unitId, board, tables);
    },
    // UnitDeps
    unitHas: (unit: Dict, ability: string): boolean => unitHas(unit, ability),
    unitHasKeyword: (unit: Dict, keyword: string): boolean => unitHasKeyword(unit, keyword),
    // The live game always has the CharacterAttachmentManager node, so never null here.
    attachedUnitKeywords: (unitId: string, board: Dict): unknown[] => attachedUnitKeywords(unitId, board),
    resolveBearerModel: (actorUnit: Dict, bearerId: string, board: Dict): Dict => resolveBearerModel(actorUnit, bearerId, board),
    // EngagementDeps
    checkUnitsInEngagementRange: (u1: Dict, u2: Dict, board: Dict): boolean => engagement.checkUnitsInEngagementRange(u1, u2, board),
    isUnitEngaged: (unitId: string, board: Dict): boolean => engagement.isUnitEngaged(unitId, board),
    isUnitUnengaged: (unitId: string, board: Dict): boolean => engagement.isUnitUnengaged(unitId, board),
    isTargetWithinRangeInches: (a: Dict, t: Dict, inches: number): boolean => engagement.isTargetWithinRangeInches(a, t, inches),
    hasLosToTargetUnit: (a: string, t: string, board: Dict): boolean => engagement.hasLosToTargetUnit(a, t, board),
  };
}
