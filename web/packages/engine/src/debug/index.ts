// Engine debug API: `window.__game` (Phase 7, plan §4: replace the godot-mcp bridge
// with Playwright MCP plus an engine debug API). A tiny, dependency-free facade over
// one engine context + game state that any page (or Node test) can install, so a
// browser automation (Playwright MCP's browser_evaluate, page.evaluate) can read the
// game, list and validate actions, dispatch them and check state hashes, the way
// the bridge's get_board_state / get_legal_actions / dispatch_action /
// execute_script did for Godot. Docs: ../../docs/debug-api.md.
//
// Every value it returns is plain JSON (deep copies), so it crosses
// page.evaluate unchanged and a caller can never mutate the live state by
// accident; the only writes go through dispatch / start / undo (the engine
// pipeline, with undo records).

import { dispatch as coreDispatch, startPhase, undo as coreUndo } from '../core/pipeline.ts';
import type { DispatchResult } from '../core/pipeline.ts';
import type { Action, EngineContext, State } from '../core/registry.ts';
import { computeExtendedStateHash, computeStateHash } from '../state/hash.ts';
import { sanitizeForJson } from '../state/serializer.ts';
import { gameEndHandled, isGameComplete } from '../core/queries.ts';
import { PHASE_NAMES, Phase } from '../state/schema.ts';
import { commandAvailableActions } from '../phases/command/actions.ts';
import { chargeAvailableActions } from '../phases/charge/phase.ts';
import { deploymentAvailableActions, firstTurnAvailableActions, formationsAvailableActions, rollOffAvailableActions } from '../phases/setup/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- game state and actions are untyped JSON
type Dict = { [key: string]: any };

export type AvailableActionsFn = (ctx: EngineContext, state: State) => Dict[];

/** The engine's own available-actions sources (what the AI driver also falls back on). */
const ENGINE_AVAILABLE: ReadonlyMap<number, AvailableActionsFn> = new Map<number, AvailableActionsFn>([
  [Phase.FORMATIONS, (ctx, state) => formationsAvailableActions(ctx, state)],
  [Phase.DEPLOYMENT, (_ctx, state) => deploymentAvailableActions(state)],
  [Phase.ROLL_OFF, (_ctx, state) => rollOffAvailableActions(state)],
  [Phase.FIRST_TURN_ROLLOFF, (_ctx, state) => firstTurnAvailableActions(state)],
  [Phase.COMMAND, (ctx, state) => commandAvailableActions(ctx, state)],
  [Phase.CHARGE, (ctx, state) => chargeAvailableActions(ctx, state)],
]);

export interface GameDebugOptions {
  ctx: EngineContext;
  /** The live state, or a getter (a page whose state object is replaced, e.g. on load). */
  state: State | (() => State);
  /**
   * PhaseManager.get_available_actions for phases the engine does not list itself
   * (e.g. @w40k/ai's driver availableActions, which adds the AI's movement source).
   * Default: the phase handler's availableActions, else the engine's per-phase lists.
   */
  availableActions?: AvailableActionsFn;
  /** The dispatch the page uses (e.g. a network-routed one). Default: the core pipeline. */
  dispatch?: (action: Action) => DispatchResult;
  /** Entries kept in history() (oldest dropped). Default 1000. */
  historyLimit?: number;
}

export interface DebugDispatchResult {
  success: boolean;
  failure?: string;
  error?: string;
  errors?: string[];
  /** meta.phase when dispatched, and after. */
  phase: number;
  phase_after: number;
  /** The action as recorded (player filled in), on success. */
  action?: Dict;
  /** The phase handler's result (dice, prompts, ...). */
  result?: Dict;
  /** Number of state changes applied, and the changes themselves. */
  change_count: number;
  changes: Dict[];
  events: Dict[];
  /** NetworkManager.compute_state_hash after the action. */
  hash: number;
}

export interface HistoryEntry {
  index: number;
  kind: 'dispatch' | 'start' | 'undo';
  action: Dict | null;
  success: boolean;
  error?: string;
  phase: number;
  phase_after: number;
  hash_after: number;
}

export interface GameDebug {
  readonly version: 1;
  /** A deep copy of the whole state (GameState.create_snapshot). */
  state(): Dict;
  /** A deep copy of one dotted path ("units.U_X.flags", "meta.phase"); undefined when absent. */
  get(path: string): unknown;
  /** Where the game is: phase int and name, battle round, active player, game over. */
  phase(): { phase: number; name: string; battle_round: number; active_player: number; game_over: boolean };
  /** PhaseManager.get_available_actions(); {error} when no source lists actions for this phase. */
  availableActions(): Dict[] | { error: string };
  /** The checks dispatch runs before processing, with no state change. */
  validate(action: Dict): { valid: boolean; errors: string[]; failure?: string };
  /** Run one action through the engine pipeline. */
  dispatch(action: Dict): DebugDispatchResult;
  /** Enter meta.phase (a new game or a loaded state): PhaseManager's opening transition. */
  start(): DebugDispatchResult;
  /** Undo the newest dispatch / start still on the undo stack; false when there is none. */
  undo(): boolean;
  /** NetworkManager.compute_state_hash (the replay oracles' hash). */
  hash(): number;
  /** The bundles' extended_state_hash (board, missions, stratagems, ability managers). */
  extendedHash(): number;
  /** What happened through this API, oldest first (deep copies). */
  history(): HistoryEntry[];
}

