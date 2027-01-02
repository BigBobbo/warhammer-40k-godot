// A server-authoritative game room: the Godot host's role (NetworkManager
// submit_action / _send_action_to_host -> validate_action -> GameManager.
// apply_action -> _broadcast_result with _state_hash) moved to the server,
// with BOTH players as clients. Pure and transport-agnostic: connections are
// sinks (msg => void); no timers or wall clock (the turn timer / AFK policy,
// src/turn-timer.ts, is driven by the host app's clock through tick()). Not
// thread-safe by design — one room, one event loop. Seats act; spectators
// (option `spectators`) only receive.
//
// Lifecycle of an action (Room.receive 'action' / submit):
//   1 layers 1-3 (validate.ts) for the submitting seat — skipped for system
//     actions (Godot's auto_timeout bypass, :2777);
//   2 RNG: with rngSeeds 'stamp', a payload.rng_seed is stamped when missing
//     (Godot ISS-015 embeds one in every submitted action) from the room's
//     session seed, so the result log replays with the same dice;
//   3 `localEffect` (the writes every peer's UI makes into game state on its
//     own, e.g. Godot's TokenVisual loadout stamping) runs on the room state;
//   4 engine dispatch (layer 4 = the phase's validation, then the action's
//     whole cascade). A refusal -> `rejected` to the submitter. A thrown
//     error (an unported rule) -> the state is restored from before step 3
//     and the submitter gets `rejected` with the error;
//   5 success -> seq + 1, the result (batches, hashes, events) is stored and
//     broadcast to every connected seat; every `snapshotEvery` results a full
//     snapshot is stored and older results are trimmed from the store.
// Clients must run the same `localEffect` before applying each result
// (NetClient option): it must be deterministic and idempotent.

import { cloneValue, dispatch, startPhase, undo } from '@w40k/engine/core';
import type { DispatchResult } from '@w40k/engine/core';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { godotHash } from '@w40k/engine/rng';
import { canPlayRulesProfile, godotDefectsForState, GODOT_FAITHFUL } from '@w40k/engine/engine';
import { Phase } from '@w40k/engine/state';
import { applyBatches, diffStates, toWireBatches } from './apply.ts';
import { syncHashes } from './hash.ts';
import { PROTOCOL_VERSION, sanitizeNote, wire } from './protocol.ts';
import type { ClientMessage, Dict, GameOver, NoteRecord, ResultMessage, ServerMessage } from './protocol.ts';
import type { RoomRecord, RoomStore, StoredResult } from './persistence.ts';
import { reactiveMoveOwner, stagedRevealDefender, validateSeatAction, windowDecider } from './validate.ts';
import { carriedInteractionEvents, decisionEvents, decisionFromEvent, decisionKey, kindSpec, reevaluatedByOffers, stillOpen } from './decisions.ts';
import type { Decision } from './decisions.ts';

export type Sink = (msg: ServerMessage) => void;

export interface RoomOptions {
  room: string;
  /** The engine context the room dispatches with (registry, codex, data, seeds, seats, deciders). */
  ctx: EngineContext;
  /** The game state (owned and mutated by the room from now on). */
  state: State;
  /** Seat tokens: player -> secret presented in `hello`. */
  tokens: { [player: string]: string };
  store?: RoomStore;
  /** Opaque settings stored with the room record (what the server needs to rebuild ctx). */
  config?: Dict;
  /** 'stamp' (default): give every action without payload.rng_seed one from the session seed. 'none': leave actions as sent (test-seed recordings). */
  rngSeeds?: 'stamp' | 'none';
  /** Session seed for stamping (Godot game_session_id). */
  sessionSeed?: number;
  /** Peer-local writes into game state every peer makes before each action (see header). */
  localEffect?: (state: State) => void;
  /** Store a full snapshot every N results (default 50). */
  snapshotEvery?: number;
  /** Results kept in memory for catch-up on rejoin (default 200; older rejoins get a snapshot). */
  keepResults?: number;
  /**
   * Spectators (read-only connections: snapshot / catch-up / results / presence /
   * notes, never actions). Absent = no spectators. `token`: required in `watch`
   * when set. `max`: connection cap (default 32).
   */
  spectators?: { token?: string; max?: number };
  /** Send the seed source with snapshots and results (lockstep clients, src/replica.ts). Lets clients predict dice: trusted / test rooms only. */
  shareRng?: boolean;
  /**
   * Nobody else follows this room: a turn an AI plays out in its head (packages/new-ai). Every rule check is the same,
   * but a result carries no change list and no checksums, and nothing is copied first: a refused action is undone, an
   * engine exception goes to the caller and leaves the room unusable. Not with a store or a connected client.
   */
  alone?: boolean;
  /** Restore only: the sequence number and private bookkeeping the state corresponds to. */
  seq?: number;
  roomState?: Dict;
}

export interface SubmitOutcome {
  ok: boolean;
  seq?: number;
  reason?: string;
}

const errText = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

export class Room {
  readonly id: string;
  readonly ctx: EngineContext;
  readonly state: State;
  private seq: number;
  private readonly tokens: { [player: string]: string };
  private readonly store: RoomStore | null;
  private readonly rngSeeds: 'stamp' | 'none';
  private readonly sessionSeed: number;
  private stampCounter: number;
  private readonly localEffect: ((state: State) => void) | null;
  private readonly snapshotEvery: number;
  private readonly keepResults: number;
  private readonly log: ResultMessage[] = [];
  private readonly sinks = new Map<number, Sink>();
  private readonly watchers = new Map<string, Sink>();
  private readonly spectate: { token?: string; max: number } | null;
  private readonly shareRng: boolean;
  private readonly alone: boolean;
  private readonly observers: Array<(r: ResultMessage) => void> = [];
  private ended: GameOver | null;
  /** Open decisions, oldest first (see decisions.ts). */
  private decisions: Decision[];
  /** The Game Log notes (Godot GameEventLog player notes; ReplayManager.record_player_note keeps them too). */
  private notes: NoteRecord[];
  static readonly MAX_NOTES = 200;
  /** Results whose dispatch wrote outside the engine Tx (diagnostics; see step()). */
  readonly untrackedLog: Array<{ seq: number; actionType: string; paths: string[] }> = [];
  /** Results applied since the last stored snapshot. */
  private sinceSnapshot = 0;

