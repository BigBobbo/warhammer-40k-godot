// A live game on the engine in the browser (or Node): createEngineContext from
// @w40k/engine/engine-context (browser-safe; tables from engineDataFromJson),
// dispatch through the real pipeline, validate with the phase handler, trial
// a sequence on a scratch copy (drag preview), undo = rebuild from the entry
// state + the action history (deterministic: same seeds, same decisions).

import { dispatch, Tx } from '@w40k/engine/core';
import type { DispatchResult } from '@w40k/engine/core';
import type { EngineContext } from '@w40k/engine/engine';
import { createEngineContext, fromBundle } from '@w40k/engine/engine-context';
import { primeSecondaryRng } from '@w40k/engine/missions/secondary';
import { SeedSource } from '@w40k/engine/rng';
import { computeStateHash } from '@w40k/engine/state';
import type { ReplaySource } from '@w40k/engine/replay';
import { entryDecisionCursor, warmEntryBeforeAction } from '@w40k/engine/replay/warm-entry';
import type { SegmentEntry, SegmentOptions } from '@w40k/engine/replay/warm-entry';
import { phaseBoundary, stateBeforeAction } from './bundle.ts';
import type { BundleLike } from './bundle.ts';
import type { GameLogLine } from './flows.ts';
import type { AvailableActions } from './actions.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };
export type EngineTables = Parameters<typeof createEngineContext>[0];

/** Work run on the entry state with the fresh context, before any action. */
export type Prologue = (ctx: EngineContext, state: Dict) => void;

export interface LiveSessionOptions {
  /**
   * 'recorded' (default): the bundle's seats (AI seats answer stratagem windows
   * with the recorded decisions, as segment replay); 'human': nobody is an AI —
   * windows pause the phase for USE_ / DECLINE_WINDOW_STRATAGEM (the UI's prompts).
   */
  seats?: 'recorded' | 'human';
  /**
   * Re-run the phase handler's enter() on Godot's entry state (RNG counter and
   * decision cursor restored) when action k is the first of its phase: it rebuilds
   * the TS-only phase locals (phase_state.fight, charge, ...) the recording cannot
   * carry; Godot-visible writes are idempotent there (the state hash is unchanged).
   * Default true.
   */
  reenterPhase?: boolean;
  /** Scenario edit of Godot's entry state before anything runs (tests / demos: e.g. attach a character). Breaks hash parity with the recording. */
  editEntry?: (state: Dict) => void;
  /**
   * Dispatch the recorded actions k .. replayTo - 1 after the entry (into the
   * history, so Undo can go back past them): a session "at" a mid-phase action
   * whose phase locals only the engine can build (MOVEMENT active moves, ...).
   * Stops quietly at the first refused action.
   */
  replayTo?: number;
  /**
   * Enter warm (Y3's warmEntryBeforeAction, `@w40k/engine/replay/warm-entry`, browser-safe): Godot's state
   * before action k with the running phase's members rebuilt (phase_state, incl. windows already answered),
   * so a session at a mid-phase action (g28 #440 FIGHT PILE_IN) offers what Godot offered and the recorded
   * actions continue hash-exact. No re-entry prologue runs (the members are built).
   */
  warm?: boolean;
  /** warm's segment options (e.g. beforeAction: the replayer's Godot UI effects). Its ctxFor is the board's. */
  warmOptions?: Omit<SegmentOptions, 'ctxFor' | 'data'>;
}


/** How to build the context at the session's entry, or at a later RNG counter / decision cursor (trials). */
export type ContextFactory = (at?: { counter: number; cursor: number; prime: boolean }) => EngineContext;

