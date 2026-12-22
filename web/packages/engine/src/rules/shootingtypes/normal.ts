// 10.04 NORMAL SHOOTING — ELIGIBLE IF: unengaged and did not advance this turn.
// Port of NormalShooting.gd.

import { BASE_TYPE, advanced, cannotShoot, engaged, unitOf } from './shooting-type.ts';
import type { ShootingType } from './shooting-type.ts';

export const NormalShooting: ShootingType = {
  ...BASE_TYPE,
  id: 'normal',
  display_name: 'Normal Shooting',
  eligible(unitId, board, deps) {
    const reasons: string[] = [];
    if (engaged(unitId, board, deps)) reasons.push('unit is engaged (10.04)');
    if (advanced(unitOf(unitId, board))) reasons.push('unit made an advance move this turn (10.04)');
    if (cannotShoot(unitOf(unitId, board), deps)) reasons.push('unit cannot shoot (performing an action, 16.01)');
    return { eligible: reasons.length === 0, reasons };
  },
};