  constructor(o: RoomOptions) {
    this.id = o.room;
    this.ctx = o.ctx;
    this.state = o.state;
    this.tokens = { ...o.tokens };
    this.store = o.store ?? null;
    this.rngSeeds = o.rngSeeds ?? 'stamp';
    this.sessionSeed = o.sessionSeed ?? 0;
    this.localEffect = o.localEffect ?? null;
    this.snapshotEvery = Math.max(1, o.snapshotEvery ?? 50);
    this.keepResults = Math.max(0, o.keepResults ?? 200);
    this.seq = o.seq ?? 0;
    this.stampCounter = Number(o.roomState?.stampCounter ?? 0);
    this.shareRng = o.shareRng === true;
    this.alone = o.alone === true;
    if (this.alone && this.store !== null) throw new Error(`Room ${this.id}: a room nobody follows has no store`);
    this.spectate = o.spectators === undefined ? null : { token: o.spectators.token, max: Math.max(0, o.spectators.max ?? 32) };
    this.ended = (o.roomState?.gameOver as GameOver | undefined) ?? null;
    this.decisions = Array.isArray(o.roomState?.decisions) ? (structuredClone(o.roomState.decisions) as Decision[]) : [];
    this.notes = Array.isArray(o.roomState?.notes) ? (structuredClone(o.roomState.notes) as NoteRecord[]) : [];
    if (o.roomState?.seeds !== undefined) this.restoreSeeds(o.roomState.seeds as Dict);
    // The game's rules (meta.rules_profile) and the context the room dispatches with must agree, or every
    // peer replaying the state would play other rules than the room (defect fix plan §1).
    const want = godotDefectsForState(this.state);
    const have = this.ctx.settings.godotDefects ?? GODOT_FAITHFUL;
    if (want.size !== have.size || [...want].some((id) => !have.has(id))) {
      throw new Error(`Room ${this.id}: ctx.settings.godotDefects does not match the state's meta.rules_profile`);
    }
  }

  /** A client whose build lacks a fix the game plays: the reason to refuse it, else null. */
  private rulesRefusal(fixes: unknown): string | null {
    const c = canPlayRulesProfile(this.state.meta?.rules_profile, Array.isArray(fixes) ? fixes.map((x) => String(x)) : []);
    return c.ok ? null : `this game plays rules fixes your build does not have (${c.missing.join(', ')}): update the game`;
  }

  /** A new room: stores its record and the initial snapshot (seq 0). */
  static create(o: RoomOptions): Room {
    const r = new Room(o);
    if (r.store !== null) {
      const rec: RoomRecord = { room: r.id, tokens: r.tokens, config: o.config ?? {}, createdSeq: r.seq };
      r.store.createRoom(rec);
      r.saveSnapshot();
    }
    return r;
  }

  /**
   * Rebuild a room after a server restart: the latest stored snapshot, then
   * every stored result after it re-applied from its batches (not
   * re-dispatched), with the room bookkeeping of the last one. `ctxFor`
   * builds the engine context from the room's stored config.
   */
  static restore(store: RoomStore, room: string, ctxFor: (rec: RoomRecord) => EngineContext, o: Omit<RoomOptions, 'room' | 'ctx' | 'state' | 'tokens' | 'store' | 'seq' | 'roomState' | 'config'> = {}): Room {
    const rec = store.loadRoom(room);
    if (rec === null) throw new Error(`room ${room}: no record`);
    const snap = store.latestSnapshot(room);
    if (snap === null) throw new Error(`room ${room}: no snapshot`);
    const state = snap.state as State;
    let seq = snap.seq;
    let roomState = snap.roomState;
    const later = store.resultsAfter(room, snap.seq);
    for (const e of later) {
      if (e.result.seq !== seq + 1) throw new Error(`room ${room}: stored result ${e.result.seq} does not follow ${seq}`);
      if (o.localEffect) o.localEffect(state);
      applyBatches(state, e.result.batches);
      seq = e.result.seq;
      roomState = e.roomState;
    }
    const r = new Room({ ...o, room, ctx: ctxFor(rec), state, tokens: rec.tokens, store, seq, roomState });
    for (const e of later.slice(-r.keepResults)) r.log.push(e.result);
    r.sinceSnapshot = later.length;
    return r;
  }

  /** The latest result (throws before the first). */
  lastResult(): ResultMessage {
    const r = this.log[this.log.length - 1];
    if (r === undefined) throw new Error(`room ${this.id}: no result yet`);
    return r;
  }

  get currentSeq(): number {
    return this.seq;
  }

  connectedPlayers(): number[] {
    return [...this.sinks.keys()].sort();
  }

  spectatorIds(): string[] {
    return [...this.watchers.keys()].sort();
  }

  /** Set when the room ended the game itself (turn timeout); the engine's own game end is in state.meta. */
  get gameOver(): GameOver | null {
    return this.ended;
  }

