// Online play over the existing relay (host-authoritative, as Godot): the HOST's page
// runs the Room (persisted in localStorage through KvRoomStore, so a reload resumes it)
// and plays its seat through an InProcessLink; the guest joins with the relay code
// (RelayClientLink). The turn timer runs in the host page. Engine contexts come from
// `ctxFor` (the app builds them from its data tables), so this module needs no tables.

import type { EngineContext, State } from '@w40k/engine/core';
import { InProcessLink, KvRoomStore, RelayClientLink, RelayRoomHost, Room, TurnTimer } from '@w40k/net';
import type { NetClient, RoomRecord, RoomStore, ServerMessage, SyncKv, WebSocketCtor } from '@w40k/net';

type Dict = { [key: string]: unknown };
type Logger = { info(msg: string): void; warn(msg: string): void };

/** How the host rebuilds its engine context (new game and resume). */
export type ContextFor = (config: Dict) => EngineContext;

export interface HostOptions {
  roomId: string;
  /** Seat tokens; the host plays `hostSeat`, the guest the other. */
  tokens: { 1: string; 2: string };
  hostSeat?: number;
  relayUrl: string;
  kv: SyncKv;
  ctxFor: ContextFor;
  /** Peer-local writes both sides make (TokenVisual loadout stamping). */
  localEffect?: (s: State) => void;
  /** Turn timer seconds (0: off). */
  turnTimerS?: number;
  clock?: () => number;
  WebSocket?: WebSocketCtor;
  logger?: Logger;
  /** Every message the host seat's client applied (the board session follows it). */
  onMessage?: (msg: ServerMessage) => void;
}

export class HostedGame {
  readonly room: Room;
  readonly relay: RelayRoomHost;
  readonly me: InProcessLink;
  readonly timer: TurnTimer | null;
  readonly store: RoomStore;
  readonly seat: number;
  readonly guestSeat: number;
  private readonly o: HostOptions;

  private constructor(o: HostOptions, room: Room, store: RoomStore) {
    this.o = o;
    this.room = room;
    this.store = store;
    this.seat = o.hostSeat ?? 1;
    this.guestSeat = this.seat === 1 ? 2 : 1;
    this.relay = new RelayRoomHost({ url: o.relayUrl, room, guestSeat: this.guestSeat, WebSocket: o.WebSocket, logger: o.logger });
    this.me = new InProcessLink(room, { player: this.seat, token: o.tokens[this.seat as 1 | 2], localEffect: o.localEffect, onMessage: o.onMessage });
    this.timer = (o.turnTimerS ?? 0) > 0 ? new TurnTimer(room, { turnTimeoutMs: o.turnTimerS! * 1000, clock: o.clock }) : null;
  }

  /** A new game: the Room over the initial state, stored, the host seat connected, the game started. */
  static create(o: HostOptions, state: State, config: Dict, start: StartOptions = {}): HostedGame {
    const store = new KvRoomStore(o.kv);
    const room = Room.create({ room: o.roomId, ctx: o.ctxFor(config), state, tokens: { '1': o.tokens[1], '2': o.tokens[2] }, store, config, rngSeeds: 'none', localEffect: o.localEffect, snapshotEvery: 25, keepResults: 400 });
    const g = new HostedGame(o, room, store);
    if (!g.me.connect()) throw new Error('host seat refused');
    if (start.midGame !== true) {
      const st = room.start();
      if (!st.ok) throw new Error(`the game did not start: ${JSON.stringify(st)}`);
    } else o.logger?.info(`HostedGame ${o.roomId}: a mid-game state (no START_GAME: R${String(state.meta?.battle_round ?? '?')} phase ${String(state.meta?.phase ?? '?')})`);
    g.timer?.start();
    o.logger?.info(`HostedGame ${o.roomId}: created (P${g.seat} hosts, P${g.guestSeat} joins over the relay)`);
    return g;
  }

