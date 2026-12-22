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
import { ensureLoadoutResolved, LoadoutResolver } from '../data/loadout/index.ts';
import type { LegacyWeaponTables, LoadoutContext, LoadoutIndex } from '../data/loadout/index.ts';
import { UnitStatus } from '../state/schema.ts';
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
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (!hasTokens(u) || (u.models ?? []).length < 2) continue;
    const before = u._loadout_version;
    // Godot's token refresh calls get_special_weapon_model_ids; its only write is the
    // _ensure_loadout_resolved at its start (the rest computes ids the refresh discards),
    // so the resolve alone has the same effect, without the per-model signatures (perf).
    ensureLoadoutResolved(u, ctx);
    if (u._loadout_version !== before) out.push(id);
  }
  return out;
}