  /**
   * The seat the game is waiting on (Godot NetworkManager._afk_player_for_current_phase):
   * an open decision's seat, else the pending stratagem window's decider, else the
   * phase's own rule (duck-typed handler hook afkPlayer — the Fight phase's selecting /
   * pile-in / consolidating player), else the active player. Sent with every result
   * and snapshot (`waitingOn`): clients may act only when it is them (turn-taking).
   */
  waitingOn(): number {
    // An AI seat's decision the engine no longer lets it answer (it offers actions to the other seat only) does not
    // hold the turn either: g68 R3 #239 (Y6-7, a copied Godot defect) — P2's SELECT_FIGHTER opened a pile_in for the
    // AI, but FightPhase offers only P1's END_CONSOLIDATION, which Godot's UI shows the human and which ends the phase.
    let offered: Set<number> | null | undefined;
    const unoffered = (p: number): boolean => {
      // an unseated phase end (END_FIGHT) next to offers that do name seats is left out (cf_g01 seq 604 on Y1's branch:
      // the AI's consolidate decision held the turn while FightPhase offered only P2's remaining-step SELECT_FIGHTER and
      // END_FIGHT — with END_FIGHT read as "anybody's" the room kept waiting on the AI, which had nothing to do)
      if (offered === undefined) offered = this.offeredSeats(true);
      return offered !== null && offered.size > 0 && !offered.has(p);
    };
    // A HUMAN seat's open decision goes first: its dialog is modal (Godot) and the AI's flow waits on it (g70 R5 #818:
    // P2's fight_phase_end window after its END_CONSOLIDATION, while the AI's attack_assignment from its SELECT_FIGHTER
    // in the Consolidate step (Y6-7) was still open — the AI waited for the window, the room for the AI).
    // ... and among the human ones, an open stratagem window first: while it is pending the engine refuses the other
    // seats' answers ("Waiting for Player N to decide on a stratagem"), so it is the one that can move the game (Z4-13:
    // P2's Beacon pick opened first, P1's phase_start window after it; the room waited on P2, whose every pick the engine
    // refused). An open stratagem_window decision is always the pending window (its open predicate checks the decider).
    // A HUMAN seat's decision of a kind the room re-evaluates against the engine's offers (reevaluatedByOffers: pile_in,
    // consolidate, ... — not a modal `open` kind, which Room.submit enforces) holds no turn when the engine offers that
    // seat nothing and another seat something: cf_g01 / g68 R3 #239 with P2 human (coordinator wave 12, AI4): P1's (AI)
    // Engaging Consolidation, P2 SELECT_FIGHTER of the forced fighter opened P2's pile_in, but FightPhase offers only
    // P1's END_CONSOLIDATION (GODOT DEFECT Y6-7): the room named P2 and only the AI seat's 2 s fallback went on.
    const stale = (d: Decision): boolean => reevaluatedByOffers(d.kind) && unoffered(d.player);
    const human = this.decisions.filter((d) => !this.ctx.seats.isAi(d.player) && !stale(d));
    // An AI seat's decision holds too, unless it is one the room re-evaluates against the offers and the engine offers that
    // seat nothing: a modal kind (its `open` predicate reads a state flag, e.g. reactive_stratagem's
    // awaiting_reactive_stratagem) holds while it is open, whatever the engine lists (g70 fixed #226 on train head 2: R1-6
    // opened P2's (AI) reactive window while the engine still listed P1's shooting buttons; the room named P1).
    const holding = human.find((d) => d.kind === 'stratagem_window') ?? human[0] ?? this.decisions.find((d) => this.ctx.seats.isAi(d.player) && (kindSpec(d.kind).aiHolds?.(this.state as Dict) ?? true) && !stale(d));
    if (holding !== undefined) return holding.player;
    // ... and the turn goes to the one seat the engine does offer actions to (it may not be the active player)
    if (offered && offered.size === 1 && this.decisions.some((d) => (this.ctx.seats.isAi(d.player) || stale(d)) && !offered!.has(d.player))) return [...offered][0];
    const decider = windowDecider(this.ctx, this.state);
    if (decider > 0) return decider;
    // an AI seat's staged melee reveal waits on the HUMAN defender (AIPlayer._staged_melee_reveal_defender)
    const reveal = stagedRevealDefender(this.ctx, this.state);
    if (reveal > 0) return reveal;
    // the opponent's reactive Normal move in this Movement phase (its owner moves the unit, then confirms)
    const reactive = reactiveMoveOwner(this.state);
    if (reactive > 0) return reactive;
    const h = this.ctx.registry.get(Number(this.state.meta?.phase)) as unknown as { afkPlayer?: (ctx: unknown, state: State) => number } | undefined;
    const hook = h?.afkPlayer?.(this.ctx, this.state) ?? 0;
    if (hook > 0) return hook;
    // The pre-battle roll-offs offer a step to one player who need not be the active one: the deployment
    // roll-off's winner chooses the deployment order (RollOffPhase CHOOSE_DEPLOYMENT {player: winner}).
    // Godot shows its roll-off dialog on both screens; here the turn (the hot-seat handoff, the
    // waiting line) goes to that player (Z4-7: hot-seat SEED=5, P2 won, P1's screen said "your move"
    // and had nothing to press).
    const phase = Number(this.state.meta?.phase);
    if (phase === Phase.ROLL_OFF || phase === Phase.FIRST_TURN_ROLLOFF) {
      const ro = this.offeredSeats(); // its own reading: an unseated roll-off offer is no conclusion
      if (ro !== null && ro.size === 1) return [...ro][0];
    }
    return Math.trunc(Number(this.state.meta?.active_player ?? 0));
  }

