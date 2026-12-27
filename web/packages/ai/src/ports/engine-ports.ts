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
import { checkTargetVisibility, getEligibleShooterModels, getEligibleTargets, validateBlastTargeting, isModelHidden, detectionRangeBaseInches } from '@w40k/engine/targeting';
import * as W from '@w40k/engine/weapons';
import type { LoadoutContext } from '@w40k/engine/weapons';
import { hasEffectAdvanceAndShoot } from '@w40k/engine/effects';
import { getGrenadeEligibleTargets } from '@w40k/engine/rules/grenade-targets';
import {
  canUseStratagem,
  getStratagem,
  getImplementedFactionStratagemsForPlayer,
  grenadeEligibleUnits,
  playerCp,
  registry,
  stratagemEnemyTargets,
} from '@w40k/engine/stratagems';
import { godotDefect } from '@w40k/engine/engine';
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
    eligibleShooterModels: (shooterId, weaponId, targetId, board) => getEligibleShooterModels(shooterId, weaponId, targetId, board, t).eligible.map(String),
    // GODOT DEFECT AI1-ADVANCED-ASSAULT: the engine's own 10.05 rule (validate/shoot.ts validate_shoot), for the AI's fixed filter.
    advanceForbidsWeapon: (unitId, weaponId, board) => {
      const u = ((board.units ?? {}) as Dict)[unitId] as Dict | undefined;
      if (u === undefined || !(u.flags as Dict | undefined)?.advanced) return false;
      return !W.isAssaultWeapon(weaponId, board, tables) && !hasEffectAdvanceAndShoot(u as never, t.env);
    },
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
    // GODOT DEFECT AI1-1 (copied; fix plan .llm/defect-fix-plan.md): Godot's list compares model centres only (no LoS, no
    // bases, engaged targets kept). Fixed: the EXPLOSIVES stratagem's own target list (15.05: unengaged, within 8" of
    // and visible to a model of the thrower; StratagemManager.get_stratagem_enemy_targets 'explosives').
    getGrenadeEligibleTargets: (actorUnitId, board) => godotDefect(engine, 'AI1-1')
      ? getGrenadeEligibleTargets(actorUnitId, board) as unknown as Dict[]
      : explosivesTargets(engine, board as State, actorUnitId),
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

/**
 * AI1-1 fixed: the grenade targets as RulesEngine.get_grenade_eligible_targets returns them ({unit_id, unit_name,
 * model_count}, board order), but from the EXPLOSIVES stratagem's own target list on `board`.
 */
function explosivesTargets(engine: EngineContext, board: State, actorUnitId: string): Dict[] {
  const units = (board.units ?? {}) as Dict;
  return stratagemEnemyTargets(engine, board, 'explosives', actorUnitId).map((tid) => {
    const t = (units[tid] ?? {}) as Dict;
    const meta = (t.meta ?? {}) as Dict;
    const name = Object.hasOwn(meta, 'display_name') ? meta.display_name : Object.hasOwn(meta, 'name') ? meta.name : tid;
    const alive = ((t.models ?? []) as Dict[]).filter((m) => m.alive === undefined || m.alive === null || Boolean(m.alive)).length;
    return { unit_id: tid, unit_name: name, model_count: alive };
  });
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
