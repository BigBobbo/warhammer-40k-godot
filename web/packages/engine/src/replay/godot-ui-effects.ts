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
//    A unit off a transport has no token until a later full token rebuild:
//    stamped lazily where the recording shows it (createTokenStamper,
//    token-stamping.ts §3; replayer option uiEffectsAtHashPoint).
//
// Fix on the Godot side (plan §10.2 / N17): normalise loadouts at load in
// both engines, then regenerate the bundles; this module goes away then.

import type { LoadoutContext } from '../data/loadout/index.ts';
import { nodeEngineData } from './node-data.ts';
import { createTokenStamper, stampShootingPanel, stampTokenLoadouts } from './token-stamping.ts';
import type { TokenStamper } from './token-stamping.ts';
import type { State } from '../core/registry.ts';

/** The loadout resolver over src/data/generated (Node only): ctx.data.loadout of nodeEngineData(). */
export function nodeLoadoutContext(): LoadoutContext {
  return nodeEngineData().loadout;
}

/**
 * Run the token refresh Godot does before the next action (stampTokenLoadouts,
 * browser-safe in token-stamping.ts), over the Node loadout tables by default.
 * Returns the ids it stamped for the first time.
 */
export function applyTokenLoadoutStamping(state: State, ctx: LoadoutContext = nodeLoadoutContext()): string[] {
  return stampTokenLoadouts(state, ctx, undefined, ctx === nodeLoadoutContext() ? nodeEngineData() : undefined);
}

/** The Select-Shooter list refresh over the Node loadout tables (stampShootingPanel, browser-safe in token-stamping.ts). */
export function applyShootingPanelStamping(state: State): string[] {
  return stampShootingPanel(state, nodeLoadoutContext(), nodeEngineData());
}

/**
 * The token stamping of one replay, with Godot's lazy stamping of units off a
 * transport (token-stamping.ts §3): pass `beforeAction` and `atHashPoint` as the
 * replayer's beforeAction and uiEffectsAtHashPoint. One per replay (it tracks
 * which units were embarked). A replay that starts from Godot's state mid-game (a segment)
 * calls `seed(state)` on that state first; a full replay does not.
 */
export function nodeTokenStamper(ctx: LoadoutContext = nodeLoadoutContext()): TokenStamper {
  return createTokenStamper(ctx, ctx === nodeLoadoutContext() ? nodeEngineData() : undefined);
}
