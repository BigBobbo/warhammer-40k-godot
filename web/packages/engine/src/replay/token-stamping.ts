// Godot's board-token loadout stamping (MA-LOADOUT, port-inventory §6 N17), the
// UI write into hashed state that godot-ui-effects.ts documents: browser-safe
// (the caller passes the LoadoutContext, e.g. ctx.data.loadout).

import { ensureLoadoutResolved } from '../data/loadout/index.ts';
import type { LoadoutContext } from '../data/loadout/index.ts';
import { Phase, UnitStatus } from '../state/schema.ts';
import { createContext, PhaseRegistry } from '../core/registry.ts';
import type { EngineContext, State } from '../core/registry.ts';
import { registerCodexModules } from '../codex/register.ts';
import { shootingFor } from '../phases/shooting/phase.ts';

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
  if (Number(state.meta?.phase) === Phase.SHOOTING) out.push(...stampShootingPanel(state, ctx));
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (!hasTokens(u) || (u.models ?? []).length < 2) continue;
    const before = u._loadout_version;
    // Godot's token draw calls get_special_weapon_model_ids, whose only write is this resolve
    // (the signatures it computes are discarded): resolve directly, bit-identical (AI4).
    ensureLoadoutResolved(u, ctx);
    if (u._loadout_version !== before) out.push(id);
  }
  return out;
}

const panelCtxs = new WeakMap<LoadoutContext, EngineContext>();

/**
 * 2. The Select-Shooter list refresh (ShootingController._refresh_unit_list,
 *    on phase entry and after every action): for each unit of the active
 *    player that is its own shooting actor, `_can_unit_shoot` (Pistol /
 *    Assault checks read the unit's weapons) and, for a unit that can shoot
 *    and has not, `unit_has_shooting_phase_activity` -> `_has_eligible_targets`
 *    -> RulesEngine.get_eligible_targets, whose first statement is
 *    get_unit_weapons(unit): _ensure_loadout_resolved stamps single-model
 *    units too (`_resolve_single_model_loadout`). Observed: the active
 *    player's single-model units appear stamped at the first hash point of
 *    their Shooting phase (cf_g06 action 163, cf_g02 action 204).
 */
export function stampShootingPanel(state: State, loadout: LoadoutContext): string[] {
  let panelCtx = panelCtxs.get(loadout);
  if (panelCtx === undefined) {
    panelCtx = createContext({ registry: new PhaseRegistry(), data: { loadout }, codex: registerCodexModules() });
    panelCtxs.set(loadout, panelCtx);
  }
  const out: string[] = [];
  const sp = shootingFor(panelCtx, state, null);
  const units = state.units ?? {};
  const player = Number(state.meta?.active_player);
  const shot = sp.L.units_that_shot as string[];
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (Number(u.owner ?? 0) !== player) continue;
    if (!hasAlive(u)) continue;
    const before = u._loadout_version;
    if (sp.shootingActorFor(id) !== id) continue;
    if (sp.canUnitShoot(u) && !shot.includes(id) && id !== sp.L.active_shooter_id) sp.unitWeapons(id);
    if (u._loadout_version !== before) out.push(id);
  }
  return out;
}

function hasAlive(u: { [k: string]: any }): boolean {
  return (u.models ?? []).some((m: { [k: string]: any }) => m.alive ?? true);
}
