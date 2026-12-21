// State hash compatible with NetworkManager.compute_state_hash (Godot 4.4.1).
// The full algorithm is spelled out in every replay bundle's `hash_spec`.

import { hashString } from '../rng/index.ts';
import { canonicalizeNumbers, godotStringify } from './canonical.ts';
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
