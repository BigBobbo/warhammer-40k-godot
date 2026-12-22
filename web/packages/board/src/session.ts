// A live game on the engine in the browser (or Node): createEngineContext from
// @w40k/engine/engine-context (browser-safe; tables from engineDataFromJson),
// dispatch through the real pipeline, validate with the phase handler, trial
// a sequence on a scratch copy (drag preview), undo = rebuild from the entry
// state + the action history (deterministic: same seeds, same decisions).

import { dispatch } from '@w40k/engine/core';
import type { DispatchResult } from '@w40k/engine/core';
import type { EngineContext } from '@w40k/engine/engine';
import { createEngineContext, fromBundle } from '@w40k/engine/engine-context';
import { primeSecondaryRng } from '@w40k/engine/missions/secondary';
import { SeedSource } from '@w40k/engine/rng';
import { computeStateHash } from '@w40k/engine/state';
import { stateBeforeAction } from './bundle.ts';
import type { BundleLike } from './bundle.ts';

type Dict = { [key: string]: any };
export type EngineTables = Parameters<typeof createEngineContext>[0];

/** How to build the context at the session's entry, or at a later RNG counter / decision cursor (trials). */
export type ContextFactory = (at?: { counter: number; cursor: number; prime: boolean }) => EngineContext;

export interface HistoryEntry {
  /** The action as dispatched. */
  action: Dict;
  /** The action as the engine recorded it (player, _log_text). */
  recorded: Dict;
  /** computeStateHash after it. */
  hash: number;
}

export interface Verdict {
  valid: boolean;
  /** The engine's reason (validate errors / failure), '' when valid. */
  reason: string;
  /** Index in the sequence of the action that failed (trial), -1 when valid. */
  failedAt: number;
}

const clone = <T>(v: T): T => structuredClone(v);

/** What a dispatch reports back: a networked session may only know it was sent (success, no result yet). */
export interface DispatchOutcome {
  success: boolean;
  error?: string;
  result?: Dict;
}

/**
 * What BoardUI drives: LiveSession (in-process engine) or an adapter over a
 * networked game (@w40k/net: the room applies the actions; `pending` while
 * results are in flight, no undo). The UI re-renders on every change it makes
 * and when the host calls BoardUI.render() (e.g. on each room result).
 */
export interface BoardSession {
  readonly state: Dict;
  /** The engine context the UI queries with (available actions, targets, validate / trial); a networked session's scratch context. */
  readonly ctx: EngineContext;
  readonly hash: number;
  readonly phase: number;
  readonly history: readonly HistoryEntry[];
  validate(action: Dict): Verdict;
  trial(actions: Dict[]): Verdict;
  dispatch(action: Dict): DispatchOutcome;
  /** valid = applied (local) or sent (networked: the state changes when the results arrive). */
  dispatchAll(actions: Dict[]): Verdict;
  undo(n?: number): void;
  /** false: no undo (networked); default true. */
  readonly canUndo?: boolean;
  /** true while sent actions have not come back. */
  readonly pending?: boolean;
}

export class LiveSession implements BoardSession {
  readonly canUndo = true;
  readonly pending = false;
  readonly entry: Dict;
  readonly entryHash: number;
  state: Dict;
  ctx: EngineContext;
  history: HistoryEntry[] = [];
  readonly #make: ContextFactory;

  constructor(entry: Dict, make: ContextFactory) {
    this.entry = clone(entry);
    this.entryHash = computeStateHash(this.entry as never);
    this.#make = make;
    this.state = clone(entry);
    this.ctx = make();
  }

  get phase(): number {
    return Number(this.state.meta?.phase ?? -1);
  }

  get hash(): number {
    return computeStateHash(this.state as never);
  }

  /** The phase handler's verdict on `action` in the current state (no state change). */
  validate(action: Dict): Verdict {
    return verdict(this.ctx, this.state, action);
  }

  /** Dispatch for real; recorded in the history on success. */
  dispatch(action: Dict): DispatchResult {
    const r = dispatch(this.ctx, this.state as never, action as never);
    if (r.success) this.history.push({ action: clone(action), recorded: clone((r.action ?? action) as Dict), hash: this.hash });
    return r;
  }

