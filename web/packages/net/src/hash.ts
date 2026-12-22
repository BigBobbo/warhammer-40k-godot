// The hashes room and clients compare (NetworkManager.compute_state_hash and
// the bundle-v2 extended hash), over a JSON-sanitised state. Browser-safe:
// only @w40k/engine/state.

import { computeExtendedStateHash, computeStateHash, sanitizeForJson } from '@w40k/engine/state';
import type { StateHashes } from './protocol.ts';

type Obj = { [key: string]: any };

export function stateHashes(state: Obj): StateHashes {
  const s = sanitizeForJson(state) as Obj;
  return { state: computeStateHash(s), extended: computeExtendedStateHash(s) };
}

export function sameHashes(a: StateHashes, b: StateHashes): boolean {
  return a.state === b.state && a.extended === b.extended;
}
