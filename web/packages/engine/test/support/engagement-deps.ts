// Test copy of the two RulesEngine engagement queries the 2.7 rules call
// through src/rules/deps.ts EngagementDeps (the real port is item 2.2's,
// src/rules/engagement.ts, another session). Faithful to Godot:
//   RulesEngine.is_unit_engaged (RulesEngine.gd:18477)
//   RulesEngine._check_units_in_engagement_range (RulesEngine.gd:11227):
//     alive models only; a model whose position reads as (0, 0) is skipped
//     (_get_model_position: null -> Vector2.ZERO); barricade-aware range,
//     which is 2" either way at 11e.
// Only for tests: the engine takes EngagementDeps by injection.

import type { EngagementDeps } from '../../src/rules/deps.ts';
import { inEngagementRange } from '../../src/rules/movetypes/common.ts';
import { truthy } from '../../src/core/queries.ts';
import { f } from '../../src/compat/f32.ts';

type Dict = { [key: string]: any };

function atOrigin(m: Dict): boolean {
  const p = m.position;
  if (p === null || p === undefined || typeof p !== 'object') return true;
  return f(Number(p.x ?? 0)) === 0 && f(Number(p.y ?? 0)) === 0;
}

const aliveM = (m: Dict): boolean => truthy(Object.hasOwn(m, 'alive') ? m.alive : true);

export function checkUnitsInEngagementRange(u1: Dict, u2: Dict): boolean {
  for (const m1 of (u1?.models ?? []) as Dict[]) {
    if (!aliveM(m1) || atOrigin(m1)) continue;
    for (const m2 of (u2?.models ?? []) as Dict[]) {
      if (!aliveM(m2) || atOrigin(m2)) continue;
      if (inEngagementRange(m1, m2, 2.0)) return true;
    }
  }
  return false;
}

export function isUnitEngaged(unitId: string, board: Dict): boolean {
  const units = (board.units ?? {}) as Dict;
  const unit = units[unitId];
  if (unit === undefined || unit === null || Object.keys(unit).length === 0) return false;
  const owner = Math.trunc(Number(unit.owner ?? 0));
  for (const otherId of Object.keys(units)) {
    if (otherId === unitId) continue;
    const other = units[otherId];
    if (Math.trunc(Number(other.owner ?? 0)) === owner) continue;
    if (checkUnitsInEngagementRange(unit, other)) return true;
  }
  return false;
}

export const godotEngagementDeps: EngagementDeps = {
  checkUnitsInEngagementRange: (u1, u2) => checkUnitsInEngagementRange(u1, u2),
  isUnitEngaged: (id, board) => isUnitEngaged(id, board),
  isUnitUnengaged: (id, board) => !isUnitEngaged(id, board),
  isTargetWithinRangeInches: () => {
    throw new Error('not used by the 2.7 rules');
  },
  hasLosToTargetUnit: () => {
    throw new Error('not used by the 2.7 rules');
  },
};