  /** The room this page hosted before a reload (null: none stored). */
  static resume(o: HostOptions): HostedGame | null {
    const store = new KvRoomStore(o.kv);
    if (store.loadRoom(o.roomId) === null) return null;
    const room = Room.restore(store, o.roomId, (rec: RoomRecord) => o.ctxFor(rec.config), { rngSeeds: 'none', localEffect: o.localEffect, snapshotEvery: 25, keepResults: 400 });
    const g = new HostedGame(o, room, store);
    if (!g.me.connect()) throw new Error('host seat refused');
    g.timer?.start();
    o.logger?.info(`HostedGame ${o.roomId}: resumed at seq ${room.currentSeq}`);
    return g;
  }

  get client(): NetClient {
    return this.me.client;
  }

  /** Open the relay link: resolves with the code to give the guest (a new one after each re-open). */
  open(): Promise<string> {
    return this.relay.open();
  }

  /** One timer step (the app calls it every second). */
  tick(): void {
    this.timer?.tick();
  }

  concede(): void {
    this.me.client.concede();
  }

  /** P2-41 "Claim victory" after the opponent's grace ran out. */
  claimVictory(): void {
    this.room.endGame(this.seat, 'disconnect');
  }

  async close(): Promise<void> {
    this.timer?.stop();
    this.me.kill();
    await this.relay.close();
  }
}

export interface GuestOptions {
  roomId: string;
  seat: number;
  token: string;
  relayUrl: string;
  localEffect?: (s: State) => void;
  WebSocket?: WebSocketCtor;
  onHostGone?: () => void;
  onMessage?: (msg: ServerMessage) => void;
  /** This guest's own relay connection dropped (true) / came back (false). */
  onConnection?: (offline: boolean) => void;
}

/**
 * The guest: a NetClient over the relay. `join(code)` again after the host re-opened (catch-up).
 * Its OWN connection dropping (the socket closed while the host is still there: a network blip) makes it `offline`
 * (Godot WebSocketRelay.disconnected -> "Disconnected from server") and it reconnects itself with the same client
 * (catch-up from its seq), after `retryMs` waits; `reconnect()` tries at once. A host that left the relay is not
 * this: that is hostGone (the host-gone panel), where the guest waits for the host's new code.
 */
