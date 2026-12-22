// Engine-backed AiContext ports for the shooting AI (session AI1, Phase 4.1):
// RulesEngine targeting / weapon / snap-shooting queries, the 13.09 Hidden
// queries of TerrainManager, and StratagemManager. Each method is a call into
// the engine's query API for the Godot method named in RulesPort /
// TerrainPort / StratagemPort (src/context.ts); no rule is re-implemented here.
//
// Godot calls RulesEngine on the AI's snapshot (a copy of GameState.state);
// StratagemManager reads the live state. Both are the same values here: the
// AI's snapshot is a clone of `state`.

import type { EngineContext, State } from '@w40k/engine/core';
import { createAttackEnv, buildSnapAssignments11e, type AttackEnv } from '@w40k/engine/attack';
import { checkTargetVisibility, getEligibleTargets, validateBlastTargeting, isModelHidden, detectionRangeBaseInches } from '@w40k/engine/targeting';
import * as W from '@w40k/engine/weapons';
import type { LoadoutContext } from '@w40k/engine/weapons';
import { getGrenadeEligibleTargets } from '@w40k/engine/rules/grenade-targets';
import {
  canUseStratagem,
  getStratagem,
  getImplementedFactionStratagemsForPlayer,
  grenadeEligibleUnits,
  playerCp,
  registry,
} from '@w40k/engine/stratagems';
import type { RulesPort, StratagemPort, TerrainPort } from '../context.ts';
import type { Dict } from '../gd.ts';

/** RulesPort over the engine (one AttackEnv per context: codex hooks from `engine`, loadout resolver `loadout`). */
export function engineRules(engine: EngineContext, state: State, loadout: LoadoutContext): RulesPort & { env: AttackEnv } {
  const env = createAttackEnv(engine, state, loadout);
  const t = env.targeting;
  const tables = env.tables;
  return {
    env,
    getEligibleTargets: (unitId, board) => getEligibleTargets(unitId, board, t) as unknown as Dict,
    checkTargetVisibility: (shooterId, targetId, weaponId, board) => checkTargetVisibility(shooterId, targetId, weaponId, board, t) as unknown as Dict,
    getUnitWeapons: (unitId, board) => W.getUnitWeapons(unitId, board, loadout),
    getWeaponProfile: (weaponId, board) => W.getWeaponProfile(weaponId, board, tables) as Dict,
    validateBlastTargeting: (unitId, targetId, weaponId, board) => validateBlastTargeting(unitId, targetId, weaponId, board, t) as unknown as Dict,
    buildSnapAssignments11e: (shooterId, targetId, board) => buildSnapAssignments11e(env, shooterId, targetId, board),
    weaponProfileCanTarget: (weaponId, targetUnit, board) => W.weaponProfileCanTarget(weaponId, targetUnit, board, tables),
    isOneShotWeapon: (weaponId, board) => W.isOneShotWeapon(weaponId, board, tables),
    hasFiredOneShot: (unit, modelId, weaponId) => W.hasFiredOneShot(unit, modelId, weaponId),
    isPistolWeapon: (weaponId, board) => W.isPistolWeapon(weaponId, board, tables),
    isTorrentWeapon: (weaponId, board) => W.isTorrentWeapon(weaponId, board, tables),
    isMonsterOrVehicle: (unit) => W.isMonsterOrVehicle(unit),
    weaponHasAbility: (weaponId, board, abilityId) => W.hasAbility(W.fromWeapon(W.getWeaponProfile(weaponId, board, tables) as Dict), abilityId),
    getGrenadeEligibleTargets: (actorUnitId, board) => getGrenadeEligibleTargets(actorUnitId, board) as unknown as Dict[],
  };
}

/** TerrainPort with the 13.09 Hidden queries from the engine (session O's visibility port); the rest from `base`. */
export function engineHiddenTerrain(base: TerrainPort, rules: { env: AttackEnv }, state: State): TerrainPort {
  const vis = { memo: rules.env.targeting.memo, env: rules.env.targeting.env, log: rules.env.targeting.log };
  return {
    ...base,
    isModelHidden: (model, unit) => isModelHidden(model, unit, state, vis),
    detectionRangeBaseInches: (unit) => detectionRangeBaseInches(unit),
  };
}

/** StratagemPort over src/stratagems (the live state). */
export function engineStratagems(engine: EngineContext, state: State): StratagemPort {
  return {
    getPlayerCp: (player) => playerCp(state, player),
    canUseStratagem: (player, stratagemId, unitId = '') => canUseStratagem(engine, state, player, stratagemId, unitId) as unknown as Dict,
    getStratagem: (stratagemId) => getStratagem(engine, state, stratagemId),
    getImplementedFactionStratagemsForPlayer: (player) => getImplementedFactionStratagemsForPlayer(engine, state, player),
    getGrenadeEligibleUnits: (player) => grenadeEligibleUnits(engine, state, player),
    stratagemCpCost: (stratagemId, defaultCp) => {
      const strats = registry(engine, state).stratagems as Dict;
      if (!Object.hasOwn(strats, stratagemId)) return defaultCp;
      const v = (strats[stratagemId] as Dict).cp_cost;
      return v === undefined ? defaultCp : Math.trunc(Number(v));
    },
  };
}
