// MovementPhase.gd member state (lines 58-149, 4149-4150) in
// state.phase_state.movement (src/phases/state.generated.ts MOVEMENT_DEFAULT,
// same field names), written through diffs. Godot mutates its dictionaries in
// place (move_data.staged_moves.append(...)); here a member is read as a deep
// copy, changed, and written back whole (one `set` per field).
//
// Vector2 values Godot keeps in active_moves (from / dest / original_positions)
// are stored as {x, y} float32 numbers.
//
// TS-only field: _deferred_objective_check — MissionManager.call_deferred(
// "check_all_objectives", false) pending (port-inventory §6 N14). Godot ran it
// in the idle frame after the action (after the replay hash point), so the
// engine runs it at the start of the next action of the phase, or when the
// phase is left (index.ts flushDeferred). _deferred_disembark_init likewise
// holds call_deferred("_initialize_movement_for_disembarked_unit").

import { owned } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import { cloneForState, cloneStructured } from '../../core/structured-clone.ts';
import type { State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { MOVEMENT_DEFAULT } from '../state.generated.ts';
import type { MovementLocal } from '../state.generated.ts';

export type Dict = { [key: string]: any };

export const SECTION = 'movement';

export interface MovementSection extends MovementLocal {
  _deferred_objective_check: boolean;
  /** TS-only: call_deferred("_initialize_movement_for_disembarked_unit", id) pending, in call order. */
  _deferred_disembark_init: string[];
}

export function movementDefaults(): MovementSection {
  return { ...(cloneStructured(MOVEMENT_DEFAULT) as MovementLocal), _deferred_objective_check: false, _deferred_disembark_init: [] };
}

/** The live section (read-only view). */
export function ml(state: State): MovementSection {
  return (state.phase_state?.[SECTION] ?? movementDefaults()) as MovementSection;
}

/** A deep copy of one member (mutate freely, then setMl). */
export function mlGet<K extends keyof MovementSection>(state: State, field: K): MovementSection[K] {
  const v = ml(state)[field];
  return (v === undefined ? cloneStructured(movementDefaults()[field]) : cloneStructured(v)) as MovementSection[K];
}

/**
 * Write one member (applied now, batch "phase_local"). The stored copy is built once and
 * handed to the applier as owned (perf M3, C1): what structuredClone + the applier's
 * cloneValue stored before. active_moves keeps the applier's own copy (AI3's M3 rule:
 * putMove / eraseMove write below it).
 */
export function setMl<K extends keyof MovementSection>(tx: Tx, field: K, value: MovementSection[K]): void {
  const v = field === 'active_moves' ? cloneStructured(value) : owned(cloneForState(value));
  tx.apply('phase_local', [{ op: 'set', path: `phase_state.${SECTION}.${String(field)}`, value: v } as Change]);
}

// ── active_moves ───────────────────────────────────────────────────────

export function activeMoves(state: State): Dict {
  return (ml(state).active_moves ?? {}) as Dict;
}

export function hasMove(state: State, unitId: string): boolean {
  return Object.prototype.hasOwnProperty.call(activeMoves(state), unitId);
}

/** active_moves[unit_id] as a deep copy ({} when absent). */
export function getMove(state: State, unitId: string): Dict {
  const m = activeMoves(state)[unitId];
  return m === undefined ? {} : (cloneStructured(m) as Dict);
}

/** active_moves[unit_id] = move_data. */
export function putMove(tx: Tx, unitId: string, moveData: Dict): void {
  tx.apply('phase_local', [{ op: 'set', path: `phase_state.${SECTION}.active_moves.${unitId}`, value: owned(cloneForState(moveData)) }]);
}

/** active_moves.erase(unit_id). */
export function eraseMove(state: State, tx: Tx, unitId: string): void {
  if (hasMove(state, unitId)) tx.apply('phase_local', [{ op: 'remove', path: `phase_state.${SECTION}.active_moves.${unitId}` }]);
}

/** Read, change and write back one move. */
export function updateMove(state: State, tx: Tx, unitId: string, fn: (m: Dict) => void): Dict {
  const m = getMove(state, unitId);
  fn(m);
  putMove(tx, unitId, m);
  return m;
}

/** dice_log.append(entry). */
export function appendDiceLog(state: State, tx: Tx, entry: Dict): void {
  const log = mlGet(state, 'dice_log');
  log.push(entry);
  setMl(tx, 'dice_log', log);
}