export class GuestGame {
  readonly link: RelayClientLink;
  /** The guest's own connection is down (not the host leaving: link.hostGone). */
  offline = false;
  /** The waits before each automatic reconnect attempt (the last repeats); [] turns them off (reconnect() only). */
  retryMs: number[] = [1000, 2000, 4000, 8000];
  private code = '';
  private closing = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly onConnection?: (offline: boolean) => void;
  constructor(o: GuestOptions) {
    this.onConnection = o.onConnection;
    // lostActions 'report' (net): a click while the relay or the host is away is refused at once, one the host had not
    // confirmed when it left is reported — never dropped silently. Not 'resend': Join again builds a new PlayScreen /
    // client, so this one's outbox would not survive the rejoin
    this.link = new RelayClientLink(o.relayUrl, { room: o.roomId, player: o.seat, token: o.token, localEffect: o.localEffect, WebSocket: o.WebSocket, onHostGone: o.onHostGone, onMessage: o.onMessage, lostActions: 'report', onClose: () => this.dropped() });
  }
  get client(): NetClient {
    return this.link.client;
  }
  async join(code: string): Promise<void> {
    this.code = code;
    await this.link.connect(code);
    this.attempt = 0;
    this.setOffline(false);
  }
  /** Try the relay again now (the top bar's Reconnect, or the automatic retry): same client, catch-up from its seq. */
  async reconnect(): Promise<boolean> {
    if (this.closing || this.code === '' || this.link.hostGone) return false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    try {
      await this.link.connect(this.code);
      this.attempt = 0;
      this.setOffline(false);
      return true;
    } catch (e) {
      // the code is gone: the host left while this device was away, so no "host left" message came (the host-gone panel)
      if (/Game not found/.test(String(e))) {
        this.link.hostLeft();
        return false;
      }
      // still down (or the host left meanwhile: hostGone, the host-gone panel takes over). The close schedules the next
      // try; a relay that refused the join ("Game is full": it still holds this guest's dead socket) closes nothing
      this.dropped();
      return false;
    }
  }
  /**
   * The device is back (a phone unlocked, its browser shown again, the network returned). A socket that died meanwhile
   * can still look open, with no close event for minutes: ask the room for its state over it, and take a new connection
   * when nothing answers within `waitMs`. An answer also brings this seat up to date, and the host sees no drop.
   */
  async wake(waitMs = 3000): Promise<'ok' | 'reconnected' | 'offline'> {
    if (this.closing || this.code === '' || this.link.hostGone) return 'offline';
    if (!this.offline && this.link.connected) {
      const n = this.link.received.length;
      this.client.resync('back from the background');
      try {
        await this.link.until(() => this.link.received.length > n || !this.link.connected, waitMs, 'an answer after coming back');
        if (this.link.connected) return 'ok';
      } catch {
        // (no answer: the socket is dead)
      }
    }
    if (this.closing) return 'offline';
    this.setOffline(true);
    return (await this.reconnect()) ? 'reconnected' : 'offline';
  }
  concede(): void {
    this.link.client.concede();
  }
  close(): Promise<void> {
    this.closing = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    return this.link.close();
  }
  /** The link's socket closed: our own drop unless we close or the host left (hostGone). */
  private dropped(): void {
    if (this.closing || this.link.hostGone || this.code === '') return;
    this.setOffline(true);
    if (this.retryMs.length === 0 || this.timer !== null) return;
    const wait = this.retryMs[Math.min(this.attempt, this.retryMs.length - 1)];
    this.attempt += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.reconnect();
    }, wait);
  }
  private setOffline(v: boolean): void {
    if (this.offline === v) return;
    this.offline = v;
    this.onConnection?.(v);
  }
}

/**
 * How a new game starts. midGame: the state is a game already under way (a what-if branch, plan §4 Phase 4.2
 * "Play this branch"): the Room takes it as it is — no START_GAME, whose startPhase would re-enter the current
 * phase (entry hooks again, phase locals reset, the Command phase's CP granted twice) — as a resumed game does.
 */
export interface StartOptions {
  midGame?: boolean;
  /**
   * P2-41 "Continue in single-player": the online game's result number and the room's bookkeeping
   * (Room.roomState(): open decisions, the dice stream) the new room carries on from, as Godot's game goes on
   * after NetworkManager.finalize_disconnect_as_single_player switches to OFFLINE. Implies midGame. A room
   * stored under the same id (the host's own) is replaced, so Resume reopens the continued game.
   */
  continueFrom?: { seq: number; roomState: Dict };
}

export interface LocalOptions {
  roomId: string;
  kv: SyncKv;
  ctxFor: ContextFor;
  localEffect?: (s: State) => void;
  /** The seats a human plays on this device (hot-seat: [1, 2]; vs AI: [1]). */
  humanSeats: number[];
  /** Every message a seat's client applied. */
  onMessage?: (seat: number, msg: ServerMessage) => void;
  /** Checked before a seat's action leaves its client (NetClient gate): a string refuses it locally (PlayDeps.hooks.gate). */
  gate?: (seat: number, action: Dict) => string | null;
  logger?: Logger;
}

/**
 * A game on this device (hot-seat, vs AI): the same Room, stored in localStorage (resume),
 * one InProcessLink per seat. An AI seat is driven by the app (an AiSeat on its link's
 * client: a lockstep replica, hence shareRng).
 */
export class LocalGame {
  readonly room: Room;
  readonly links: { [seat: number]: InProcessLink } = {};
  readonly o: LocalOptions;

