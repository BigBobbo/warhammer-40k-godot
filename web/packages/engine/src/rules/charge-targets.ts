// Charge declaration targets (RulesEngine.gd charge_targets_within_12 :12125,
// charge_target_ineligibility_reason :12178, _is_target_within_charge_range_rules
// :12325, _charge_min_distance_to_target_rules :12366, charge_unit_models :12315).
// Ported with targeting (checklist 2.2 oracle test_charge_target_ineligibility_reason);
// the rest of the charge rules (eligible_to_charge, paths) are item 2.5.
// 11e: distances are measured from every model of the Attached unit (19.01).

import { gdFormat, str } from '../compat/format.ts';
import { pxToInches } from '../geometry/bases.ts';
import { get, truthy } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import { attachedUnitComponentIds } from './attached.ts';
import { modelDistancePxState } from './state-geometry.ts';

export const CHARGE_RANGE_INCHES = 12.0;

function unitsOf(board: Dict): Dict {
  return get(board, 'units', {}) as Dict;
}

function isEmptyDict(d: unknown): boolean {
  return d === null || typeof d !== 'object' || Object.keys(d as Dict).length === 0;
}

/** RulesEngine.charge_unit_models (11e): every model of every component of the Attached unit. */
export function chargeUnitModels(unitId: string, board: Dict): Dict[] {
  const units = unitsOf(board);
  const out: Dict[] = [];
  for (const gid of attachedUnitComponentIds(unitId, board)) out.push(...(get(get(units, str(gid), {}), 'models', []) as Dict[]));
  return out;
}

/** RulesEngine._charge_min_distance_to_target_rules: Infinity when nothing measures. */
export function chargeMinDistanceToTarget(unitId: string, targetId: string, board: Dict): number {
  const target = get(unitsOf(board), targetId, {}) as Dict;
  let best = Infinity;
  for (const m of chargeUnitModels(unitId, board)) {
    if (!truthy(get(m, 'alive', true))) continue;
    for (const tm of get(target, 'models', []) as Dict[]) {
      if (!truthy(get(tm, 'alive', true))) continue;
      best = Math.min(best, pxToInches(modelDistancePxState(m, tm)));
    }
  }
  return best;
}

/** RulesEngine._is_target_within_charge_range_rules (12"). */
export function isTargetWithinChargeRange(unitId: string, targetId: string, board: Dict): boolean {
  const units = unitsOf(board);
  if (isEmptyDict(get(units, unitId, {})) || isEmptyDict(get(units, targetId, {}))) return false;
  return chargeMinDistanceToTarget(unitId, targetId, board) <= CHARGE_RANGE_INCHES;
}

function hasAlive(unit: Dict): boolean {
  for (const m of get(unit, 'models', []) as Dict[]) if (truthy(get(m, 'alive', true))) return true;
  return false;
}

function keywordsOf(unit: Dict): unknown[] {
  return get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
}

/** RulesEngine.charge_targets_within_12: target id -> {name, distance}, board order. */
export function chargeTargetsWithin12(unitId: string, board: Dict): { [targetId: string]: { name: unknown; distance: number } } {
  const out: { [targetId: string]: { name: unknown; distance: number } } = {};
  const units = unitsOf(board);
  const unit = get(units, unitId, {}) as Dict;
  if (isEmptyDict(unit)) return out;
  const owner = get(unit, 'owner', 0);
  const fly = keywordsOf(unit).includes('FLY');
  for (const tid of Object.keys(units)) {
    const t = units[tid] as Dict;
    if (get(t, 'owner', 0) === owner) continue;
    if (!hasAlive(t)) continue;
    if (keywordsOf(t).includes('AIRCRAFT') && !fly) continue;
    if (isTargetWithinChargeRange(unitId, tid, board)) {
      out[tid] = { name: get(get(t, 'meta', {}), 'name', tid), distance: chargeMinDistanceToTarget(unitId, tid, board) };
    }
  }
  return out;
}

/** RulesEngine.charge_target_ineligibility_reason: "" when chargeable (mirrors chargeTargetsWithin12). */
export function chargeTargetIneligibilityReason(unitId: string, targetUnitId: string, board: Dict): string {
  const units = unitsOf(board);
  const unit = get(units, unitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  if (isEmptyDict(unit)) return 'No charging unit selected';
  if (isEmptyDict(target)) return 'Invalid charge target';
  const meta = get(target, 'meta', {}) as Dict;
  const name = get(meta, 'display_name', get(meta, 'name', targetUnitId));
  if (get(target, 'owner', 0) === get(unit, 'owner', 0)) return 'Cannot charge a friendly unit';
  if (!hasAlive(target)) return gdFormat('%s is destroyed', [name]);
  if (keywordsOf(target).includes('AIRCRAFT') && !keywordsOf(unit).includes('FLY')) return gdFormat('%s is an AIRCRAFT — only units with FLY can charge it', [name]);
  if (!isTargetWithinChargeRange(unitId, targetUnitId, board)) {
    const d = chargeMinDistanceToTarget(unitId, targetUnitId, board);
    if (d === Infinity) return gdFormat('%s is not on the battlefield', [name]);
    return gdFormat('%s is %.1f" away — charge targets must be within 12"', [name, d]);
  }
  return '';
}
