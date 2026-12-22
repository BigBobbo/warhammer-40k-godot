// phases/BasePhase.gd (lines 76-455) as helpers shared by the phase handlers.
//
// Godot's BasePhase is a Node with member state; here a phase is a
// PhaseHandler (core/registry.ts) and every member a rule reads lives in
// state.phase_state.<section> (phases/state.ts), written by diffs:
//   * enter: the section is (re)set to its defaults — a fresh Godot phase Node;
//   * exit: the section is removed — the Node is queue_free'd.
// BasePhase.execute_action is the core pipeline (core/pipeline.ts).
//
// The window queue and event windows (checklist 2.8) are src/engine/windows:
// a phase wrapped with withStratagemWindows gets them; codex start-of-phase
// entries are queued there (an unwrapped handler still raises
// UnportedRuleError for them). Not here: the Custodes start-of-phase rule
// window and the T09 "has acted" signal.

import type { Change } from '../core/diff.ts';
import type { Action, EngineContext, PhaseHandler, PhaseStepResult, ProcessResult, State, Validation } from '../core/registry.ts';
import type { Tx } from '../core/tx.ts';
import { GodotRng, DEFAULT_INC } from '../rng/pcg32.ts';
import type { RngState } from './state-types.ts';
import { unported } from './unported.ts';

export type Dict = { [key: string]: any };

const hasOwn = (o: unknown, k: string): boolean => typeof o === 'object' && o !== null && Object.prototype.hasOwnProperty.call(o, k);

// ── GameState / BasePhase accessors ─────────────────────────────────────

/** BasePhase.get_current_player() == GameState.get_active_player(). */
export function currentPlayer(state: State): number {
  return Number(state.meta?.active_player);
}

/** BasePhase.get_unit(unit_id): {} when missing. */
export function getUnit(state: State, unitId: string): Dict {
  const units = state.units ?? {};
  return hasOwn(units, unitId) ? (units[unitId] as Dict) : {};
}

export function isEmpty(d: unknown): boolean {
  return d === null || d === undefined || (typeof d === 'object' && Object.keys(d as object).length === 0);
}

/** BasePhase._is_unit_destroyed_check. */
export function isUnitDestroyedCheck(unit: Dict): boolean {
  const models = (unit.models ?? []) as Dict[];
  if (models.length === 0) return true;
  return !models.some((m) => (m.alive ?? true) !== false);
}

/** BasePhase.get_units_for_player(player, include_destroyed). Godot compares owner with ==. */
export function unitsForPlayer(state: State, player: number, includeDestroyed = false): Array<[string, Dict]> {
  const out: Array<[string, Dict]> = [];
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const u = units[id] as Dict;
    if ((u.owner ?? 0) != player) continue;
    if (!includeDestroyed && isUnitDestroyedCheck(u)) continue;
    out.push([id, u]);
  }
  return out;
}

/** BasePhase.get_deployment_zone_for_player / GameState.get_deployment_zone_for_player: {} when missing. */
export function deploymentZoneForPlayer(state: State, player: number): Dict {
  for (const z of (state.board?.deployment_zones ?? []) as Dict[]) {
    if ((z.player ?? 0) == player) return z;
  }
  return {};
}

/** Godot `x != null` on a Dictionary value (missing key reads null). */
export function notNull(v: unknown): boolean {
  return v !== null && v !== undefined;
}

/** GDScript `str(x)` for the ids and names the phases format. */
export function gdStr(v: unknown): string {
  return v === null || v === undefined ? '<null>' : String(v);
}

// ── phase-local state (state.phase_state.<section>) ─────────────────────

/** The live phase_state section (read-only view; write through diffs). */
export function local<T>(state: State, section: string): T {
  return (state.phase_state?.[section] ?? {}) as T;
}

export function localPath(section: string, field?: string): string {
  return field === undefined ? `phase_state.${section}` : `phase_state.${section}.${field}`;
}

