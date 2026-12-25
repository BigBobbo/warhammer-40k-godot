// Registry of the 11e shooting types (ISS-048). Port of ShootingTypes.gd: the
// phase asks availableFor(unit) which types a unit may select (10.02's Select
// Shooting Type step) and fetches types by id to enforce the WHILE
// constraints. Snap shooting (15.09) is granted by rules such as Fire
// Overwatch, never freely selectable.

import type { Dict } from '../../effects/variant.ts';
import { NormalShooting } from './normal.ts';
import { AssaultShooting } from './assault.ts';
import { CloseQuartersShooting } from './close-quarters.ts';
import { IndirectShooting } from './indirect.ts';
import { SnapShooting } from './snap.ts';
import type { ShootingDeps, ShootingType } from './shooting-type.ts';

export * from './shooting-type.ts';
export { NormalShooting, AssaultShooting, CloseQuartersShooting, IndirectShooting, SnapShooting };
export { hasSpotter } from './indirect.ts';
export { closestDistanceInches } from './snap.ts';

const REGISTRY: ReadonlyMap<string, ShootingType> = new Map(
  [NormalShooting, AssaultShooting, CloseQuartersShooting, IndirectShooting, SnapShooting].map((t) => [t.id, t]),
);

/** ShootingTypes.get_type (null for an unknown id). */
export function getShootingType(id: string): ShootingType | null {
  return REGISTRY.get(id) ?? null;
}

/** ShootingTypes.all_ids (registration order). */
export function allShootingTypeIds(): string[] {
  return [...REGISTRY.keys()];
}

/** The order 10.02 presents the selectable types in (snap excluded). */
export const SELECTABLE_ORDER: readonly string[] = Object.freeze(['normal', 'assault', 'close_quarters', 'indirect']);

/** ShootingTypes.available_for: the shooting types the unit may select, in rulebook order. */
export function availableShootingTypes(unitId: string, board: Dict, deps: ShootingDeps): string[] {
  const out: string[] = [];
  for (const id of SELECTABLE_ORDER) if (REGISTRY.get(id)!.eligible(unitId, board, deps).eligible) out.push(id);
  return out;
}