  /**
   * The seats the current phase offers actions to: each offer's `player`, else the owner of the unit it names.
   * Null when an offer has neither (it may be anybody's: no conclusion), or there is no offers hook / it threw.
   */
  private offeredSeats(skipUnseatedEnd = false): Set<number> | null {
    const h = this.ctx.registry.get(Number(this.state.meta?.phase)) as unknown as { availableActions?: (ctx: unknown, state: State) => Array<{ player?: unknown }> } | undefined;
    if (h?.availableActions === undefined) return null;
    try {
      const offers = h.availableActions(this.ctx, cloneValue(this.state)) as Array<{ player?: unknown; unit_id?: unknown; actor_unit_id?: unknown; type?: unknown }>;
      const units = (this.state.units ?? {}) as { [id: string]: { owner?: unknown } | undefined };
      // `skipUnseatedEnd` (waitingOn): a phase's own end (END_FIGHT, END_MOVEMENT, ...) naming neither a player nor a
      // unit says nothing about who must act when other offers do name a seat: it is left out then (cf_g01 seq 604:
      // P2's SELECT_FIGHTER + END_FIGHT -> P2). Offered alone it stays no conclusion: the engine offers END_MOVEMENT
      // while the opponent's Rapid Ingress decision is pending, and taking it for the active player's turn let P1 end
      // the phase again and again (net ai-game after the SQLite restart). Any other unseated offer stays no conclusion
      // too: MovementPhase's USE_RAPID_INGRESS is the deciding (non-active) seat's.
      const unseatedEnd = (a: { player?: unknown; unit_id?: unknown; actor_unit_id?: unknown; type?: unknown }): boolean =>
        (a.player === undefined || a.player === null) && String(a.unit_id ?? a.actor_unit_id ?? '') === '' && /^END_/.test(String(a.type ?? ''));
      const named = skipUnseatedEnd && offers.some((a) => !unseatedEnd(a)) ? offers.filter((a) => !unseatedEnd(a)) : offers;
      // an offer's seat: its player, else the owner of the unit it names (CONSOLIDATE {unit_id}); neither: unknown
      const seats = named.map((a) => (a.player !== undefined && a.player !== null ? Math.trunc(Number(a.player)) : Math.trunc(Number(units[String(a.unit_id ?? a.actor_unit_id ?? '')]?.owner ?? 0))));
      if (seats.some((p) => !(p > 0))) return null;
      return new Set(seats);
    } catch {
      return null;
    }
  }

  /** Decisions waiting for an answer, oldest first. */
  openDecisions(): Decision[] {
    return structuredClone(this.decisions);
  }

  /**
   * A seat answers an open decision. Only the deciding seat may; the action
   * must be one of the decision's response types; its `player` is set to the
   * decision's acting player (which may be the other player's, see
   * decisions.ts). Then the engine validates and applies it like any action.
   */
  decide(seat: number, id: string, action: Dict, ref?: string): SubmitOutcome {
    const type = String(action?.type ?? '');
    const d = this.decisions.find((x) => x.id === id);
    if (d === undefined) return this.reject(seat, type, `no open decision ${id}`, ref);
    if (d.player !== seat) return this.reject(seat, type, `decision ${id} is Player ${d.player}'s`, ref);
    if (type === '') return this.reject(seat, type, 'Invalid action schema - missing type', ref);
    if (d.responses.length > 0 && !d.responses.includes(type)) return this.reject(seat, type, `${type} does not answer ${d.kind} (expected ${d.responses.join(' / ')})`, ref);
    return this.apply({ ...action, player: d.actingPlayer }, seat, ref);
  }

  /** The room answers a decision itself (turn timeout): no seat check. */
  decideSystem(id: string, action: Dict): SubmitOutcome {
    const d = this.decisions.find((x) => x.id === id);
    if (d === undefined) return { ok: false, reason: `no open decision ${id}` };
    return this.apply({ ...action, player: d.actingPlayer }, 0);
  }

  /** Called after every result is stored and broadcast (room policies: turn timer, metrics). */
  observe(fn: (r: ResultMessage) => void): void {
    this.observers.push(fn);
  }

  /** Send a room notice to every seat and spectator (timer warnings, ...). */
  notify(msg: Extract<ServerMessage, { t: 'timer' }>): void {
    this.broadcast(msg);
  }

  /**
   * End the game outside the engine (Godot _broadcast_game_over, e.g. two
   * consecutive turn timeouts): broadcast, stored with the room bookkeeping,
   * and every later action is refused. Game state is not touched.
   */
  endGame(winner: number, reason: string): void {
    if (this.ended !== null) return;
    this.ended = { winner, reason };
    this.ctx.logger.info(`Room ${this.id}: game over — winner ${winner} (${reason})`);
    if (this.store !== null) this.saveSnapshot();
    this.broadcast({ t: 'game_over', winner, reason });
  }

  /** A seat surrenders: the other seat wins (`game_over` reason 'concede'). Ignored after the game ended. */
  concede(player: number): void {
    if (this.ended !== null || this.state.meta?.game_ended === true) return;
    this.ctx.logger.info(`Room ${this.id}: P${player} concedes`);
    this.endGame(player === 1 ? 2 : 1, 'concede');
  }