/** NetworkManager.compute_state_hash / the extended hash (as replay/replayer.ts stateHash / extendedStateHash). */
const stateHash = (s: State): number => computeStateHash(sanitizeForJson(s) as Dict);
const extendedStateHash = (s: State): number => computeExtendedStateHash(sanitizeForJson(s) as Dict);

const plain = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

function readPath(state: State, path: string): unknown {
  let cur: unknown = state;
  for (const part of path.split('.').filter((p) => p !== '')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = Array.isArray(cur) && /^\d+$/.test(part) ? (cur as unknown[])[Number(part)] : (cur as Dict)[part];
  }
  return cur;
}

/** Build the debug API over one engine context and state. */
export function createGameDebug(o: GameDebugOptions): GameDebug {
  const live = (): State => (typeof o.state === 'function' ? (o.state as () => State)() : o.state);
  const limit = o.historyLimit ?? 1000;
  const log: HistoryEntry[] = [];
  const undoStack: DispatchResult[] = [];
  let index = 0;
  const record = (e: Omit<HistoryEntry, 'index'>): void => {
    log.push({ index: index++, ...e });
    while (log.length > limit) log.shift();
  };
  const toDebug = (r: DispatchResult, state: State): DebugDispatchResult => {
    const out: DebugDispatchResult = {
      success: r.success, phase: r.phase, phase_after: Number(state.meta?.phase ?? -1),
      change_count: r.changes.length, changes: plain(r.changes) as Dict[], events: plain(r.events) as Dict[], hash: stateHash(state),
    };
    if (r.failure !== undefined) out.failure = r.failure;
    if (r.error !== undefined) out.error = r.error;
    if (r.errors !== undefined) out.errors = [...r.errors];
    if (r.action !== undefined) out.action = plain(r.action) as Dict;
    if (r.result !== undefined) out.result = plain(r.result) as Dict;
    return out;
  };

  return {
    version: 1,
    state: () => plain(live()) as Dict,
    get: (path) => plain(readPath(live(), path)),
    phase: () => {
      const m = live().meta ?? {};
      const phase = Math.trunc(Number(m.phase ?? -1));
      return {
        phase, name: PHASE_NAMES[phase] ?? String(phase), battle_round: Math.trunc(Number(m.battle_round ?? 0)),
        active_player: Math.trunc(Number(m.active_player ?? 0)), game_over: gameEndHandled(live()) || isGameComplete(live()),
      };
    },
    availableActions: () => {
      const state = live();
      const phase = Math.trunc(Number(state.meta?.phase ?? -1));
      try {
        if (o.availableActions !== undefined) return plain(o.availableActions(o.ctx, state));
        const h = o.ctx.registry.get(phase) as unknown as { availableActions?: AvailableActionsFn } | undefined;
        if (h !== undefined && typeof h.availableActions === 'function') return plain(h.availableActions(o.ctx, state));
        const f = ENGINE_AVAILABLE.get(phase);
        if (f !== undefined) return plain(f(o.ctx, state));
        return { error: `no available-actions source for phase ${PHASE_NAMES[phase] ?? phase} (pass availableActions, e.g. @w40k/ai's driver availableActions)` };
      } catch (e) {
        return { error: `${(e as Error).name}: ${(e as Error).message}` };
      }
    },
    validate: (action) => {
      const state = live();
      const phase = Number(state.meta?.phase);
      const handler = o.ctx.registry.get(phase);
      if (handler === undefined) return { valid: false, failure: 'no_handler', errors: [`no handler for phase ${phase}`] };
      const type = String(action.type ?? '');
      if (!handler.actionTypes.has(type)) return { valid: false, failure: 'unported_action', errors: [`action ${type} is not ported for phase ${phase}`] };
      const v = handler.validate(o.ctx, state, { ...action } as Action);
      if (v.valid) return { valid: true, errors: [] };
      const errors = v.errors ?? [];
      return { valid: false, failure: 'invalid', errors: errors.length > 0 ? [...errors] : [v.reason ?? 'Action not allowed'] };
    },
    dispatch: (action) => {
      const state = live();
      const a = plain(action) as Action;
      const r = o.dispatch !== undefined ? o.dispatch(a) : coreDispatch(o.ctx, state, a);
      undoStack.push(r);
      const out = toDebug(r, state);
      record({ kind: 'dispatch', action: a, success: r.success, ...(r.error !== undefined ? { error: r.error } : {}), phase: r.phase, phase_after: out.phase_after, hash_after: out.hash });
      return out;
    },
    start: () => {
      const state = live();
      const r = startPhase(o.ctx, state);
      undoStack.push(r);
      const out = toDebug(r, state);
      record({ kind: 'start', action: null, success: r.success, phase: r.phase, phase_after: out.phase_after, hash_after: out.hash });
      return out;
    },
    undo: () => {
      const r = undoStack.pop();
      if (r === undefined) return false;
      const state = live();
      const before = Number(state.meta?.phase ?? -1);
      coreUndo(state, r);
      record({ kind: 'undo', action: null, success: true, phase: before, phase_after: Number(state.meta?.phase ?? -1), hash_after: stateHash(state) });
      return true;
    },
    hash: () => stateHash(live()),
    extendedHash: () => extendedStateHash(live()),
    history: () => plain(log),
  };
}

/**
 * Install the API as `target[name]` (default `globalThis.__game`, i.e. `window.__game`
 * in a page) and return it. A page calls this once it has its engine context and state.
 */
export function installGameDebug(api: GameDebug, target: object = globalThis, name = '__game'): GameDebug {
  Object.defineProperty(target, name, { value: api, configurable: true, writable: true, enumerable: false });
  return api;
}