/** A diff setting one field of the section. */
export function setLocal(section: string, field: string, value: unknown): Change {
  return { op: 'set', path: localPath(section, field), value };
}

/** A deep copy of a JSON value. */
export function clone<T>(v: T): Dict {
  return JSON.parse(JSON.stringify(v)) as Dict;
}

// ── persistent RNG streams (port-inventory §6 N6) ───────────────────────

/** A GodotRng as JSON (decimal strings: 64-bit values do not fit a JSON number). */
export function saveRng(rng: GodotRng): RngState {
  const inc = (BigInt(rng.ih) << 32n) | BigInt(rng.il);
  return { seed: rng.seed.toString(), state: rng.state.toString(), inc: inc.toString() };
}

/** The generator a saved RngState describes, positioned where it was saved. */
export function loadRng(s: RngState): GodotRng {
  const rng = new GodotRng(BigInt(s.seed));
  const defaultInc = ((DEFAULT_INC << 1n) | 1n) & ((1n << 64n) - 1n);
  if (BigInt(s.inc) !== defaultInc) throw new Error(`loadRng: non-default inc ${s.inc}`);
  rng.state = BigInt(s.state);
  return rng;
}

/** `action.get("payload", {}).get("rng_seed", -1)` as Godot's typed int. */
export function payloadRngSeed(action: Action): number {
  const p = action.payload;
  if (p === null || typeof p !== 'object' || Array.isArray(p)) return -1;
  const s = (p as Dict).rng_seed;
  return s === undefined || s === null ? -1 : Math.trunc(Number(s));
}

// ── BasePhase.enter_phase / exit_phase codex sites ─────────────────────

/**
 * BasePhase.enter_phase (BasePhase.gd:76-110), before the phase's own
 * _on_phase_enter: codex start-of-phase entries are event windows (2.8).
 */
export function baseEnter(ctx: EngineContext, state: State, tx: Tx, phase: number): void {
  const env = { ctx, state };
  // SMDetachmentsB.on_phase_enter (Tactical Insight doctrine sync, BasePhase.gd:90): Godot runs it
  // after the Custodes / SW / SMDetachmentsA entries (none reads doctrines) and before the SM
  // modules' entries that may; here before all of them.
  if (ctx.codex.has('on_phase_enter')) tx.apply('phase_enter', ctx.codex.each('on_phase_enter', env, phase));
  if (ctx.codex.has('phase_start_entries')) {
    // BasePhase.gd:83-100: each module sees the entries queued so far (no player queued twice).
    const deferred = state.phase_state?.base?._ev_deferred;
    const entries = ctx.codex.accumulate('phase_start_entries', env, phase, Array.isArray(deferred) ? deferred : []) as unknown[];
    // Queued as event windows when the phase runs the window framework
    // (src/engine/windows/handler.ts resets phase_state.base before this and
    // flushes after the phase's own entry); otherwise nothing would open them.
    if (entries.length > 0) {
      if (!Array.isArray(deferred)) unported('2.8 event windows', 'BasePhase.enter_phase phase_start_entries', `${entries.length} start-of-phase window(s) for phase ${phase} (handler not wrapped by withStratagemWindows)`);
      tx.apply('phase_enter', [{ op: 'set', path: 'phase_state.base._ev_deferred', value: [...deferred, ...entries] }]);
    }
  }
}

/** BasePhase.exit_phase (BasePhase.gd:112-123), after the phase's own _on_phase_exit. */
export function baseExit(ctx: EngineContext, state: State, tx: Tx, phase: number): void {
  const env = { ctx, state };
  if (ctx.codex.has('on_phase_exit')) tx.apply('phase_exit', ctx.codex.each('on_phase_exit', env, phase));
  if (ctx.codex.has('on_phase_end')) tx.apply('phase_exit', ctx.codex.each('on_phase_end', env, phase));
}