  /**
   * A spectator connects (read-only). Same catch-up / snapshot rule as a seat.
   * Returns false (and sends an error) when spectating is off, the token is
   * wrong, the cap is reached or the id is taken by a live connection.
   */
  watch(hello: Extract<ClientMessage, { t: 'watch' }>, sink: Sink): boolean {
    if (hello.v !== PROTOCOL_VERSION) return this.refuse(sink, `protocol version ${hello.v} (room speaks ${PROTOCOL_VERSION})`);
    if (hello.room !== this.id) return this.refuse(sink, `unknown room ${hello.room}`);
    if (this.spectate === null) return this.refuse(sink, 'this room has no spectators');
    if (this.spectate.token !== undefined && hello.token !== this.spectate.token) return this.refuse(sink, 'bad spectator token');
    const rulesW = this.rulesRefusal(hello.fixes);
    if (rulesW !== null) return this.refuse(sink, rulesW);
    const id = String(hello.id);
    if (!this.watchers.has(id) && this.watchers.size >= this.spectate.max) return this.refuse(sink, 'spectator limit reached');
    this.watchers.set(id, sink);
    for (const p of this.sinks.keys()) sink({ t: 'presence', player: p, connected: true });
    sink(this.catchUpOrSnapshot(0, hello.lastSeq));
    this.sendNotes(sink);
    for (const d of this.decisions) sink({ t: 'waiting', id: d.id, kind: d.kind, player: d.player });
    return true;
  }

  unwatch(id: string): void {
    this.watchers.delete(id);
  }

  /** A message from a spectator: only `resync` is honoured; anything that would act is refused. */
  receiveSpectator(id: string, msg: ClientMessage): void {
    const sink = this.watchers.get(id);
    if (sink === undefined) return;
    if (msg.t === 'resync') {
      sink(this.snapshotMessage(0, 'resync'));
      for (const d of this.decisions) sink({ t: 'waiting', id: d.id, kind: d.kind, player: d.player });
    }
    else if (msg.t === 'action' || msg.t === 'decide') sink(msg.ref === undefined ? { t: 'rejected', actionType: String(msg.action?.type ?? ''), reason: 'spectators cannot act' } : { t: 'rejected', actionType: String(msg.action?.type ?? ''), reason: 'spectators cannot act', ref: msg.ref });
  }

  /**
   * A seat (re)connects. `hello.lastSeq` within the kept log -> catch_up with
   * the missed results; otherwise (first join, too old, ahead) -> a snapshot.
   * Returns false (and sends an error) on a bad hello.
   */
  connect(hello: Extract<ClientMessage, { t: 'hello' }>, sink: Sink): boolean {
    if (this.alone) return this.refuse(sink, 'nobody can follow this room');
    const player = Math.trunc(Number(hello.player));
    if (hello.v !== PROTOCOL_VERSION) return this.refuse(sink, `protocol version ${hello.v} (room speaks ${PROTOCOL_VERSION})`);
    if (hello.room !== this.id) return this.refuse(sink, `unknown room ${hello.room}`);
    if (!Object.hasOwn(this.tokens, String(player)) || this.tokens[String(player)] !== hello.token) return this.refuse(sink, `bad seat or token for player ${player}`);
    const rules = this.rulesRefusal(hello.fixes);
    if (rules !== null) return this.refuse(sink, rules);
    const wasConnected = this.sinks.has(player);
    this.sinks.set(player, sink);
    for (const p of this.sinks.keys()) if (p !== player) this.send(player, { t: 'presence', player: p, connected: true });
    this.send(player, this.catchUpOrSnapshot(player, hello.lastSeq));
    const seatSink = this.sinks.get(player);
    if (seatSink !== undefined) this.sendNotes(seatSink);
    this.sendDecisions(player);
    if (!wasConnected) this.broadcast({ t: 'presence', player, connected: true }, player);
    return true;
  }

  /** Every open decision again: the seat's own to answer, the others' as `waiting`. */
  private sendDecisions(player: number): void {
    for (const d of this.decisions) this.send(player, d.player === player ? { t: 'decision', decision: structuredClone(d) } : { t: 'waiting', id: d.id, kind: d.kind, player: d.player });
  }

  /** `last` within the kept log -> the results after it; otherwise a snapshot. */
  private catchUpOrSnapshot(player: number, last: number | undefined): ServerMessage {
    const oldest = this.log.length > 0 ? this.log[0].seq : this.seq + 1;
    if (typeof last === 'number' && last <= this.seq && last >= oldest - 1) return { t: 'catch_up', fromSeq: last + 1, results: this.log.filter((r) => r.seq > last) };
    return this.snapshotMessage(player, typeof last === 'number' ? 'rejoin' : 'join');
  }

  /** A seat's connection dropped (Godot peer_disconnected; the grace period / forfeit is the app's). */
  disconnect(player: number): void {
    if (!this.sinks.delete(player)) return;
    this.broadcast({ t: 'presence', player, connected: false });
  }

  /** A message from a connected seat. */
  receive(player: number, msg: ClientMessage): void {
    // A seat's message that arrives while the room is still handling one (an in-process seat answering a result
    // synchronously from its broadcast: Z3's online e2e, the board's COMPLETE_UNIT_CHARGE follow-up of #9 handled
    // before #9 reached the relay seat, which then saw #10 after #8 — a gap) waits until that one is done, so every
    // seat receives the results in order.
    if (this.busy > 0) {
      this.inbox.push([player, msg]);
      return;
    }
    this.busy += 1;
    try {
      this.handle(player, msg);
    } finally {
      this.busy -= 1;
    }
    this.drainInbox();
  }

  /** Messages queued by receive() while the room was busy, in arrival order. */
  private readonly inbox: Array<[number, ClientMessage]> = [];
  /** > 0 while a message or an action is being handled (receive / step). */
  private busy = 0;

  private drainInbox(): void {
    while (this.busy === 0 && this.inbox.length > 0) {
      const [p, m] = this.inbox.shift()!;
      this.busy += 1;
      try {
        this.handle(p, m);
      } finally {
        this.busy -= 1;
      }
    }
  }

