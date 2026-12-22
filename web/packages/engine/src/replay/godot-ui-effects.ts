// Writes Godot's UI makes into the HASHED game state, outside any action.
// They are oracle artefacts, not rules (port-inventory §6 N17): the engine
// does not make them, so the replayer reproduces them where Godot does, to
// keep comparing hashes.
//
// 1. MA-LOADOUT lazy stamping by the board tokens. TokenVisual draws the
//    special-weapon marker through RulesEngine.get_special_weapon_model_ids
//    (RulesEngine.gd:8608), which runs _ensure_loadout_resolved on every unit
//    with 2+ models it draws: units[id]._loadout_version / _loadout_checked
//    (and per-model ranged/melee_loadout when it narrows a menu) appear in
//    the state hash one hash point after the unit is set up (the token
//    refresh is deferred past the action that deployed it). Single-model
//    units return before the stamp. Observed in the diff goldens of
//    asym-1001 (residual writes on the step after each multi-model deploy).
//
// Fix on the Godot side (plan §10.2 / N17): normalise loadouts at load in
// both engines, then regenerate the bundles; this module goes away then.

import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../data/build.ts';
import { getSpecialWeaponModelIds, LoadoutResolver } from '../data/loadout/index.ts';
import type { LegacyWeaponTables, LoadoutContext, LoadoutIndex } from '../data/loadout/index.ts';
import { Phase, UnitStatus } from '../state/schema.ts';
import { createContext, PhaseRegistry } from '../core/registry.ts';
import type { EngineContext } from '../core/registry.ts';
import { registerCodexModules } from '../codex/register.ts';
import { shootingFor } from '../phases/shooting/phase.ts';
import type { State } from '../core/registry.ts';

let cached: LoadoutContext | null = null;

/** The loadout resolver over src/data/generated (Node only). */
export function nodeLoadoutContext(): LoadoutContext {
  if (cached === null) {
    const read = (n: string): unknown => JSON.parse(readFileSync(GENERATED_DIR + n, 'utf8'));
    cached = {
      resolver: new LoadoutResolver(read('loadout-index.json') as LoadoutIndex, { edition: 11 }),
      legacy: read('loadout-legacy-weapons.json') as LegacyWeaponTables,
    };
  }
  return cached;
}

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
export function applyTokenLoadoutStamping(state: State, ctx: LoadoutContext = nodeLoadoutContext()): string[] {
  const out: string[] = [];
  if (Number(state.meta?.phase) === Phase.SHOOTING) out.push(...applyShootingPanelStamping(state));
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

let panelCtx: EngineContext | null = null;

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
export function applyShootingPanelStamping(state: State): string[] {
  if (panelCtx === null) {
    // Imported lazily-at-use to keep this module's Node-only data loading in one place.
    panelCtx = createContext({ registry: new PhaseRegistry(), data: { loadout: nodeLoadoutContext() }, codex: registerCodexModules() });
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
