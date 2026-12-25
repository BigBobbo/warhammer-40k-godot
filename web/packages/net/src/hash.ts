// Hashes. `stateHashes`: Godot's (NetworkManager.compute_state_hash and the
// bundle-v2 extended hash) over a JSON-sanitised state — parity checks.
// `syncHashes`: what the room and its clients compare (the protocol), the same
// hashes with the lazily-derived loadout memo fields left out (see below).
// Browser-safe: only @w40k/engine/state.

import { computeExtendedStateHash, computeStateHash, sanitizeForJson } from '@w40k/engine/state';
import type { StateHashes } from './protocol.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Obj = { [key: string]: any };

export function stateHashes(state: Obj): StateHashes {
  const s = sanitizeForJson(state) as Obj;
  return { state: computeStateHash(s), extended: computeExtendedStateHash(s) };
}

/**
 * Memo fields the engine writes LAZILY into hashed state (data/loadout/stamping.ts
 * ensureLoadoutResolved, RulesEngine._ensure_loadout_resolved): a cache of a pure
 * function of the unit, written by whichever query first needs it — a rules query,
 * get_available_actions on the acting player's client, the board's token refresh.
 * Godot hashes them (parity hashes keep them); the room and its clients compare
 * the SYNC hashes, which leave them out, so a client that resolved a loadout
 * the room has not (or the reverse) is not a desync. Exact list: units[*]
 * _loadout_version / _loadout_checked, units[*].models[*] ranged_loadout /
 * melee_loadout (the replay assist's LOADOUT_KEYS).
 */
export const SYNC_HASH_EXCLUDED = { unit: ['_loadout_version', '_loadout_checked'], model: ['ranged_loadout', 'melee_loadout'] } as const;

/** The state the sync hashes cover: the loadout memo fields removed (a shallow projection, the state is not changed). */
export function syncView(state: Obj): Obj {
  const units = state?.units;
  if (units === null || typeof units !== 'object') return state;
  const out: Obj = {};
  for (const k of Object.keys(units)) {
    const u = units[k];
    if (u === null || typeof u !== 'object' || Array.isArray(u)) {
      out[k] = u;
      continue;
    }
    const { _loadout_version: _v, _loadout_checked: _c, ...rest } = u;
    if (Array.isArray(u.models)) {
      rest.models = u.models.map((m: unknown) => {
        if (m === null || typeof m !== 'object' || Array.isArray(m)) return m;
        const { ranged_loadout: _r, melee_loadout: _m, ...mr } = m as Obj;
        return mr;
      });
    }
    out[k] = rest;
  }
  return { ...state, units: out };
}

/** The hashes the protocol carries and checks (results, snapshots, NetClient, Replica): parity hashes over syncView. */
export function syncHashes(state: Obj): StateHashes {
  return stateHashes(syncView(state));
}

export function sameHashes(a: StateHashes, b: StateHashes): boolean {
  return a.state === b.state && a.extended === b.extended;
}
