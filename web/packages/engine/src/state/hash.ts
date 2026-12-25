// State hash compatible with NetworkManager.compute_state_hash (Godot 4.4.1).
// The full algorithm is spelled out in every replay bundle's `hash_spec`.

import { hashString } from '../rng/index.ts';
import { canonicalizeNumbers, godotStringify } from './canonical.ts';
import { GodotFloat } from './canonical.ts';
import type { CanonicalValue } from './canonical.ts';

/** Godot String.hash(): djb2 over UTF-32 code points, uint32. */
export const godotStringHash = hashString;

/** meta keys NetworkManager excludes from the hash (_HASH_META_EXCLUDE). */
export const HASH_META_EXCLUDE: readonly string[] = ['created_at', 'game_id', 'version'];

type Obj = { [key: string]: CanonicalValue };

/** The hashed subset: {units, players, factions, meta minus HASH_META_EXCLUDE}. */
export function stateHashView(state: Obj): Obj {
  const meta = (state.meta ?? {}) as Obj;
  const metaCanon: Obj = {};
  for (const k of Object.keys(meta)) {
    if (!HASH_META_EXCLUDE.includes(k)) metaCanon[k] = meta[k];
  }
  return {
    units: state.units ?? {},
    players: state.players ?? {},
    factions: state.factions ?? {},
    meta: metaCanon,
  };
}

/** The exact string Godot hashes. Input: a state with Vector2 etc. already as {x,y} dicts. */
export function canonicalStateJson(state: Obj): string {
  return godotStringify(canonicalizeNumbers(stateHashView(state)));
}

/** NetworkManager.compute_state_hash() of `state`, as a uint32. */
export function computeStateHash(state: Obj): number {
  return godotStringHash(canonicalStateJson(state));
}

// ------------------------------------------------------------ extended hash

/**
 * Snapshot keys the second ("extended") hash covers: everything a gameplay
 * snapshot carries outside compute_state_hash's view, except `unit_visuals`
 * (view state) and the emptied `history` / `phase_log`. Mirrors EXT_HASH_KEYS in
 * 40k/tools/parity/export_replay_bundle.gd (bundle format 2, `extended_hash_spec`).
 */
export const EXTENDED_HASH_KEYS: readonly string[] = [
  'board',
  'mission_manager',
  'secondary_missions',
  'stratagem_manager',
  'faction_ability_manager',
  'unit_ability_manager',
];

function stripTimestamps(v: CanonicalValue): CanonicalValue {
  if (Array.isArray(v)) return v.map(stripTimestamps);
  if (v !== null && typeof v === 'object' && !(v instanceof GodotFloat)) {
    const o = v as Obj;
    const out: Obj = {};
    for (const k of Object.keys(o)) if (k !== 'timestamp') out[k] = stripTimestamps(o[k]);
    return out;
  }
  return v;
}

/**
 * Keys the TS engine keeps inside a manager dump that Godot's dump
 * (get_state_for_save) does not have, so Godot's extended hash never saw them:
 * mission_manager.objective_contested_state (src/missions/state.ts),
 * mission_manager.action_use_counts (ActionsManager._use_counts, src/missions/primary/actions.ts),
 * secondary_missions.rng / .while_active_vp_this_window (src/missions/secondary/state.ts),
 * stratagem_manager.registry_factions (src/stratagems/registry.ts, AI3-SM-BOOT).
 */
export const EXTENDED_HASH_TS_ONLY: { readonly [dump: string]: readonly string[] } = Object.freeze({
  mission_manager: Object.freeze(['objective_contested_state', 'action_use_counts']),
  secondary_missions: Object.freeze(['rng', 'while_active_vp_this_window']),
  stratagem_manager: Object.freeze(['registry_factions']),
});

/**
 * {k: snapshot[k] for k in EXTENDED_HASH_KEYS}, wall-clock `timestamp` keys
 * under stratagem_manager.usage_history removed, TS-only dump keys
 * (EXTENDED_HASH_TS_ONLY) left out.
 */
export function extendedStateHashView(snapshot: Obj): Obj {
  const view: Obj = {};
  for (const k of EXTENDED_HASH_KEYS) if (k in snapshot) view[k] = snapshot[k];
  for (const [dump, keys] of Object.entries(EXTENDED_HASH_TS_ONLY)) {
    const d = view[dump];
    if (d === null || typeof d !== 'object' || Array.isArray(d) || !keys.some((k) => k in (d as Obj))) continue;
    const out: Obj = {};
    for (const k of Object.keys(d as Obj)) if (!keys.includes(k)) out[k] = (d as Obj)[k];
    view[dump] = out;
  }
  const sm = view.stratagem_manager;
  if (sm !== null && typeof sm === 'object' && !Array.isArray(sm) && 'usage_history' in (sm as Obj)) {
    view.stratagem_manager = { ...(sm as Obj), usage_history: stripTimestamps((sm as Obj).usage_history) };
  }
  return view;
}

/** The bundle's `extended_state_hash` (board + manager dumps) of a snapshot, as a uint32. */
export function computeExtendedStateHash(snapshot: Obj): number {
  return godotStringHash(godotStringify(canonicalizeNumbers(extendedStateHashView(snapshot))));
}
