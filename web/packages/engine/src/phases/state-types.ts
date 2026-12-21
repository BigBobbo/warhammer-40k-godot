// Value types used inside state.phase_state (JSON-serialisable only).

/** A Godot Dictionary as stored in state. */
export type Dict = { [key: string]: any };

/** A Godot Vector2 in state: board px, float32 components (plan §10.4). */
export interface Vec2 {
  x: number;
  y: number;
}

/**
 * A persistent RulesEngine.RNGService (PCG32) kept between actions
 * (port-inventory §6 N6). 64-bit values as decimal strings: JSON numbers
 * cannot hold them exactly.
 */
export interface RngState {
  seed: string;
  state: string;
  inc: string;
}

/** scripts/rules/FightSequencer.gd:31-42 (RefCounted in Godot; plain data here). */
export interface FightSequencerState {
  active_player: number;
  picker: number;
  /** "fights_first" | "remaining" | ... (FightSequencer.step) */
  step: string;
  /** unit_id -> true */
  fought: { [unitId: string]: true };
  /** unit_id -> bool */
  engaged_at_step_start: { [unitId: string]: boolean };
  passed: Dict;
}