  private constructor(o: LocalOptions, room: Room) {
    this.o = o;
    this.room = room;
    for (const p of [1, 2]) {
      const gate = o.gate;
      this.links[p] = new InProcessLink(room, { player: p, token: `local-${p}`, localEffect: o.localEffect, onMessage: (m) => o.onMessage?.(p, m), ...(gate ? { gate: (a: Dict) => gate(p, a) } : {}) });
    }
  }

  static readonly ROOM_OPTS = { rngSeeds: 'none' as const, shareRng: true, snapshotEvery: 25, keepResults: 400 };

  /** A new game (not connected yet: attach AI seats to its clients, then begin()). */
  static create(o: LocalOptions, state: State, config: Dict, start: StartOptions = {}): LocalGame {
    const store = new KvRoomStore(o.kv);
    const from = start.continueFrom;
    if (from !== undefined && store.loadRoom(o.roomId) !== null) store.deleteRoom(o.roomId);
    const room = Room.create({ room: o.roomId, ctx: o.ctxFor(config), state, tokens: { '1': 'local-1', '2': 'local-2' }, store, config, localEffect: o.localEffect, ...(from !== undefined ? { seq: from.seq, roomState: from.roomState } : {}), ...LocalGame.ROOM_OPTS });
    const g = new LocalGame(o, room);
    g.fresh = start.midGame !== true && from === undefined;
    if (from !== undefined) o.logger?.info(`LocalGame ${o.roomId}: continues the online game at seq ${from.seq} (${Object.keys(from.roomState).join(', ') || 'no room bookkeeping'})`);
    o.logger?.info(`LocalGame ${o.roomId}: created (humans: ${o.humanSeats.join(', ')}${g.fresh ? '' : `; a mid-game state, no START_GAME: R${String(state.meta?.battle_round ?? '?')} phase ${String(state.meta?.phase ?? '?')}`})`);
    return g;
  }

  /** The game stored before a reload (null: none); not connected yet (see create). */
  static resume(o: LocalOptions): LocalGame | null {
    const store = new KvRoomStore(o.kv);
    if (store.loadRoom(o.roomId) === null) return null;
    const room = Room.restore(store, o.roomId, (rec: RoomRecord) => o.ctxFor(rec.config), { localEffect: o.localEffect, ...LocalGame.ROOM_OPTS });
    o.logger?.info(`LocalGame ${o.roomId}: resumed at seq ${room.currentSeq}`);
    return new LocalGame(o, room);
  }

  private fresh = false;

  /** Connect both seats (each gets its snapshot): an AI seat's replica is built after this. */
  connect(): void {
    for (const p of [1, 2]) if (!this.links[p].connected && !this.links[p].connect()) throw new Error(`seat ${p} refused`);
  }

  /** The room's game is under way: a resumed game, a mid-game start (seq 0, no START_GAME — an AI seat must not
   *  wait for one: a what-if branch with the AI to move, SIM), or START_GAME done. False only before startIfNew(). */
  get started(): boolean {
    return !this.fresh || this.room.currentSeq > 0;
  }

  /** A new game: START_GAME (nothing for a resumed one). */
  startIfNew(): void {
    if (!this.fresh) return;
    this.fresh = false;
    const st = this.room.start();
    if (!st.ok) throw new Error(`the game did not start: ${JSON.stringify(st)}`);
  }

  /** connect() then startIfNew(). */
  begin(): void {
    this.connect();
    this.startIfNew();
  }

  client(seat: number): NetClient {
    return this.links[seat].client;
  }

  /** The seat the game waits on (open decision > window decider > phase hook > active player). */
  waitingOn(): number {
    return this.room.waitingOn();
  }

  concede(seat: number): void {
    this.links[seat].client.concede();
  }

  close(): void {
    for (const p of [1, 2]) this.links[p].kill();
  }
}
