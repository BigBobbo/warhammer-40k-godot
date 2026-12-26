// A BoardSession over a networked game (plan Phase 6 meets 5; transport by
// @w40k/net, session Y1): the room is the authority, this side only renders
// and proposes. Duck-typed on the client so @w40k/board does not depend on
// @w40k/net (the host wires a NetClient / WsClientLink in):
//   * state = the client's copy of the room's state; the host calls
//     received(msg) for every server message (after the client applied it),
//     then BoardUI.render();
//   * ctx = a scratch engine context over that state (validate / trial /
//     available actions; rebuilt when the state changes);
//   * dispatch / dispatchAll SEND (client.submit) and report "sent"; pending
//     while this seat's actions have neither a result nor a refusal;
//   * no undo; room decisions for this seat -> openDecisions / decide().

import { dispatch } from '@w40k/engine/core';
import type { EngineContext } from '@w40k/engine/engine';
import { createEngineContext } from '@w40k/engine/engine-context';
import { SeedSource } from '@w40k/engine/rng';
import { computeStateHash } from '@w40k/engine/state';
import { gameLogLines } from './flows.ts';
import type { GameLogLine } from './flows.ts';
import { engineVerdict, phaseSignals, stepLog } from './session.ts';
import type { BoardSession, DispatchOutcome, EngineTables, HistoryEntry, RoomDecision, TrialState, Verdict } from './session.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

/** What the session needs from @w40k/net's NetClient. */
export interface NetClientLike {
  state: Dict | null;
  readonly decisions: ReadonlyMap<string, RoomDecision>;
  submit(action: Dict, ref?: string): void;
  decide(id: string, action: Dict, ref?: string): void;
  /** NetClient.gameOver: set by the room's `game_over` (or a snapshot's) */
  readonly gameOver?: { winner: number; reason: string } | null;
}

/** The server messages the session reacts to (@w40k/net protocol, structurally). */
export type NetMessage =
  | { t: 'result'; seq: number; action: Dict; by: number; events?: unknown[]; result?: Dict }
  | { t: 'rejected'; actionType: string; reason: string; ref?: string }
  | { t: 'snapshot' | 'catch_up' | string; [k: string]: unknown };

/**
 * The seeds of this page's own engine contexts: previews and trials only (the room rolls every die
 * that counts). A trial that crosses into a phase whose onEnter seeds its RNG (the deployment-ending
 * placement enters FIRST_TURN_ROLLOFF: initRng -> ctx.seeds.make()) needs a seed; without one the
 * trial threw "SeedSource: no seed available" and the board refused the last unit's placement.
 */
function previewSeeds(): SeedSource {
  return new SeedSource({ testModeSeed: 0n, counter: 0 });
}

/**
 * The AI seats' stratagem windows in this page's own contexts (previews and trials). The client never decides them:
 * the room's AI seat does, and the room's result carries its choice. A trial that crosses into a phase with an AI
 * window (the human's END_CHARGE opening the Custodes AI's fight_phase_start Ka'tah window) asked ctx.windowDecider,
 * which these contexts lacked: the engine threw UnportedRuleError and the human's action never reached the room
 * (wave 12, g70 human-game, since the isAi option). A preview answers them with no use.
 */
const PREVIEW_WINDOW_DECIDER = { decide: (): { use: boolean } => ({ use: false }) };

/** What a spectator session answers an action (watch mode). */
export const SPECTATOR_REFUSAL = 'Watching: the AI plays both seats';

export class NetBoardSession implements BoardSession {
  readonly canUndo = false;
  /** BoardSession.networked: false over a room on this device (hot-seat, vs AI: Godot is not networked there). */
  readonly networked: boolean;
  /** A spectator (watch mode: the AI plays every seat): the board shows the game but sends nothing. */
  readonly spectator: boolean;
  readonly client: NetClientLike;
  readonly player: number;
  /** BoardSession.seat: the board offers this seat's actions only. */
  get seat(): number {
    return this.player;
  }
  readonly tables: EngineTables;
  history: HistoryEntry[] = [];
  lastEvents: Dict[] = [];
  /** BoardSession.gameLog: the Game Log lines of every room result (any seat's: the AI's and the opponent's too). */
  gameLog: GameLogLine[] = [];
  /** BoardSession.lastResults: the last result's phase result (the room's `result`: dice, log_text, save_data_list; UI only). */
  lastResults: Array<{ action: Dict; result: Dict }> = [];
  /** The room's last refusal of this seat's action. */
  lastRejection: { actionType: string; reason: string } | null = null;
  #inFlight = 0;
  #ctx: EngineContext | null = null;
  #ctxFor: Dict | null = null;
  #ref = 0;

  /**
   * Which seats the AI plays, as the room's context knows them (its humanSeats). The client's context must agree, or
   * whatever reads ctx.seats.isAi misjudges the AI's turns — flows.fightStagePause's `spectating` (Y1 / Z2 cf_g01
   * seq 206: an AI fighter paused at hits_pending, the human defender never got "Show Wound Roll ▶" and the room
   * waited on it). Default: no AI seat (a two-human game).
   */
  readonly isAi: (player: number) => boolean;