export interface HistoryEntry {
  /** The action as dispatched. */
  action: Dict;
  /** The action as the engine recorded it (player, _log_text). */
  recorded: Dict;
  /** computeStateHash after it. */
  hash: number;
  /** The seat that sent it (a room's result `by`; NetBoardSession), when known. */
  by?: number;
  /** Its phase_signal events (UI signals such as ShootingPhase.ai_shooting_visual), when it raised any. */
  signals?: Dict[];
  /**
   * What the Game Log / Dice log show for it, kept with the step (a host that redraws later, e.g. a hot-seat screen
   * showing the other seat, still has it): the dispatch's engine events, its phase result's dice (ProcessResult.dice)
   * and the round / phase it left the game in.
   */
  log?: StepLog;
}

/** The phase_signal events of one dispatch (kept on its history entry: lastEvents only holds the last dispatch's). */
export function phaseSignals(events: readonly unknown[] | undefined): Dict[] | undefined {
  const out = ((events ?? []) as Dict[]).filter((e) => e && e.type === 'phase_signal');
  return out.length > 0 ? out : undefined;
}

/** HistoryEntry.log. */
export interface StepLog {
  /** The step's Game Log events (game_log, game_log_entry, stratagem_used, the game_event_log signal); not every event. */
  events: readonly Dict[];
  dice?: readonly Dict[];
  round: number;
  phase: number;
}

/**
 * A step's StepLog from its events, phase result and the state after it. Its dice are what Godot's dice log receives:
 * the phase's dice_rolled signals in order (ShootingController / FightController._on_dice_rolled: the shooting phase's
 * phase_signal 'dice_rolled', the charge / fight / command phases' dice_rolled events), which carry the defender's
 * save rolls too; a step that signalled none falls back to its result's `dice` (ProcessResult.dice).
 */
export function stepLog(events: readonly unknown[] | undefined, result: unknown, state: Dict): StepLog {
  const signalled: Dict[] = [];
  for (const e of (events ?? []) as Dict[]) {
    if (e === null || typeof e !== 'object') continue;
    if (e.type === 'dice_rolled' && e.dice !== null && typeof e.dice === 'object') signalled.push(e.dice as Dict);
    else if (e.type === 'phase_signal' && e.name === 'dice_rolled' && e.data !== null && typeof e.data === 'object') signalled.push(e.data as Dict);
  }
  const dice = signalled.length > 0 ? signalled : result !== null && typeof result === 'object' && Array.isArray((result as Dict).dice) ? ((result as Dict).dice as Dict[]) : [];
  // only the events the logs read (Z2: a game's history is kept whole, so not every event payload): the Game Log lines
  // (game_log / game_log_entry / the charge phase's game_event_log signal) and the stratagem uses
  const kept = ((events ?? []) as Dict[]).filter((e) => e !== null && typeof e === 'object' && (e.type === 'game_log' || e.type === 'game_log_entry' || e.type === 'stratagem_used' || (e.type === 'phase_signal' && e.name === 'game_event_log')));
  return { events: kept, ...(dice.length > 0 ? { dice } : {}), round: Number(state.meta?.battle_round ?? 0), phase: Number(state.meta?.phase ?? 0) };
}

export interface Verdict {
  valid: boolean;
  /** The engine's reason (validate errors / failure), '' when valid. */
  reason: string;
  /** Index in the sequence of the action that failed (trial), -1 when valid. */
  failedAt: number;
}

/** A trial's verdict and the scratch state / context it left (never the session's own). */
export interface TrialState {
  verdict: Verdict;
  state: Dict;
  ctx: EngineContext;
  /** The last dispatched action's own result (e.g. ork11e_reactive_move: the move panel's info), when the trial ran. */
  result?: Dict;
}

const clone = <T>(v: T): T => structuredClone(v);

