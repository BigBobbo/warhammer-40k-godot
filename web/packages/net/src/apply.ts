// Applying a result's write batches to a state — the client side of
// GameManager.apply_result, and the Room's restore path. Batches are applied
// in the room's order with the engine's own appliers, so the state ends equal
// to the room's (not just hash-equal).

import { applyChanges, applyStrictOps } from '@w40k/engine/core';
import type { AppliedBatch, Change } from '@w40k/engine/core';
import type { Dict, WireBatch } from './protocol.ts';

export function applyBatches(state: Dict, batches: readonly WireBatch[]): void {
  for (const b of batches) {
    if ('strict' in b) applyStrictOps(state, b.strict);
    else applyChanges(state, b.changes);
  }
}

/** The engine's applied batches as wire batches (JSON values). */
export function toWireBatches(batches: readonly AppliedBatch[]): WireBatch[] {
  const out: WireBatch[] = [];
  for (const b of batches) {
    if (b.strict !== undefined && b.strict.length > 0) out.push({ source: String(b.source), strict: JSON.parse(JSON.stringify(b.strict)) });
    else if (b.changes.length > 0) out.push({ source: String(b.source), changes: JSON.parse(JSON.stringify(b.changes)) });
  }
  return out;
}

const isObj = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * `set` / `remove` diffs that turn `expected` into `actual` (JSON values):
 * changed leaves and arrays are set whole, removed dict keys removed. A key
 * that cannot be a path segment (contains '.') sets its parent whole.
 */
export function diffStates(expected: unknown, actual: unknown, path = ''): Change[] {
  if (JSON.stringify(expected) === JSON.stringify(actual)) return [];
  if (!isObj(expected) || !isObj(actual)) return path === '' ? [] : [{ op: 'set', path, value: JSON.parse(JSON.stringify(actual ?? null)) }];
  const out: Change[] = [];
  for (const k of Object.keys(actual)) {
    if (k.includes('.') || k === '') return path === '' ? out : [{ op: 'set', path, value: JSON.parse(JSON.stringify(actual)) }];
  }
  for (const k of Object.keys(actual)) {
    const p = path === '' ? k : `${path}.${k}`;
    if (!Object.hasOwn(expected, k)) out.push({ op: 'set', path: p, value: JSON.parse(JSON.stringify(actual[k])) });
    else out.push(...diffStates(expected[k], actual[k], p));
  }
  for (const k of Object.keys(expected)) {
    if (!Object.hasOwn(actual, k)) out.push({ op: 'remove', path: path === '' ? k : `${path}.${k}` });
  }
  return out;
}