/** BasePhase.validate_action: DEBUG_MOVE needs DebugManager, which the engine never has. */
export function baseValidate(action: Action): Validation | null {
  if (String(action.type ?? '') === 'DEBUG_MOVE') {
    return { valid: false, reason: 'Debug mode not active', errors: ['Debug mode must be active to use DEBUG_MOVE'] };
  }
  return null;
}

/** GameState.apply_state_changes inside process_action (`get_parent().apply_state_changes(changes)`). */
export function midApply(tx: Tx, changes: Change[]): void {
  tx.apply('mid_action', changes);
}

/** BasePhase.create_result(success, changes, error). */
export function createResult(success: boolean, changes: Change[] = [], error = ''): ProcessResult {
  return success ? { success: true, changes } : { success: false, error };
}

// ── handler builder ─────────────────────────────────────────────────────

export interface SetupPhaseSpec {
  phase: number;
  /** phase_type BasePhase.enter_phase sees (default: phase). */
  basePhaseType?: number;
  /** phase_state section owned by the phase (null: none). */
  section: string | null;
  /** Section value on entry (a fresh Godot Node). */
  defaults?: () => Dict;
  actionTypes: readonly string[];
  /** The phase's _on_phase_enter. */
  onEnter?(ctx: EngineContext, state: State, tx: Tx): PhaseStepResult | void;
  /** The phase's _on_phase_exit. */
  onExit?(ctx: EngineContext, state: State, tx: Tx): void;
  validate(ctx: EngineContext, state: State, action: Action): Validation;
  process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult;
  shouldComplete?(ctx: EngineContext, state: State): boolean;
  /**
   * The phase's get_available_actions (Godot parity; the AI driver / board duck-type `handler.availableActions`).
   * Optional: the main-turn phases built on this builder (MOVEMENT, CHARGE, SCORING) set theirs on the
   * exported object after withStratagemWindows (the wrapper does not forward extra fields).
   */
  availableActions?(ctx: EngineContext, state: State): Dict[];
}

/** A setup PhaseHandler: carries the phase's get_available_actions. */
export type SetupPhaseHandler = PhaseHandler & { availableActions(ctx: EngineContext, state: State): Dict[] };

/** A PhaseHandler with BasePhase's enter/exit/validate around the phase's own. */
export function setupPhaseHandler(spec: SetupPhaseSpec & { availableActions(ctx: EngineContext, state: State): Dict[] }): SetupPhaseHandler;
export function setupPhaseHandler(spec: SetupPhaseSpec): PhaseHandler;
export function setupPhaseHandler(spec: SetupPhaseSpec): PhaseHandler {
  const handler: PhaseHandler & { availableActions?: SetupPhaseSpec['availableActions'] } = {
    phase: spec.phase,
    actionTypes: new Set(spec.actionTypes),
    enter(ctx, state, tx) {
      if (spec.section !== null) tx.apply('phase_enter', [{ op: 'set', path: localPath(spec.section), value: spec.defaults ? spec.defaults() : {} }]);
      baseEnter(ctx, state, tx, spec.basePhaseType ?? spec.phase);
      return spec.onEnter?.(ctx, state, tx);
    },
    exit(ctx, state, tx) {
      spec.onExit?.(ctx, state, tx);
      baseExit(ctx, state, tx, spec.phase);
      if (spec.section !== null && hasOwn(state.phase_state, spec.section)) tx.apply('phase_exit', [{ op: 'remove', path: localPath(spec.section) }]);
    },
    validate(ctx, state, action) {
      return baseValidate(action) ?? spec.validate(ctx, state, action);
    },
    process: spec.process,
    shouldComplete: spec.shouldComplete,
  };
  // Only when the spec has one: an own `availableActions: undefined` would change the duck-type.
  if (spec.availableActions) handler.availableActions = spec.availableActions;
  return handler;
}

/** A handler-local `emit_signal("phase_completed")` inside process_action: complete now (nested), like Godot. */
export const COMPLETE_NOW = 'complete_now' as const;