/** What a dispatch reports back: a networked session may only know it was sent (success, no result yet). */
export interface DispatchOutcome {
  success: boolean;
  error?: string;
  result?: Dict;
  /** Engine events of the dispatch (decision_required, dice_rolled, ...), when known. */
  events?: readonly Dict[];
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
  /** The seat this session plays (a networked session: its player); undefined / 0 = every seat (hot-seat). */
  readonly seat?: number;
  /** The seat the room waits on (@w40k/net Room.waitingOn, sent with each result); undefined = not a room session. */
  readonly waitingOn?: number;
  readonly history: readonly HistoryEntry[];
  validate(action: Dict): Verdict;
  trial(actions: Dict[]): Verdict;
  /** trial(), plus the scratch state and context the actions leave (read-only previews: a move before it is begun). */
  trialState?(actions: Dict[]): TrialState;
  dispatch(action: Dict): DispatchOutcome;
  /** valid = applied (local) or sent (networked: the state changes when the results arrive). */
  dispatchAll(actions: Dict[]): Verdict;
  undo(n?: number): void;
  /** false: no undo (networked); default true. */
  readonly canUndo?: boolean;
  /**
   * Godot NetworkManager.is_networked(): a game played over the network (a remote peer). A session over a local
   * room (hot-seat, vs AI) has no undo but is not networked. Undefined: networked when canUndo is false.
   */
  readonly networked?: boolean;
  /** true while sent actions have not come back. */
  readonly pending?: boolean;
  /** Engine events of the last dispatch / dispatchAll (decision_required prompts come from here). */
  readonly lastEvents?: readonly Dict[];
  /**
   * The Game Log of every result this session saw, any seat's (networked: the AI's and the opponent's too),
   * oldest first. Absent: the board collects the lines of its own dispatches.
   */
  readonly gameLog?: ReadonlyArray<GameLogLine>;
  /** Each action's phase result of the last dispatch / dispatchAll, in order (the dice a drop rolled: move-end gambles). */
  readonly lastResults?: ReadonlyArray<{ action: Dict; result: Dict }>;
  /** Decisions a room asks THIS seat for (networked); answered with decide(). */
  openDecisions?(): ReadonlyArray<RoomDecision>;
  /** A networked room ended the game outside the engine (Godot _broadcast_game_over: a turn timeout, a concede); null while it goes on. */
  gameOver?(): { winner: number; reason: string } | null;
  decide?(id: string, action: Dict): void;
  /**
   * A free-placement session (the calc planner, PlannerSession): every unit on the table drags in MOVEMENT, whatever
   * the active player; there is no move budget readout (no trialState) and the session decides what a drop does.
   */
  readonly free?: boolean;
  /** The actions the panel lists, instead of the engine's availableActions (a planner lists none). */
  availableActions?(): AvailableActions;
}

/** A decision a networked room waits on (@w40k/net Decision). */
export interface RoomDecision {
  id: string;
  kind: string;
  /** The seat that decides. */
  player: number;
  /** The action's `player` (differs when the opponent decides for the drawer: A Tempting Target / Marked for Death). */
  actingPlayer?: number;
  phase?: number;
  data: Dict;
  /** Action types that answer it ([] = any). */
  responses: string[];
}

export class LiveSession implements BoardSession {
  readonly canUndo = true;
  readonly pending = false;
  /** Events of the last dispatch / dispatchAll. */
  lastEvents: Dict[] = [];
  lastResults: Array<{ action: Dict; result: Dict }> = [];
  #collect = false;
  readonly entry: Dict;
  readonly entryHash: number;
  state: Dict;
  ctx: EngineContext;
  history: HistoryEntry[] = [];
  readonly #make: ContextFactory;
  readonly #prologue: Prologue | undefined;

