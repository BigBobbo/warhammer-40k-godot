// 15.09 SNAP SHOOTING — ELIGIBLE IF: as stated by the granting rule (e.g. FIRE
// OVERWATCH 15.08). WHILE: one visible enemy unit within 24"; attacks hit only
// on an unmodified 6 (regardless of BS/modifiers); no hit re-rolls.
// Port of SnapShooting.gd. Codex: Custodes GOLDEN LIGHT OF THE MOIRAIDES
// (hook blocks_snap_shooting_at).

import { pxToInches } from '../../geometry/bases.ts';
import { get, truthy } from '../../effects/variant.ts';
import type { Dict } from '../../effects/variant.ts';
import { modelDistancePxState } from '../state-geometry.ts';
import { codexAny } from '../targeting.ts';
import { ALLOWED, BASE_TYPE, baseHitConsequences, baseTargetAllowed, refuse, unitOf } from './shooting-type.ts';
import type { ShootingType } from './shooting-type.ts';

/** SnapShooting._closest_distance_inches: alive models with a position (null check only). */
export function closestDistanceInches(unitId: string, targetId: string, board: Dict): number {
  let best = Infinity;
  for (const ma of get(unitOf(unitId, board), 'models', []) as Dict[]) {
    if (!truthy(get(ma, 'alive', true)) || get(ma, 'position', null) === null) continue;
    for (const mb of get(unitOf(targetId, board), 'models', []) as Dict[]) {
      if (!truthy(get(mb, 'alive', true)) || get(mb, 'position', null) === null) continue;
      best = Math.min(best, pxToInches(modelDistancePxState(ma, mb)));
    }
  }
  return best;
}

export const SnapShooting: ShootingType = {
  ...BASE_TYPE,
  id: 'snap',
  display_name: 'Snap Shooting',
  eligible() {
    return { eligible: false, reasons: ['snap shooting is granted by a rule (15.09), not selected freely'] };
  },
  targetAllowed(unitId, targetId, weaponProfile, board, deps) {
    const base = baseTargetAllowed(unitId, targetId, weaponProfile, board, deps);
    if (!base.allowed) return base;
    if (codexAny(deps.env, 'blocks_snap_shooting_at', unitOf(targetId, board))) return refuse('GOLDEN LIGHT OF THE MOIRAIDES: cannot be targeted with snap shooting');
    if (!deps.hasLosToTargetUnit(unitId, targetId, board)) return refuse('target not visible (15.09)');
    if (closestDistanceInches(unitId, targetId, board) > 24.0) return refuse('target beyond 24" (15.09)');
    return ALLOWED;
  },
  hitConsequences() {
    const out = baseHitConsequences();
    out.snap_only_6s = true;
    out.no_hit_rerolls = true;
    return out;
  },
};