  private handle(player: number, msg: ClientMessage): void {
    if (!this.sinks.has(player)) return;
    switch (msg.t) {
      case 'action':
        this.submit(player, msg.action, msg.ref);
        return;
      case 'decide':
        this.decide(player, String(msg.id), msg.action, msg.ref);
        return;
      case 'resync':
        this.send(player, this.snapshotMessage(player, 'resync'));
        this.sendDecisions(player); // a snapshot clears the client's open decisions (NetClient.receive)
        return;
      case 'note':
      case 'log_note':
        this.postNote(player, String(msg.text ?? ''));
        return;
      case 'concede':
        this.concede(player);
        return;
      case 'hello':
      case 'watch':
        return; // a second hello on a live connection is ignored
    }
  }

  /** Submit an action as `seat` (layers 1-3, then the engine). */
  submit(seat: number, action: Dict, ref?: string): SubmitOutcome {
    // An answer to the seat's own open decision may come out of turn (Rapid Ingress, overwatch,
    // heroic intervention, ...: Godot's phase overrides of allows_cross_turn_action).
    const type = String(action?.type ?? '');
    // (a kind with no fixed response types is answered by any action of its seat: the fight prompts)
    const answering = type !== '' && this.decisions.some((d) => d.player === seat && d.actingPlayer === seat && (d.responses.length === 0 || d.responses.includes(type)));
    // ... and only that seat may answer it: the attacker may not roll the defender's saves, nor
    // the drawer pick the objective its opponent chooses (Godot: the dialog opens on the decider's screen).
    // (decisions of a HUMAN seat only: Godot's single AIPlayer acts for either AI seat, AI-vs-AI games keep that)
    const human = (p: number): boolean => !this.ctx.seats.isAi(p);
    const owned = type === '' || answering ? undefined : this.decisions.find((d) => d.player !== seat && human(d.player) && d.responses.includes(type));
    if (owned !== undefined) return this.reject(seat, type, `decision ${owned.id} (${owned.kind}) is P${owned.player}'s to answer`, ref);
    // ... and while the engine holds another seat's offer (a decision with a state predicate: Counter-Offensive,
    // Rapid Ingress, saves, a stratagem window, ...) the game waits on that seat: nobody else acts meanwhile
    // (Godot: the dialog is modal on the decider's screen; the other client waits for its answer).
    const waitingFor = answering ? undefined : this.decisions.find((d) => d.player !== seat && human(d.player) && kindSpec(d.kind).open !== undefined);
    if (waitingFor !== undefined) return this.reject(seat, type, `waiting for P${waitingFor.player} (${waitingFor.kind})`, ref);
    const v = validateSeatAction(this.ctx, this.state, action, seat, answering ? { skipTurn: true } : undefined);
    if (!v.valid) return this.reject(seat, String(action?.type ?? ''), v.reason ?? 'invalid', ref);
    // ... and the deciding human seat itself answers its open offer before anything else: Godot's dialog is modal on
    // its screen, and the phases do not refuse other actions meanwhile (MovementPhase accepts a second BEGIN_ADVANCE
    // while _awaiting_reroll_decision — each one a fresh Advance roll; GODOT DEFECT, UI-enforced there, enforced here).
    const ownOffer = answering || type === '' || !human(seat) ? undefined : this.decisions.find((d) => d.player === seat && d.responses.length > 0 && !d.responses.includes(type) && kindSpec(d.kind).open !== undefined);
    if (ownOffer !== undefined) return this.reject(seat, type, `answer your ${ownOffer.kind} decision first (${ownOffer.responses.join(' / ')})`, ref);
    return this.apply(v.action, seat, ref);
  }

  /**
   * Start the game: the phase in meta.phase is entered with no phase running
   * (Godot Main._ready / start_multiplayer_game -> transition_to_phase), as a
   * system result (action {type: 'START_GAME'}) so clients get its writes.
   */
  start(): SubmitOutcome {
    return this.step({ type: 'START_GAME' }, 0, () => startPhase(this.ctx, this.state));
  }

  /** An action the room itself takes (timeouts, forfeits): no seat checks (Godot auto_timeout, :2777). */
  submitSystem(action: Dict): SubmitOutcome {
    return this.apply({ ...action }, 0);
  }

  private apply(action: Dict, by: number, ref?: string): SubmitOutcome {
    if (this.ended !== null) return this.reject(by, String(action?.type ?? ''), `game over (${this.ended.reason})`, ref);
    if (this.rngSeeds === 'stamp') this.stampSeed(action);
    return this.step(action, by, () => dispatch(this.ctx, this.state, action as Action), ref);
  }

  /** One authoritative step: local effect, `run`, then the result (or a rollback and a rejection). */
  private step(action: Dict, by: number, run: () => DispatchResult, ref?: string): SubmitOutcome {
    // a direct submit (the turn timer, a host's own call) is busy too: a seat's synchronous reply waits for its end
    this.busy += 1;
    let out: SubmitOutcome;
    try {
      out = this.stepNow(action, by, run, ref);
    } finally {
      this.busy -= 1;
    }
    this.drainInbox();
    return out;
  }

