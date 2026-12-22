// 10.06 CLOSE-QUARTERS SHOOTING — ELIGIBLE IF: engaged, did not advance, and
// has [CLOSE-QUARTERS] weapons ([PISTOL] counts, 24.27) or is MONSTER/VEHICLE.
// WHILE: targets the unit is engaged with become legal; MONSTER/VEHICLE models
// take -1 to hit except with CQ weapons vs an engaged target, and [BLAST] still
// cannot target engaged units; other models may ONLY use CQ weapons against
// units engaged with them. Replaces the 10e pistol rules and Big Guns Never Tire.
// Port of CloseQuartersShooting.gd. Codex: Space Marines POINT-BLANK BRUTALITY
// (WP-M3b) through hooks grants_close_quarters / weapon_gets_close_quarters.

import { codexAny } from '../targeting.ts';
import { ALLOWED, BASE_TYPE, advanced, baseHitConsequences, baseTargetAllowed, cannotShoot, engaged, isMonsterOrVehicleExact, refuse, unitHasWeaponWith, unitOf, weaponHas } from './shooting-type.ts';
import type { ShootingType } from './shooting-type.ts';

export const CloseQuartersShooting: ShootingType = {
  ...BASE_TYPE,
  id: 'close_quarters',
  display_name: 'Close-Quarters Shooting',
  eligible(unitId, board, deps) {
    const unit = unitOf(unitId, board);
    const reasons: string[] = [];
    if (!engaged(unitId, board, deps)) reasons.push('unit is not engaged (10.06)');
    if (advanced(unit)) reasons.push('unit made an advance move this turn (10.06)');
    if (!(unitHasWeaponWith(unit, 'close_quarters') || isMonsterOrVehicleExact(unit) || codexAny(deps.env, 'grants_close_quarters', unit))) {
      reasons.push('no [CLOSE-QUARTERS] weapons and not MONSTER/VEHICLE (10.06)');
    }
    if (cannotShoot(unitOf(unitId, board), deps)) reasons.push('unit cannot shoot (performing an action, 16.01)');
    return { eligible: reasons.length === 0, reasons };
  },
  weaponAllowed(weaponProfile, unit, _board, deps) {
    if (isMonsterOrVehicleExact(unit)) return ALLOWED;
    if (!weaponHas(weaponProfile, 'close_quarters') && !codexAny(deps.env, 'weapon_gets_close_quarters', weaponProfile, unit)) {
      return refuse('non-MONSTER/VEHICLE models may only use [CLOSE-QUARTERS] weapons (10.06)');
    }
    return ALLOWED;
  },
  targetAllowed(unitId, targetId, weaponProfile, board, deps) {
    const unit = unitOf(unitId, board);
    const target = unitOf(targetId, board);
    const engagedWith = deps.checkUnitsInEngagementRange(unit, target, board);
    if (isMonsterOrVehicleExact(unit)) {
      if (engagedWith && weaponHas(weaponProfile, 'blast')) return refuse('[BLAST] cannot target a unit this unit is engaged with (10.06)');
      if (!engagedWith) return baseTargetAllowed(unitId, targetId, weaponProfile, board, deps);
      return ALLOWED;
    }
    if (!engagedWith) return refuse('non-MONSTER/VEHICLE models may only target units engaged with this unit (10.06)');
    if (weaponHas(weaponProfile, 'blast')) return refuse('[BLAST] cannot target engaged units (24.04)');
    return ALLOWED;
  },
  hitConsequences(weaponProfile, unitId, targetId, board, deps) {
    const out = baseHitConsequences();
    const unit = unitOf(unitId, board);
    if (isMonsterOrVehicleExact(unit)) {
      const engagedWith = deps.checkUnitsInEngagementRange(unit, unitOf(targetId, board), board);
      const cqWeapon = weaponHas(weaponProfile, 'close_quarters') || codexAny(deps.env, 'weapon_gets_close_quarters', weaponProfile, unit);
      if (!(cqWeapon && engagedWith)) out.hit_roll_delta -= 1; // 10.06 MONSTER/VEHICLE penalty
    }
    return out;
  },
};
