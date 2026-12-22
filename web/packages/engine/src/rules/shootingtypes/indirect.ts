// 10.07 INDIRECT SHOOTING — ELIGIBLE IF: unengaged, did not advance, has
// [INDIRECT FIRE] weapons. WHILE: [INDIRECT FIRE] weapons may target
// non-visible units; per attack the target has the benefit of cover, hit rolls
// cannot be re-rolled, and unmodified 1-5 fails (1-3 if the unit remained
// stationary AND the target is visible to a friendly spotter unit).
// Port of IndirectShooting.gd.

import { get, truthy, vInt } from '../../effects/variant.ts';
import type { Dict } from '../../effects/variant.ts';
import { BASE_TYPE, advanced, baseHitConsequences, cannotShoot, engaged, unitHasWeaponWith, unitOf, weaponHas } from './shooting-type.ts';
import type { ShootingDeps, ShootingType } from './shooting-type.ts';

/** A friendly unit other than the shooter, with an alive model, that sees the target (10.07 spotter). */
export function hasSpotter(unitId: string, targetId: string, board: Dict, deps: Pick<ShootingDeps, 'hasLosToTargetUnit'>): boolean {
  const owner = vInt(get(unitOf(unitId, board), 'owner', 0));
  const units = get(board, 'units', {}) as Dict;
  for (const otherId of Object.keys(units)) {
    if (otherId === unitId) continue;
    const other = units[otherId] as Dict;
    if (vInt(get(other, 'owner', 0)) !== owner) continue;
    let anyAlive = false;
    for (const m of get(other, 'models', []) as Dict[]) {
      if (truthy(get(m, 'alive', true))) {
        anyAlive = true;
        break;
      }
    }
    if (!anyAlive) continue;
    if (deps.hasLosToTargetUnit(otherId, targetId, board)) return true;
  }
  return false;
}

export const IndirectShooting: ShootingType = {
  ...BASE_TYPE,
  id: 'indirect',
  display_name: 'Indirect Shooting',
  eligible(unitId, board, deps) {
    const unit = unitOf(unitId, board);
    const reasons: string[] = [];
    if (engaged(unitId, board, deps)) reasons.push('unit is engaged (10.07)');
    if (advanced(unit)) reasons.push('unit made an advance move this turn (10.07)');
    if (!unitHasWeaponWith(unit, 'indirect_fire')) reasons.push('no [INDIRECT FIRE] weapons (10.07)');
    if (cannotShoot(unitOf(unitId, board), deps)) reasons.push('unit cannot shoot (performing an action, 16.01)');
    return { eligible: reasons.length === 0, reasons };
  },
  hitConsequences(weaponProfile, unitId, targetId, board, deps) {
    const out = baseHitConsequences();
    if (!weaponHas(weaponProfile, 'indirect_fire')) return out;
    out.grants_target_cover = true;
    out.no_hit_rerolls = true;
    out.fail_band = 5;
    const unit = unitOf(unitId, board);
    if (truthy(get(get(unit, 'flags', {}), 'remained_stationary', false)) && hasSpotter(unitId, targetId, board, deps)) out.fail_band = 3;
    return out;
  },
};