  private stepNow(action: Dict, by: number, run: () => DispatchResult, ref?: string): SubmitOutcome {
    const type = String(action.type ?? '');
    if (this.alone) return this.stepAlone(action, by, type, run);
    // cloneValue, not structuredClone: a structured clone drops the Godot value classes, so a rejected
    // action restored terrain polygons (GodotPackedVector2Array) as plain {data} objects, which the
    // mission terrain reader saw as no polygon at all: no objective in an area piece could be controlled
    // for the rest of the game (Z1's hot-seat play-test).
    const before = cloneValue(this.state);
    const seedsBefore = this.ctx.seeds.snapshot();
    let res: DispatchResult;
    let afterEffect: State;
    try {
      this.localEffect?.(this.state);
      afterEffect = cloneValue(this.state);
      res = run();
    } catch (e) {
      // an engine exception is a defect (the action is refused and the state rolled back): its stack goes to the
      // context's logger and the console, the refusal carries only the message
      const stack = e instanceof Error ? e.stack ?? e.message : String(e);
      this.ctx.logger.error(`Room ${this.id}: ${type} by P${by} threw — refused, state rolled back: ${stack}`);
      console.warn(`[net] Room ${this.id}: ${type} by P${by} threw: ${stack}`); // warn: page-error gates count console.error
      this.restoreState(before, seedsBefore);
      return this.reject(by, type, errText(e), ref);
    }
    if (!res.success) {
      this.restoreState(before, seedsBefore);
      return this.reject(by, type, res.error ?? String(res.failure ?? 'rejected'), ref);
    }
    this.seq += 1;
    const batches = toWireBatches(res.batches);
    // Safety net: writes the engine made outside its Tx (in-place memo writes into
    // game state). Shipped as one explicit batch so clients stay equal; each one is
    // an engine defect to fix at its source (listed in .llm/net-design.md).
    const shadow = wire(afterEffect!) as State;
    applyBatches(shadow, batches);
    const untracked = diffStates(shadow, wire(this.state));
    if (untracked.length > 0) {
      batches.push({ source: 'untracked', changes: untracked });
      this.untrackedLog.push({ seq: this.seq, actionType: type, paths: untracked.map((c) => c.path) });
      this.ctx.logger.warn(`Room ${this.id}: ${untracked.length} write(s) outside the engine Tx in ${type} (seq ${this.seq}): ${untracked.slice(0, 5).map((c) => c.path).join(', ')}`);
    }
    const result: ResultMessage = {
      t: 'result',
      seq: this.seq,
      action: wire(res.action ?? action),
      by,
      batches,
      hashes: syncHashes(this.state),
      phase: Number(this.state.meta?.phase ?? -1),
      events: wire(res.events ?? []),
    };
    if (res.result !== undefined) result.result = wire(res.result) as Dict;
    if (ref !== undefined) result.ref = ref;
    if (this.shareRng) result.rng = this.ctx.seeds.snapshot();
    const changes = this.updateDecisions(result);
    result.waitingOn = this.waitingOn();
    this.log.push(result);
    while (this.log.length > this.keepResults) this.log.shift();
    if (this.store !== null) {
      const entry: StoredResult = { result, roomState: this.roomState() };
      this.store.appendResult(this.id, entry);
      this.sinceSnapshot += 1;
      if (this.sinceSnapshot >= this.snapshotEvery) this.saveSnapshot();
    }
    this.broadcast(result);
    this.announceDecisions(changes);
    for (const fn of this.observers) fn(result);
    return { ok: true, seq: this.seq };
  }

  /** stepNow for a room nobody follows (RoomOptions.alone). */
  private stepAlone(action: Dict, by: number, type: string, run: () => DispatchResult): SubmitOutcome {
    const seeds = this.ctx.seeds.snapshot();
    this.localEffect?.(this.state);
    const res = run();
    if (!res.success) {
      undo(this.state, res);
      this.restoreSeeds(seeds as unknown as Dict);
      return this.reject(by, type, res.error ?? String(res.failure ?? 'rejected'));
    }
    this.seq += 1;
    const result: ResultMessage = { t: 'result', seq: this.seq, action: res.action ?? action, by, batches: [], hashes: {} as ResultMessage['hashes'], phase: Number(this.state.meta?.phase ?? -1), events: wire(res.events ?? []) };
    this.updateDecisions(result);
    for (const fn of this.observers) fn(result);
    return { ok: true, seq: this.seq };
  }

  /** The room's private bookkeeping (stored with snapshots / results). */
  roomState(): Dict {
    const rs: Dict = { stampCounter: this.stampCounter, seeds: this.ctx.seeds.snapshot() };
    if (this.ended !== null) rs.gameOver = { ...this.ended };
    if (this.decisions.length > 0) rs.decisions = structuredClone(this.decisions);
    if (this.notes.length > 0) rs.notes = structuredClone(this.notes);
    return rs;
  }

  /** The Game Log notes the room keeps (the newest MAX_NOTES), oldest first. */
  noteLog(): NoteRecord[] {
    return structuredClone(this.notes);
  }

  /**
   * Godot NetworkManager.send_log_note -> log_note_received on every peer: the seat's note, sanitized
   * (GameEventLog.sanitize_note; empty = nothing), numbered, kept (a rejoin gets it again; stored with the room's
   * bookkeeping, a snapshot written at once so a restart keeps it) and broadcast to every seat and spectator.
   */
  private postNote(player: number, raw: string): void {
    const text = sanitizeNote(raw);
    if (text === '') return;
    const note: NoteRecord = { n: (this.notes.at(-1)?.n ?? 0) + 1, player, text, seq: this.seq };
    this.notes.push(note);
    if (this.notes.length > Room.MAX_NOTES) this.notes.splice(0, this.notes.length - Room.MAX_NOTES);
    this.ctx.logger.info(`Room ${this.id}: P${player} note #${note.n} at seq ${note.seq}: ${text}`);
    if (this.store !== null) this.saveSnapshot();
    this.broadcast({ t: 'note', ...note });
  }

  /** Every kept note to one sink (a (re)joining seat or spectator, after its snapshot / catch-up). */
  private sendNotes(sink: Sink): void {
    for (const note of this.notes) sink({ t: 'note', ...structuredClone(note) });
  }

