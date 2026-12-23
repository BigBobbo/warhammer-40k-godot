// A state view that a read-only query may run on without writing the live
// state. RulesEngine's queries resolve loadouts lazily and stamp the result
// into the unit they read (_ensure_loadout_resolved: _loadout_version /
// _loadout_checked / per-model ranged_loadout / melee_loadout). Godot runs
// the queries that must not leave that trace on GameState.create_snapshot()
// (a deep copy); a full copy is expensive, and the stamp is the only write
// these queries make. So the view shares everything with the live state
// except the units not stamped yet, which are deep-copied (copy-on-write
// at unit level). Results are identical to a full copy.

import { LOADOUT_RESOLVER_VERSION } from './stamping.ts';

type Dict = { [key: string]: any };

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/** True when a query reading `unit` would stamp its loadout (RulesEngine._ensure_loadout_resolved). */
export function unitNeedsLoadoutStamp(unit: unknown): boolean {
  if (!isDict(unit)) return false;
  const v = Math.trunc(Number(unit._loadout_version ?? 0));
  return !(v >= LOADOUT_RESOLVER_VERSION);
}

/**
 * A copy of `unit` that absorbs every write a stamp makes (RulesEngine._ensure_loadout_resolved
 * writes the unit's _loadout_version / _loadout_checked and its models' ranged_loadout /
 * melee_loadout, assigning new arrays): the unit and each model shallow-copied, everything nested
 * shared. Also absorbs any other top-level unit / model field set (e.g. a save allocation's
 * units.<id>.models.<i>.<field> sets).
 */
export function stampAbsorbingCopy(unit: unknown): unknown {
  if (!isDict(unit)) return unit;
  const out: Dict = { ...unit };
  if (Array.isArray(unit.models)) out.models = unit.models.map((m: unknown) => (isDict(m) ? { ...m } : m));
  return out;
}

/**
 * `state` with its not-yet-stamped units copied (stampAbsorbingCopy; the rest shared): a
 * query run on it leaves the live state untouched. Returns `state` itself
 * when every unit is already stamped.
 */
export function stampSafeView<T extends Dict>(state: T): T {
  const units = state.units;
  if (!isDict(units)) return state;
  let copy: Dict | null = null;
  for (const id of Object.keys(units)) {
    if (!unitNeedsLoadoutStamp(units[id])) continue;
    copy ??= { ...units };
    copy[id] = stampAbsorbingCopy(units[id]);
  }
  if (copy === null) return state;
  const view = { ...state, units: copy } as T;
  viewSources.set(view, state);
  return view;
}

/**
 * Perf (not in Godot): the state a stampSafeView was made from (the board itself otherwise). A view
 * shares every unit with that state except the not-yet-stamped ones, copied with the same content,
 * and a query on the view writes only the copies' loadout stamps (which visibility never reads); so
 * while that query runs, any read the stamps cannot affect (visibility, geometry) answers the same on
 * the source state, which can be the TRACKED state and so reach its caches.
 */
const viewSources = new WeakMap<object, object>();
export function stampSafeViewSource<T extends Dict>(board: T): T {
  return (viewSources.get(board) as T | undefined) ?? board;
}