  constructor(client: NetClientLike, tables: EngineTables, player: number, opts: { networked?: boolean; spectator?: boolean; isAi?: (player: number) => boolean } = {}) {
    this.client = client;
    this.networked = opts.networked ?? true;
    this.spectator = opts.spectator ?? false;
    this.isAi = opts.isAi ?? (() => false);
    this.tables = tables;
    this.player = player;
  }

  get state(): Dict {
    return this.client.state ?? { meta: {}, units: {}, board: {} };
  }

  get ctx(): EngineContext {
    const st = this.state;
    if (this.#ctx === null || this.#ctxFor !== st) {
      // The client's context only validates and dry-runs (the room rolls the real dice): a fixed seed, as trialState's,
      // so a dry run that rolls (the HI dialog's USE_HEROIC_INTERVENTION probe, ui-kit prompt.ts) does not throw
      // "SeedSource: no seed available" (G7: a page error at every End Charge Phase with an intervention pending).
      this.#ctx = createEngineContext(this.tables, { initialState: st }, { seats: { isAi: this.isAi, networked: true }, seeds: previewSeeds(), windowDecider: PREVIEW_WINDOW_DECIDER });
      this.#ctxFor = st;
    }
    return this.#ctx;
  }

  get hash(): number {
    return computeStateHash(this.state as never);
  }

  get phase(): number {
    return Number(this.state.meta?.phase ?? -1);
  }

  get pending(): boolean {
    return this.#inFlight > 0;
  }

  /** Call for every server message, after the client applied it. */
  received(msg: NetMessage): void {
    this.#ctx = null; // the state may have changed in place
    if (msg.t === 'result') {
      const r = msg as Extract<NetMessage, { t: 'result' }>;
      const signals = phaseSignals(r.events);
      this.history.push({ action: r.action, recorded: r.action, hash: this.hash, by: r.by, ...(signals ? { signals } : {}), log: stepLog(r.events, r.result, this.state) });
      this.lastEvents = (r.events ?? []) as Dict[];
      this.lastResults = [{ action: r.action, result: (r.result ?? {}) as Dict }];
      this.gameLog.push(...gameLogLines(this.lastEvents));
      // GameEventLog._max_entries on web (800)
      if (this.gameLog.length > 800) this.gameLog.splice(0, this.gameLog.length - 800);
      if (r.by === this.player && this.#inFlight > 0) this.#inFlight--;
    } else if (msg.t === 'rejected') {
      const r = msg as Extract<NetMessage, { t: 'rejected' }>;
      this.lastRejection = { actionType: r.actionType, reason: r.reason };
      if (this.#inFlight > 0) this.#inFlight--;
    } else if (msg.t === 'snapshot') {
      this.#inFlight = 0;
    }
  }

  validate(action: Dict): Verdict {
    return engineVerdict(this.ctx, this.state, action);
  }

  /** The actions on a scratch copy (local preview; the room decides). */
  trial(actions: Dict[]): Verdict {
    return this.trialState(actions).verdict;
  }

  trialState(actions: Dict[]): TrialState {
    const state = structuredClone(this.state);
    const ctx = createEngineContext(this.tables, { initialState: state }, { seats: { isAi: this.isAi, networked: true }, seeds: previewSeeds(), windowDecider: PREVIEW_WINDOW_DECIDER });
    let result: Dict | undefined;
    for (let i = 0; i < actions.length; i++) {
      const v = engineVerdict(ctx, state, actions[i]);
      if (!v.valid) return { verdict: { ...v, failedAt: i }, state, ctx };
      const r = dispatch(ctx, state as never, actions[i] as never);
      if (!r.success) return { verdict: { valid: false, reason: r.error ?? 'failed', failedAt: i }, state, ctx };
      result = (r as Dict).result as Dict | undefined;
    }
    return { verdict: { valid: true, reason: '', failedAt: -1 }, state, ctx, result };
  }

  dispatch(action: Dict): DispatchOutcome {
    if (this.spectator) return { success: false, error: SPECTATOR_REFUSAL };
    this.lastRejection = null;
    this.#inFlight++;
    this.client.submit(action, `ui${++this.#ref}`);
    return { success: true };
  }

  dispatchAll(actions: Dict[]): Verdict {
    if (this.spectator) return { valid: false, reason: SPECTATOR_REFUSAL, failedAt: 0 };
    const t = this.trial(actions);
    if (!t.valid) return t;
    for (const a of actions) this.dispatch(a);
    return { valid: true, reason: '', failedAt: -1 };
  }

  undo(): void {}

  gameOver(): { winner: number; reason: string } | null {
    return this.client.gameOver ?? null;
  }

  openDecisions(): RoomDecision[] {
    if (this.spectator) return [];
    return [...this.client.decisions.values()].filter((d) => d.player === this.player);
  }

  decide(id: string, action: Dict): void {
    if (this.spectator) return;
    this.#inFlight++;
    this.client.decide(id, action, `ui${++this.#ref}`);
  }
}