  /** `prologue` runs on every (re)build, after the context is made and before the history (e.g. rebuilding phase locals). */
  constructor(entry: Dict, make: ContextFactory, prologue?: Prologue) {
    this.entry = clone(entry);
    this.#make = make;
    this.#prologue = prologue;
    this.state = clone(entry);
    this.ctx = make();
    prologue?.(this.ctx, this.state);
    this.entryHash = computeStateHash(this.state as never);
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
    if (!this.#collect) this.lastResults = [];
    if (r.success) this.lastResults.push({ action, result: (r.result ?? {}) as Dict });
    if (this.#collect) this.lastEvents.push(...(r.events as unknown as Dict[]));
    else this.lastEvents = [...(r.events as unknown as Dict[])];
    if (r.success) {
      const signals = phaseSignals(r.events as unknown as Dict[]);
      this.history.push({ action: clone(action), recorded: clone((r.action ?? action) as Dict), hash: this.hash, ...(signals ? { signals } : {}), log: stepLog(r.events, r.result, this.state) });
    }
    return r;
  }

  /** Dispatch a sequence; stops at (and rolls back to before) the first failure. */
  dispatchAll(actions: Dict[]): Verdict {
    const t = this.trial(actions);
    if (!t.valid) return t;
    const n = this.history.length;
    this.lastEvents = [];
    this.lastResults = [];
    this.#collect = true;
    try {
      for (let i = 0; i < actions.length; i++) {
        const r = this.dispatch(actions[i]);
        if (!r.success) {
          this.#rebuild(n);
          return { valid: false, reason: r.error ?? 'failed', failedAt: i };
        }
      }
    } finally {
      this.#collect = false;
    }
    return { valid: true, reason: '', failedAt: -1 };
  }

  /** Run `actions` on a scratch copy (fresh context at the current RNG counter / decision cursor): would they all go through? */
  trial(actions: Dict[]): Verdict {
    return this.trialState(actions).verdict;
  }

  /** trial(), returning the scratch state / context too (what the actions leave, up to the first refused one). */
  trialState(actions: Dict[]): TrialState {
    const state = clone(this.state);
    const ctx = this.#make({ counter: this.ctx.seeds.counter, cursor: cursorOf(this.ctx), prime: false });
    let result: Dict | undefined;
    for (let i = 0; i < actions.length; i++) {
      const v = verdict(ctx, state, actions[i]);
      if (!v.valid) return { verdict: { ...v, failedAt: i }, state, ctx };
      const r = dispatch(ctx, state as never, actions[i] as never);
      if (!r.success) return { verdict: { valid: false, reason: r.error ?? 'failed', failedAt: i }, state, ctx };
      result = (r as Dict).result as Dict | undefined;
    }
    return { verdict: { valid: true, reason: '', failedAt: -1 }, state, ctx, result };
  }

  /** Undo the last `n` actions: rebuild from the entry state and the rest of the history. */
  undo(n = 1): void {
    this.#rebuild(Math.max(0, this.history.length - n));
  }

  #rebuild(keep: number): void {
    const replay = this.history.slice(0, keep);
    this.state = clone(this.entry);
    this.ctx = this.#make();
    this.#prologue?.(this.ctx, this.state);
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

/** The phase handler's verdict on `action` (no state change): unknown phase / unported type / validate errors. */
export function engineVerdict(ctx: EngineContext, state: Dict, action: Dict): Verdict {
  return verdict(ctx, state, action);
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
export function liveSessionFromBundle(bundle: BundleLike & Dict, data: EngineTables, k: number, opts: LiveSessionOptions = {}): LiveSession {
  const source = fromBundle(bundle, 'board');
  const step = source.steps.findIndex((s) => s.kind === 'action' && s.actionIndex === k - 1);
  if (step < 0) throw new Error(`no action ${k} in the bundle`);
  if (opts.warm) return replayAfter(warmSession(source, data, k, opts), bundle, k, opts);
  const prev = step > 0 ? source.steps[step - 1] : undefined;
  const counter0 = prev?.rngCounterAfter ?? source.rng?.counter ?? 0;
  const cursor0 = prev?.aiWindowDecisionsAt ?? 0;
  const entry = stateBeforeAction(bundle, k);
  opts.editEntry?.(entry);
  const make: ContextFactory = (at) => {
    const counter = at?.counter ?? counter0;
    const seeds = source.rng ? new SeedSource({ testModeSeed: source.rng.testModeSeed, counter }) : new SeedSource();
    const ctx = createEngineContext(data, { ...source, initialState: entry }, seatParts(opts, seeds) as never, { windowDecisionCursor: at?.cursor ?? cursor0 });
    if ((at?.prime ?? true) && source.rng && source.hasRecordedDiffs) primeSecondaryRng(ctx, source, step - 1, source.rng.testModeSeed);
    return ctx;
  };
  const firstOfPhase = k === 1 || phaseBoundary(bundle.actions[k - 2], bundle.actions[k - 1]);
  const prologue: Prologue | undefined = (opts.reenterPhase ?? true) && firstOfPhase
    ? (ctx, state) => {
        const h = ctx.registry.get(Number(state.meta?.phase ?? -1));
        if (!h?.enter) return;
        const counter = ctx.seeds.counter;
        const cursor = cursorOf(ctx);
        h.enter(ctx, state as never, new Tx(state as never));
        ctx.seeds.counter = counter;
        const d = (ctx as unknown as { windowDecider?: { next?: number } | null }).windowDecider;
        if (d && typeof d.next === 'number') d.next = cursor;
      }
    : undefined;
  return replayAfter(new LiveSession(entry, make, prologue), bundle, k, opts);
}

/** opts.replayTo: the recorded actions k .. replayTo - 1 dispatched into the history. */
function replayAfter(session: LiveSession, bundle: BundleLike & Dict, k: number, opts: LiveSessionOptions): LiveSession {
  for (let i = k - 1; i < Math.min(opts.replayTo ?? 0, bundle.actions.length + 1) - 1; i++) {
    const a: Dict = { ...(bundle.actions[i].action ?? {}) };
    delete a._replay_diffs;
    if (!session.dispatch(a).success) break;
  }
  return session;
}

/** Context parts for the session's seats. */
function seatParts(opts: LiveSessionOptions, seeds: SeedSource): Dict {
  return opts.seats === 'human' ? { seeds, seats: { isAi: () => false, networked: false } } : { seeds };
}

/**
 * The warm entry (opts.warm): its state, and contexts built the way segment replay's
 * segmentContext builds them (RNG counter at the entry, the AI window-decision cursor —
 * entryDecisionCursor's rule when the phase being left has no handler — and the secondary
 * deck stream primed at the entry step), over the board's tables.
 */
function warmSession(source: ReplaySource, data: EngineTables, k: number, opts: LiveSessionOptions): LiveSession {
  // recorded: the rebuild of the running phase replays Godot's answered windows with the recorded AI decisions (the
  // bundle's seats); the session then plays with opts.seats (human: windows prompt)
  const ctxAt = (entry: SegmentEntry, counter?: number, cursor?: number, prime = true, recorded = false): EngineContext => {
    const seeds = source.rng ? new SeedSource({ testModeSeed: source.rng.testModeSeed, counter: counter ?? entry.rngCounter ?? source.rng.counter }) : new SeedSource();
    const ctx = createEngineContext(data, source, (recorded ? { seeds } : seatParts(opts, seeds)) as never, {});
    const d = (ctx as unknown as { windowDecider?: { next?: number } | null }).windowDecider;
    if (d && typeof d.next === 'number') d.next = cursor ?? entryDecisionCursor(source, entry, Number(source.steps[entry.enterStep].phase), ctx.registry.get(entry.fromPhase) !== undefined) ?? 0;
    if (prime && source.rng && source.hasRecordedDiffs) primeSecondaryRng(ctx, source, entry.enterStep, source.rng.testModeSeed);
    return ctx;
  };
  const w = warmEntryBeforeAction(source, k - 1, { ...opts.warmOptions, ctxFor: (_src, entry) => ctxAt(entry, undefined, undefined, true, true) });
  if (w.stop) throw new Error(`warm entry before action ${k}: ${JSON.stringify(w.stop)}`);
  opts.editEntry?.(w.state as Dict);
  return new LiveSession(w.state as Dict, (at) => ctxAt(w.entry, at?.counter, at?.cursor ?? cursorOf(w.ctx), at?.prime ?? true));
}

