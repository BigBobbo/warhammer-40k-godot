// The option builder's legal-action picker: engine actions grouped by kind
// (move / shoot / charge / fight / stratagems / end), the selected unit's first.
// The board itself is @w40k/board (BoardUI on a LiveSession, controller.ts).

import type { Action, State } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- engine state / recordings are untyped JSON
type Dict = { [k: string]: any };
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

export type ActionKind = 'move' | 'shoot' | 'charge' | 'fight' | 'stratagem' | 'end' | 'other';
export const KIND_LABEL: Record<ActionKind, string> = { move: 'Move', shoot: 'Shoot', charge: 'Charge or not', fight: 'Fight', stratagem: 'Stratagems & abilities', end: 'End / pass', other: 'Other' };
export const KIND_ORDER: readonly ActionKind[] = ['move', 'shoot', 'charge', 'fight', 'stratagem', 'other', 'end'];

/** Which group of the picker an engine action belongs to. */
export function actionKind(a: Action, phase = -1): ActionKind {
  const t = String(a.type ?? '');
  if (t.startsWith('END_') || t.startsWith('SKIP_') || t.startsWith('DECLINE_') || t === 'PASS') return t.includes('CHARGE') ? 'charge' : 'end';
  if (t.includes('STRATAGEM') || t.startsWith('USE_') || t.includes('ABILITY') || t.includes('KATAH') || t.includes('WINDOW')) return 'stratagem';
  if (t.includes('CHARGE') || t.includes('HEROIC')) return 'charge';
  if (phase === Phase.FIGHT && (t.includes('ATTACK') || t.includes('ROLL') || t.includes('SELECT'))) return 'fight';
  if (t.includes('SHOOT') || t.includes('TARGET') || t.includes('ATTACK')) return 'shoot';
  if (t.includes('FIGHT') || t.includes('PILE_IN') || t.includes('CONSOLIDATE')) return 'fight';
  if (t.includes('MOVE') || t.includes('ADVANCE') || t.includes('FALL_BACK') || t.includes('STATIONARY') || t.includes('EMBARK') || t.includes('DEPLOY') || t.includes('REINFORCEMENT')) return 'move';
  return 'other';
}

/** Does the action name the unit (any field, the payload included)? */
export function mentionsUnit(a: Action, uid: string): boolean {
  const seen = (v: unknown): boolean => {
    if (v === uid) return true;
    if (Array.isArray(v)) return v.some(seen);
    if (isDict(v)) return Object.values(v).some(seen);
    return false;
  };
  return Object.entries(a).some(([k, v]) => k !== 'description' && seen(v));
}

/**
 * Is this a 40k board the builder can play on (@w40k/board): deployment zones (every 40k game has
 * them; the synthetic mini scenario has none) and alive models placed on it?
 */
export function hasBoardUnits(state: State): boolean {
  const zones = isDict(state.board) ? state.board.deployment_zones : null;
  if (!Array.isArray(zones) || zones.length === 0) return false;
  const units = isDict(state.units) ? state.units : {};
  for (const uid of Object.keys(units)) {
    for (const m of ((units[uid] as Dict).models ?? []) as Dict[]) if (m.alive !== false && isDict(m.position)) return true;
  }
  return false;
}