  /** Close the decisions the result resolved, open the ones its events ask for. */
  private updateDecisions(r: ResultMessage): { closed: string[]; opened: Decision[] } {
    const applied = { type: String(r.action?.type ?? ''), by: r.by };
    const closed: string[] = [];
    this.decisions = this.decisions.filter((d) => {
      if (stillOpen(d, this.state, applied)) return true;
      closed.push(d.id);
      return false;
    });
    // A decision the state cannot describe (reevaluatedByOffers), left open by a result that was not its seat's own
    // action (an opponent's, the TurnTimer's auto END_*, a system answer: by 0): closed when the engine no longer
    // offers that seat anything — the game moved on without it, and waitingOn must follow the engine's real decider.
    if (this.decisions.some((d) => d.player !== applied.by && reevaluatedByOffers(d.kind))) {
      const offered = this.offeredSeats();
      if (offered !== null && offered.size > 0) {
        this.decisions = this.decisions.filter((d) => {
          if (d.player === applied.by || !reevaluatedByOffers(d.kind) || offered.has(d.player)) return true;
          closed.push(d.id);
          return false;
        });
      }
    }
    const opened: Decision[] = [];
    let n = 0;
    // the result's own decision events, then a when-drawn card still pending at the drawer's Command phase (carried over)
    for (const ev of [...(r.events as Dict[]).flatMap((raw) => decisionEvents(raw, this.ctx.seats.networked !== false || this.ctx.seats.apart === true)), ...carriedInteractionEvents(this.state)]) {
      const base = decisionFromEvent(ev, r.phase, r.seq);
      const key = decisionKey(base);
      const had = this.decisions.find((d) => decisionKey(d) === key);
      // The defender may use a second reactive stratagem: the window stays open, but what it offers has changed. The old
      // question is closed and asked anew (a new id), so an answer still on its way to the old one is refused.
      if (had !== undefined && had.kind === 'reactive_stratagem' && JSON.stringify(had.data) !== JSON.stringify(base.data)) {
        this.decisions = this.decisions.filter((d) => d !== had);
        closed.push(had.id);
      } else if (had !== undefined) continue;
      const d: Decision = { id: `d${r.seq}.${++n}`, ...base };
      if (!stillOpen(d, this.state, null)) continue; // answered inside the same action (an AI seat)
      this.decisions.push(d);
      opened.push(d);
      this.ctx.logger.info(`Room ${this.id}: decision ${d.id} ${d.kind} for P${d.player} (acting P${d.actingPlayer})`);
    }
    return { closed, opened };
  }

  private announceDecisions(c: { closed: string[]; opened: Decision[] }): void {
    for (const id of c.closed) this.broadcast({ t: 'decision_closed', id });
    for (const d of c.opened) {
      this.send(d.player, { t: 'decision', decision: structuredClone(d) });
      this.broadcast({ t: 'waiting', id: d.id, kind: d.kind, player: d.player }, d.player);
    }
  }

  private restoreSeeds(s: Dict): void {
    // ctx.seeds is the context's SeedSource; only its counter moves during play.
    if (typeof s.counter === 'number') this.ctx.seeds.counter = s.counter;
  }

  private restoreState(before: State, seeds: { counter: number }): void {
    for (const k of Object.keys(this.state)) delete this.state[k];
    Object.assign(this.state, before);
    this.ctx.seeds.counter = seeds.counter;
  }

  /** Godot ISS-015: payload.rng_seed for an action that has none (31-bit, from the session seed). */
  private stampSeed(action: Dict): void {
    const p = action.payload;
    if (p !== null && typeof p === 'object' && !Array.isArray(p) && Object.hasOwn(p, 'rng_seed')) return;
    this.stampCounter += 1;
    const seed = godotHash([BigInt(this.sessionSeed), BigInt(this.stampCounter)]) & 0x7fffffff;
    action.payload = { ...(p !== null && typeof p === 'object' && !Array.isArray(p) ? p : {}), rng_seed: seed };
  }

  private saveSnapshot(): void {
    if (this.store === null) return;
    this.store.saveSnapshot(this.id, { seq: this.seq, state: wire(this.state) as Dict, roomState: this.roomState() });
    this.store.trimResults(this.id, this.seq);
    this.sinceSnapshot = 0;
  }

  private snapshotMessage(player: number, reason: 'join' | 'rejoin' | 'resync' | 'restore'): ServerMessage {
    const m: Extract<ServerMessage, { t: 'snapshot' }> = { t: 'snapshot', v: PROTOCOL_VERSION, room: this.id, player, seq: this.seq, state: wire(this.state) as Dict, hashes: syncHashes(this.state), reason };
    if (this.ended !== null) m.gameOver = { ...this.ended };
    if (this.shareRng) m.rng = this.ctx.seeds.snapshot();
    m.waitingOn = this.waitingOn();
    const applied = this.log.filter((r) => r.by === player && r.ref !== undefined).map((r) => r.ref as string);
    if (applied.length > 0) m.applied = applied;
    return m;
  }

  private reject(seat: number, actionType: string, reason: string, ref?: string): SubmitOutcome {
    if (seat > 0) this.send(seat, ref === undefined ? { t: 'rejected', actionType, reason } : { t: 'rejected', actionType, reason, ref });
    return { ok: false, reason };
  }

  private refuse(sink: Sink, reason: string): false {
    sink({ t: 'error', reason });
    return false;
  }

  private send(player: number, msg: ServerMessage): void {
    this.sinks.get(player)?.(msg);
  }

  private broadcast(msg: ServerMessage, except?: number): void {
    for (const [p, sink] of this.sinks) if (p !== except) sink(msg);
    for (const sink of this.watchers.values()) sink(msg);
  }
}