  /** Dispatch a sequence; stops at (and rolls back to before) the first failure. */
  dispatchAll(actions: Dict[]): Verdict {
    const t = this.trial(actions);
    if (!t.valid) return t;
    const n = this.history.length;
    for (let i = 0; i < actions.length; i++) {
      const r = this.dispatch(actions[i]);
      if (!r.success) {
        this.#rebuild(n);
        return { valid: false, reason: r.error ?? 'failed', failedAt: i };
      }
    }
    return { valid: true, reason: '', failedAt: -1 };
  }

  /** Run `actions` on a scratch copy (fresh context at the current RNG counter / decision cursor): would they all go through? */
  trial(actions: Dict[]): Verdict {
    const state = clone(this.state);
    const ctx = this.#make({ counter: this.ctx.seeds.counter, cursor: cursorOf(this.ctx), prime: false });
    for (let i = 0; i < actions.length; i++) {
      const v = verdict(ctx, state, actions[i]);
      if (!v.valid) return { ...v, failedAt: i };
      const r = dispatch(ctx, state as never, actions[i] as never);
      if (!r.success) return { valid: false, reason: r.error ?? 'failed', failedAt: i };
    }
    return { valid: true, reason: '', failedAt: -1 };
  }

  /** Undo the last `n` actions: rebuild from the entry state and the rest of the history. */
  undo(n = 1): void {
    this.#rebuild(Math.max(0, this.history.length - n));
  }

  #rebuild(keep: number): void {
    const replay = this.history.slice(0, keep);
    this.state = clone(this.entry);
    this.ctx = this.#make();
    this.history = [];
    for (const h of replay) {
      const r = this.dispatch(h.action);
      if (!r.success) throw new Error(`undo: rebuilding ${String(h.action.type)} failed: ${r.error}`);
    }
  }
}

function cursorOf(ctx: EngineContext): number {
  const d = (ctx as unknown as { windowDecider?: { next?: number } | null }).windowDecider;
  return typeof d?.next === 'number' ? d.next : 0;
}

function verdict(ctx: EngineContext, state: Dict, action: Dict): Verdict {
  const phase = Number(state.meta?.phase ?? -1);
  const h = ctx.registry.get(phase);
  if (!h) return { valid: false, reason: `no engine handler for phase ${phase}`, failedAt: -1 };
  const type = String(action.type ?? '');
  if (!h.actionTypes.has(type)) return { valid: false, reason: `${type} is not ported for this phase`, failedAt: -1 };
  const v = h.validate(ctx, state as never, action as never);
  if (v.valid) return { valid: true, reason: '', failedAt: -1 };
  const errs = (v.errors ?? []) as string[];
  return { valid: false, reason: errs.length > 0 ? errs.join(', ') : String(v.reason ?? 'not allowed'), failedAt: -1 };
}

/**
 * A live session continuing a recorded game just before action `k` (1-based):
 * Godot's state there (recorded diffs), its test-seed RNG counter, AI window
 * decision cursor and secondary-deck RNG — what segment replay uses, so
 * re-dispatching the recorded actions reproduces Godot's hashes.
 */
export function liveSessionFromBundle(bundle: BundleLike & Dict, data: EngineTables, k: number): LiveSession {
  const source = fromBundle(bundle, 'board');
  const step = source.steps.findIndex((s) => s.kind === 'action' && s.actionIndex === k - 1);
  if (step < 0) throw new Error(`no action ${k} in the bundle`);
  const prev = step > 0 ? source.steps[step - 1] : undefined;
  const counter0 = prev?.rngCounterAfter ?? source.rng?.counter ?? 0;
  const cursor0 = prev?.aiWindowDecisionsAt ?? 0;
  const entry = stateBeforeAction(bundle, k);
  const make: ContextFactory = (at) => {
    const counter = at?.counter ?? counter0;
    const seeds = source.rng ? new SeedSource({ testModeSeed: source.rng.testModeSeed, counter }) : new SeedSource();
    const ctx = createEngineContext(data, { ...source, initialState: entry }, { seeds }, { windowDecisionCursor: at?.cursor ?? cursor0 });
    if ((at?.prime ?? true) && source.rng && source.hasRecordedDiffs) primeSecondaryRng(ctx, source, step - 1, source.rng.testModeSeed);
    return ctx;
  };
  return new LiveSession(entry, make);
}
