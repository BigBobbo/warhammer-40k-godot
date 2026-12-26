// What a play-out measures, read from game state only (no engine events), so
// the same numbers come out of a fresh game, a loaded save or a mid-game
// what-if root.

import type { State } from '@w40k/engine/core';
import { godotDefectOn } from '@w40k/engine/engine';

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
  // GODOT DEFECT SIM-1 (.llm/godot-defects-copied.md), worked around here, metrics only, in a Godot-faithful game.
  // A unit split by UNLEASH THE LIONS (Custodes, as Godot: every one-model unit "<id>_L<n>" is a copy
  // of the source, meta.points included, flagged with the source's id) still is the one unit it was:
  // its points are shared equally by the source and its split units, and it counts as one unit,
  // alive while any of them is. Without this a split adds (n - 1) x the unit's points to its side.
  // A game playing SIM-1 fixed (its rules profile) splits the points in the engine (unleashApply): there the
  // split units are separate units, as the rule says, and their own points are summed as they are.
  // GODOT DEFECT SIM-1: the workaround only where the game plays Godot's split (its rules profile).
  const faithful = godotDefectOn(state, 'SIM-1');
  const group = new Map<string, string[]>();
  for (const id of faithful ? Object.keys(units) : []) {
    const from = (units[id] as { flags?: { [k: string]: unknown } }).flags?.[UNLEASHED_FROM];
    const src = typeof from === 'string' && from !== '' && from !== id && Object.hasOwn(units, from) ? from : id;
    const g = group.get(src);
    if (g) g.push(id);
    else group.set(src, [id]);
  }
  const groupOf = new Map<string, string>();
  for (const [src, ids] of group) for (const id of ids) groupOf.set(id, src);
  const groupCounted = new Set<string>();
  for (const id of Object.keys(units)) {
    const u = units[id];
    const owner = Number(u.owner);
    if (owner !== 1 && owner !== 2) continue;
    if (isUnitDestroyed(u)) continue;
    out.alive.push(id);
    const src = groupOf.get(id) ?? id;
    const size = group.get(src)?.length ?? 1;
    if (!groupCounted.has(src)) {
      groupCounted.add(src);
      out.units[owner - 1] += 1;
    }
    const pts = Number(u.meta?.points ?? 0);
    if (Number.isFinite(pts)) out.points[owner - 1] += size > 1 ? pts / size : pts;
    for (const m of u.models ?? []) if ((m.alive ?? true) !== false) out.models[owner - 1] += 1;
  }
  return out;
}

/** The flag UNLEASH THE LIONS sets on each split unit: the source unit's id (codex/custodes/stratagems/other.ts FLAG_UNLEASHED). */
const UNLEASHED_FROM = 'cus11e_unleashed_from';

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
