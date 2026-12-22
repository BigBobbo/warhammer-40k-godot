// What a play-out measures, read from game state only (no engine events), so
// the same numbers come out of a fresh game, a loaded save or a mid-game
// what-if root.

import type { State } from '@w40k/engine/core';

/** Units / models alive per player (index 0 = player 1, 1 = player 2). */
export interface ForceCount {
  units: [number, number];
  models: [number, number];
  /** meta.points of the alive units. */
  points: [number, number];
  /** Ids of the alive units (both sides), in units-dict order. */
  alive: string[];
}

/** BasePhase._is_unit_destroyed_check: no models, or none alive. */
export function isUnitDestroyed(unit: { models?: Array<{ alive?: unknown }> } | null | undefined): boolean {
  const models = unit?.models ?? [];
  if (models.length === 0) return true;
  return !models.some((m) => (m.alive ?? true) !== false);
}

/** Alive units and models per side (reserves and embarked units count: they are not destroyed). */
export function forceCount(state: State): ForceCount {
  const out: ForceCount = { units: [0, 0], models: [0, 0], points: [0, 0], alive: [] };
  const units = (state.units ?? {}) as Record<string, { owner?: unknown; models?: Array<{ alive?: unknown }>; meta?: { points?: unknown } }>;
  for (const id of Object.keys(units)) {
    const u = units[id];
    const owner = Number(u.owner);
    if (owner !== 1 && owner !== 2) continue;
    if (isUnitDestroyed(u)) continue;
    out.units[owner - 1] += 1;
    out.alive.push(id);
    const pts = Number(u.meta?.points ?? 0);
    if (Number.isFinite(pts)) out.points[owner - 1] += pts;
    for (const m of u.models ?? []) if ((m.alive ?? true) !== false) out.models[owner - 1] += 1;
  }
  return out;
}

/** players.<p>.vp as an int (0 when absent). */
export function victoryPoints(state: State, player: number): number {
  const v = Number(state.players?.[String(player)]?.vp ?? 0);
  return Number.isFinite(v) ? Math.trunc(v) : 0;
}

/** VP leader: 1, 2, or 0 when tied. */
export function vpLeader(state: State): 0 | 1 | 2 {
  const a = victoryPoints(state, 1);
  const b = victoryPoints(state, 2);
  return a > b ? 1 : b > a ? 2 : 0;
}
