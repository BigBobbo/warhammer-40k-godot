// Wiring for targeting (checklist 2.2): the real EngagementDeps (src/rules/deps.ts)
// and a TargetingDeps built from injected WeaponDeps / UnitDeps.
// (Session N's defaultRulesDeps() wires WeaponDeps / UnitDeps to the weapon and
// unit modules; EngagementDeps comes from here.)

import type { HookEnv } from '../codex/hooks.ts';
import type { WeaponTables } from '../weapons/catalog.ts';
import type { Dict } from '../effects/variant.ts';
import type { EngagementDeps, UnitDeps, WeaponDeps } from './deps.ts';
import { checkUnitsInEngagementRange, isTargetWithinRangeInches, isUnitEngaged, isUnitUnengaged } from './engagement.ts';
import type { RulesLog } from './engagement.ts';
import { createTargetingMemo, hasLosToTargetUnit } from './visibility.ts';
import type { TargetingMemo, VisibilityDeps } from './visibility.ts';
import type { TargetingDeps } from './targeting.ts';

/** The real EngagementDeps (barricade-aware ER, hidden-gated unit LoS). */
export function engagementDeps(vis: VisibilityDeps): EngagementDeps {
  return {
    checkUnitsInEngagementRange: (u1: Dict, u2: Dict, board: Dict) => checkUnitsInEngagementRange(u1, u2, board, vis.log),
    isUnitEngaged: (id: string, board: Dict) => isUnitEngaged(id, board),
    isUnitUnengaged: (id: string, board: Dict) => isUnitUnengaged(id, board),
    isTargetWithinRangeInches: (a: Dict, t: Dict, inches: number) => isTargetWithinRangeInches(a, t, inches),
    hasLosToTargetUnit: (a: string, t: string, board: Dict) => hasLosToTargetUnit(a, t, board, vis),
  };
}

export interface TargetingDepsInput {
  weapons: WeaponDeps;
  units: UnitDeps;
  /** The tables `weapons.getWeaponProfile` reads (legacy WEAPON_PROFILES), for the src/weapons predicates. */
  tables: WeaponTables;
  /** Codex hooks + live state; omitted = codex-free. */
  env?: HookEnv;
  memo?: TargetingMemo;
  log?: RulesLog;
}

export function createTargetingDeps(input: TargetingDepsInput): TargetingDeps {
  const vis: VisibilityDeps = { memo: input.memo ?? createTargetingMemo(), env: input.env, log: input.log };
  return {
    getWeaponProfile: input.weapons.getWeaponProfile,
    fromWeapon: input.weapons.fromWeapon,
    hasLethalHits: input.weapons.hasLethalHits,
    hasSustainedHits: input.weapons.hasSustainedHits,
    getAntiKeywordData: input.weapons.getAntiKeywordData,
    getUnitWeapons: input.weapons.getUnitWeapons,
    unitHas: input.units.unitHas,
    unitHasKeyword: input.units.unitHasKeyword,
    attachedUnitKeywords: input.units.attachedUnitKeywords,
    resolveBearerModel: input.units.resolveBearerModel,
    ...engagementDeps(vis),
    tables: input.tables,
    memo: vis.memo,
    env: vis.env,
    log: vis.log,
  };
}
