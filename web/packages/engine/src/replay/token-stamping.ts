// Godot's board-token loadout stamping (MA-LOADOUT, port-inventory §6 N17), the
// UI write into hashed state that godot-ui-effects.ts documents: browser-safe
// (the caller passes the LoadoutContext, e.g. ctx.data.loadout).

import { getSpecialWeaponModelIds } from '../data/loadout/index.ts';
import type { LoadoutContext } from '../data/loadout/index.ts';
import { UnitStatus } from '../state/schema.ts';
import type { State } from '../core/registry.ts';

/** Units whose board tokens exist: set up on the battlefield (not undeployed/in reserves, not embarked). */
function hasTokens(u: { [k: string]: any }): boolean {
  const st = Number(u.status ?? 0);
  if (st === UnitStatus.UNDEPLOYED || st === UnitStatus.IN_RESERVES) return false;
  if (u.embarked_in !== null && u.embarked_in !== undefined) return false;
  return (u.models ?? []).some((m: { [k: string]: any }) => m.position !== null && m.position !== undefined);
}

/**
 * Run the token refresh Godot does before the next action: stamp every
 * drawn multi-model unit (idempotent: _ensure_loadout_resolved returns at
 * once for a stamped unit). Returns the ids it stamped for the first time.
 */
export function stampTokenLoadouts(state: State, ctx: LoadoutContext): string[] {
  const out: string[] = [];
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (!hasTokens(u) || (u.models ?? []).length < 2) continue;
    const before = u._loadout_version;
    getSpecialWeaponModelIds(u, ctx);
    if (u._loadout_version !== before) out.push(id);
  }
  return out;
}
