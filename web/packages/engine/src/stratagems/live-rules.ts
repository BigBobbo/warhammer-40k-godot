// The real ctx.stratagemRules (src/stratagems/deps.ts) built from the ported
// items: 2.2 targeting / engagement (src/rules/engagement.ts), 2.1 weapons +
// loadout resolver, 2.6 attack (snap targets, overwatch), 2.4 damage (mortal
// wounds, explosives, crushing impact), 2.3 missions. Godot answered these
// from RulesEngine / TerrainManager / MissionManager; the stratagem layer
// took them injected while those items were unported.
//
// Needs a LoadoutContext (resolver + legacy weapon tables): get_unit_weapons
// and get_weapon_profile read it. Pass ctx.data.loadout.

import type { EngineContext } from '../engine/context.ts';
import type { LoadoutContext } from '../data/loadout/stamping.ts';
import { getUnitWeapons } from '../data/loadout/stamping.ts';
import { boardTargetingMemo } from '../rules/targeting-memo-cache.ts';
import { getWeaponProfile } from '../weapons/catalog.ts';
import { checkUnitsInEngagementRange, isTargetWithinRangeInches, isUnitEngaged } from '../rules/engagement.ts';
import { createAttackEnv } from '../attack/env.ts';
import { resolveOverwatchShooting, snapShootingTargets11e } from '../attack/overwatch.ts';
import { applyMortalWounds, resolveCrushingImpact11e, resolveExplosives11e, resolveKrunchinDescent } from '../damage/mortal-wounds.ts';
import { modelVisible11e } from '../geometry/terrain.ts';
import { geomModel, terrainFeatures } from '../phases/setup/placement.ts';
import type { GodotRng } from '../rng/pcg32.ts';
import type { DamageResult, SnapTarget, StratagemRng, StratagemRules } from './deps.ts';
import type { DiceRng } from '../rules/dice.ts';
import { unported } from '../phases/unported.ts';

type Dict = { [key: string]: any };

/** A GodotRng as both the stratagem layer's RNGService shape (roll_d6) and the rules' DiceRng. */
export type LiveRng = GodotRng & StratagemRng;

export function liveRng(rng: GodotRng): LiveRng {
  const r = rng as LiveRng;
  r.roll_d6 = (count: number): number[] => rng.rollD6(count);
  return r;
}

/** ctx.data.loadout, required by the weapon queries. */
export function loadoutOf(ctx: EngineContext): LoadoutContext {
  const l = ctx.data.loadout as LoadoutContext | undefined;
  if (l === undefined || l === null) throw new Error('ctx.data.loadout (LoadoutContext: resolver + legacy weapon tables) is not loaded');
  return l;
}

/**
 * StratagemRules backed by the ported modules. The board each query receives
 * is what Godot passed (the live state, or a snapshot of it); codex hooks read
 * it as the live state.
 */
export function liveStratagemRules(ctx: EngineContext): StratagemRules {
  const attackEnv = (board: Dict) => createAttackEnv(ctx, board, loadoutOf(ctx), { memo: boardTargetingMemo(board) });
  const hook = (board: Dict) => ({ ctx, state: board });
  return {
    is_unit_engaged: (unitId: string, board: Dict): boolean => isUnitEngaged(unitId, board),
    check_units_in_engagement_range: (u1: Dict, u2: Dict, board: Dict): boolean => checkUnitsInEngagementRange(u1, u2, board),
    is_target_within_range_inches: (a: Dict, t: Dict, inches: number): boolean => isTargetWithinRangeInches(a, t, inches),
    snap_shooting_targets_11e: (shooterUnitId: string, board: Dict, ptsCache?: Map<string, unknown>): SnapTarget[] =>
      snapShootingTargets11e(attackEnv(board), shooterUnitId, board, ptsCache as Parameters<typeof snapShootingTargets11e>[3]) as SnapTarget[],
    unit_has_ranged_weapon_11e(unitId: string, board: Dict): boolean {
      // StratagemManager.fire_overwatch_shooter_reason_11e's weapon loop.
      const loadout = loadoutOf(ctx);
      const byBearer = getUnitWeapons(unitId, board, loadout);
      for (const bearer of Object.keys(byBearer)) {
        for (const wid of byBearer[bearer] ?? []) {
          if (String(getWeaponProfile(String(wid), board, { legacy: loadout.legacy }).type ?? '').toLowerCase() !== 'melee') return true;
        }
      }
      return false;
    },
    model_visible_11e: (observer: Dict, target: Dict, board: Dict): boolean => modelVisible11e(geomModel(observer), geomModel(target), terrainFeatures(board)),
    make_rng: (): StratagemRng => liveRng(ctx.seeds.make()),
    apply_mortal_wounds: (targetUnitId: string, mw: number, board: Dict, rng: StratagemRng): DamageResult =>
      applyMortalWounds(hook(board), targetUnitId, mw, board, rng as unknown as DiceRng) as unknown as DamageResult,
    resolve_explosives_11e: (enemyUnitId: string, board: Dict, rng: StratagemRng): DamageResult => resolveExplosives11e(hook(board), enemyUnitId, board, rng as unknown as DiceRng) as DamageResult,
    resolve_crushing_impact_11e: (unitId: string, enemyUnitId: string, board: Dict, rng: StratagemRng): DamageResult =>
      resolveCrushingImpact11e(hook(board), unitId, enemyUnitId, board, rng as unknown as DiceRng) as DamageResult,
    resolve_krunchin_descent: (unitId: string, enemyUnitId: string, board: Dict, rng: StratagemRng, threshold: number): DamageResult =>
      resolveKrunchinDescent(hook(board), unitId, enemyUnitId, board, rng as unknown as DiceRng, threshold) as DamageResult,
    resolve_overwatch_shooting: (shooterUnitId: string, targetUnitId: string, board: Dict, rng: StratagemRng): DamageResult =>
      resolveOverwatchShooting(attackEnv(board), shooterUnitId, targetUnitId, board, rng as unknown as DiceRng) as DamageResult,
    find_nearest_controlled_objective: (unitId: string): string => unported('2.10 missions (Y1)', 'MissionManager.find_nearest_controlled_objective', unitId),
    lock_objective_via_stratagem: (objectiveId: string): boolean => unported('2.10 missions (Y1)', 'MissionManager.lock_objective_via_stratagem', objectiveId),
  };
}
