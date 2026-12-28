// Host-authoritative play over the EXISTING relay (server/relay-server.js:
// `create` -> 6-char code, `join` with the code, `relay` forwards `data` to the
// other socket verbatim, `opponent_disconnected`, the host leaving deletes the
// game). Godot's model: the HOST's game is the authority (NetworkManager), the
// relay never reads payloads. Here the host's page runs the Room (the same
// pure-TS Room the server-authoritative path uses) and plays its own seat
// through an InProcessLink; the guest is an ordinary NetClient whose protocol
// frames travel inside the relay's `data`. No server change is needed.
//
//   guest NetClient ──{type:'relay', data:{w40k_net, msg}}──> relay ──> RelayRoomHost ──> Room
//
// Frames are tagged (`w40k_net: 1`) so a Godot build that joins the same code
// is told apart (its frames are logged and dropped, it gets an `error`).
// Limits of the legacy relay (by design, not of this adapter): one guest per
// code (no spectators); when the host's socket closes the relay deletes the
// code — the host re-opens (`reopen()`, a new code) and the guest joins that
// code with its last seq (catch-up as on any reconnect).

import { NetClient } from './client.ts';
import type { ClientOptions } from './client.ts';
import type { ClientMessage, ServerMessage } from './protocol.ts';
import type { Room } from './room.ts';
import type { WebSocketCtor, WebSocketLike } from './ws-client.ts';

/** The tag inside the relay's `data` (protocol version of these frames). */
export const RELAY_NET_TAG = 'w40k_net';
export const RELAY_NET_VERSION = 1;

/** relay-server.js -> client frames. */
export type RelayServerFrame =
  | { type: 'created'; code: string }
  | { type: 'joined'; code: string }
  | { type: 'guest_joined' }
  | { type: 'relay'; data: unknown }
  | { type: 'opponent_disconnected' }
  | { type: 'error'; message: string };

/** client -> relay-server.js frames. */
export type RelayClientFrame = { type: 'create' } | { type: 'join'; code: string } | { type: 'relay'; data: unknown };

const OPEN = 1;

/** The protocol message inside a relay `data` payload (null: not ours). */
export function unwrapRelayData<T>(data: unknown): T | null {
  if (data === null || typeof data !== 'object') return null;
  const d = data as { [k: string]: unknown };
  if (d[RELAY_NET_TAG] !== RELAY_NET_VERSION || d.msg === null || typeof d.msg !== 'object') return null;
  return d.msg as T;
}

export function wrapRelayData(msg: ClientMessage | ServerMessage): { [k: string]: unknown } {
  return { [RELAY_NET_TAG]: RELAY_NET_VERSION, msg };
}

function socketCtor(o: { WebSocket?: WebSocketCtor }): WebSocketCtor {
  const Ctor = o.WebSocket ?? (globalThis as unknown as { WebSocket?: WebSocketCtor }).WebSocket;
  if (Ctor === undefined) throw new Error('relay: no WebSocket implementation');
  return Ctor;
}

function parse(ev: { data: unknown }): RelayServerFrame | null {
  try {
    const f = JSON.parse(String(ev.data)) as RelayServerFrame;
    return f !== null && typeof f === 'object' && typeof f.type === 'string' ? f : null;
  } catch {
    return null;
  }
}

class Waiters {
  private list: Array<{ pred: () => boolean; resolve: () => void }> = [];
  until(pred: () => boolean, timeoutMs: number, what: string): Promise<void> {
    if (pred()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.list = this.list.filter((w) => w.resolve !== done);
        reject(new Error(`relay: timed out waiting for ${what}`));
      }, timeoutMs);
      const done = (): void => {
        clearTimeout(t);
        resolve();
      };
      this.list.push({ pred, resolve: done });
    });
  }
  wake(): void {
    const ready = this.list.filter((w) => w.pred());
    if (ready.length === 0) return;
    this.list = this.list.filter((w) => !ready.includes(w));
    for (const w of ready) w.resolve();
  }
}

// ── the host: runs the Room, serves the guest seat through the relay ────────

export interface RelayHostOptions {
  /** The relay's WebSocket URL (the legacy path: ws(s)://host:port). */
  url: string;
  room: Room;
  /** The seat the guest plays (default 2). Its token is the room's. */
  guestSeat?: number;
  WebSocket?: WebSocketCtor;
  logger?: { info(msg: string): void; warn(msg: string): void };
  /** The relay socket closed (the relay has deleted the code; `reopen()` gets a new one). */
  onClose?: (ev: { code: number; reason: string }) => void;
}

export class RelayRoomHost {
  readonly o: RelayHostOptions;
  readonly guestSeat: number;
  /** The code the relay gave (null before `open()` / after the socket closed). */
  code: string | null = null;
  /** The guest's seat is bound (its hello was accepted) on the current relay link. */
  guestBound = false;
  /** Relay events in order (diagnostics): created, guest_joined, hello, opponent_disconnected, ... */
  readonly events: string[] = [];
  private ws: WebSocketLike | null = null;
  private readonly Ctor: WebSocketCtor;
  private readonly waiters = new Waiters();

  constructor(o: RelayHostOptions) {
    this.o = o;
    this.guestSeat = o.guestSeat ?? 2;
    this.Ctor = socketCtor(o);
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === OPEN;
  }

  /** Connect to the relay and `create` a game; resolves with the code to give the guest. */
  open(): Promise<string> {
    this.dropSocket();
    return new Promise((resolve, reject) => {
      const ws = new this.Ctor(this.o.url);
      this.ws = ws;
      this.code = null;
      this.guestBound = false;
      let settled = false;
      ws.onopen = () => this.raw({ type: 'create' });
      ws.onmessage = (ev) => {
        const f = parse(ev);
        if (f === null) {
          this.o.logger?.warn('RelayRoomHost: relay frame is not JSON');
          return;
        }
        if (f.type === 'created') {
          this.code = String(f.code);
          this.events.push(`created ${this.code}`);
          this.o.logger?.info(`RelayRoomHost ${this.o.room.id}: relay code ${this.code} (guest seat P${this.guestSeat})`);
          if (!settled) {
            settled = true;
            resolve(this.code);
          }
        } else if (f.type === 'error' && !settled) {
          settled = true;
          reject(new Error(`relay: ${f.message}`));
        } else {
          this.onFrame(f);
        }
        this.waiters.wake();
      };
      ws.onclose = (ev) => {
        if (this.ws === ws) {
          this.ws = null;
          this.code = null;
          this.unbindGuest('relay socket closed');
        }
        this.events.push(`closed ${ev.code}`);
        this.o.onClose?.({ code: ev.code, reason: ev.reason });
        if (!settled) {
          settled = true;
          reject(new Error(`relay: closed ${ev.code} ${ev.reason}`));
        }
        this.waiters.wake();
      };
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error('relay: socket error'));
        }
      };
    });
  }

  /** Close a previous relay socket without reporting it (a re-open replaces it). */
  private dropSocket(): void {
    const prev = this.ws;
    if (prev === null) return;
    this.ws = null;
    prev.onclose = null;
    prev.onmessage = null;
    prev.close(1000, 'reopen');
    this.unbindGuest('relay socket replaced');
  }

  /** After the relay link was lost: a new socket and a new code (the relay deleted the old one). */
  reopen(): Promise<string> {
    return this.open();
  }

  /** Leave the relay (the relay deletes the code; the guest is told opponent_disconnected). */
  close(): Promise<void> {
    const ws = this.ws;
    if (ws === null) return Promise.resolve();
    return new Promise((resolve) => {
      const prev = ws.onclose;
      ws.onclose = (ev) => {
        prev?.(ev);
        resolve();
      };
      ws.close(1000, 'host left');
    });
  }

  until(pred: () => boolean, timeoutMs = 10_000, what = 'condition'): Promise<void> {
    return this.waiters.until(pred, timeoutMs, what);
  }

  private raw(f: RelayClientFrame): void {
    if (this.ws !== null && this.ws.readyState === OPEN) this.ws.send(JSON.stringify(f));
  }

  private toGuest(msg: ServerMessage): void {
    this.raw({ type: 'relay', data: wrapRelayData(msg) });
  }

  private onFrame(f: RelayServerFrame): void {
    switch (f.type) {
      case 'guest_joined':
        this.events.push('guest_joined');
        this.o.logger?.info(`RelayRoomHost ${this.o.room.id}: a guest joined ${String(this.code)}; waiting for its hello`);
        return;
      case 'opponent_disconnected':
        this.events.push('opponent_disconnected');
        this.unbindGuest('guest left the relay');
        return;
      case 'error':
        this.events.push(`error ${f.message}`);
        this.o.logger?.warn(`RelayRoomHost ${this.o.room.id}: relay error: ${f.message}`);
        return;
      case 'relay': {
        const msg = unwrapRelayData<ClientMessage>(f.data);
        if (msg === null) {
          this.o.logger?.warn(`RelayRoomHost ${this.o.room.id}: dropped a relay frame that is not ${RELAY_NET_TAG} v${RELAY_NET_VERSION} (a Godot client on this code?)`);
          this.toGuest({ t: 'error', reason: `this game is hosted by the web build (${RELAY_NET_TAG} v${RELAY_NET_VERSION})` });
          return;
        }
        this.fromGuest(msg);
        return;
      }
      default:
        return;
    }
  }

  private fromGuest(msg: ClientMessage): void {
    if (!this.guestBound) {
      if (msg.t !== 'hello') {
        this.toGuest({ t: 'error', reason: msg.t === 'watch' ? 'the relay carries one guest seat, no spectators' : 'first frame must be hello' });
        return;
      }
      if (Math.trunc(Number(msg.player)) !== this.guestSeat) {
        this.toGuest({ t: 'error', reason: `the guest plays seat ${this.guestSeat}` });
        return;
      }
      // Bound before the room answers: what it sends during connect() goes out.
      this.guestBound = true;
      if (!this.o.room.connect(msg, (m) => this.toGuest(m))) {
        this.guestBound = false;
        this.events.push('hello refused');
        return; // the room sent its error
      }
      this.events.push(`hello P${this.guestSeat} lastSeq ${String(msg.lastSeq ?? -1)}`);
      return;
    }
    this.o.room.receive(this.guestSeat, msg);
  }

  private unbindGuest(why: string): void {
    if (!this.guestBound) return;
    this.guestBound = false;
    this.o.logger?.info(`RelayRoomHost ${this.o.room.id}: P${this.guestSeat} disconnected (${why})`);
    this.o.room.disconnect(this.guestSeat);
  }
}

// ── the guest: a NetClient whose frames ride the relay ─────────────────────

export interface RelayClientOptions extends Omit<ClientOptions, 'send'> {
  WebSocket?: WebSocketCtor;
  /** The host left the relay (the code is gone; wait for a new one). */
  onHostGone?: () => void;
  onClose?: (ev: { code: number; reason: string }) => void;
}

export class RelayClientLink {
  readonly url: string;
  readonly client: NetClient;
  /** Every protocol message received, in order (diagnostics). */
  readonly received: ServerMessage[] = [];
  /** The code joined last. */
  code = '';
  /** The host left the relay since the last join. */
  hostGone = false;
  private ws: WebSocketLike | null = null;
  private joined = false;
  private readonly Ctor: WebSocketCtor;
  private readonly o: RelayClientOptions;
  private readonly waiters = new Waiters();

  constructor(url: string, o: RelayClientOptions) {
    this.url = url;
    this.o = o;
    this.Ctor = socketCtor(o);
    const { WebSocket: _w, onHostGone: _h, onClose: _c, ...co } = o;
    this.client = new NetClient({
      ...co,
      send: (msg) => {
        if (this.ws !== null && this.ws.readyState === OPEN && this.joined) this.ws.send(JSON.stringify({ type: 'relay', data: wrapRelayData(msg) } satisfies RelayClientFrame));
      },
      connected: () => this.connected,
    });
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === OPEN && this.joined && !this.hostGone;
  }

  /** The host is gone, learned by other means than the relay's message (its code no longer exists). */
  hostLeft(): void {
    if (this.hostGone) return;
    this.hostGone = true;
    this.client.linkDown();
    this.o.onHostGone?.();
  }

  /** Join `code` and say hello (with the last seq: catch-up); resolves on the room's snapshot / catch-up. */
  connect(code: string): Promise<void> {
    this.code = code;
    this.hostGone = false;
    this.joined = false;
    const before = this.received.length;
    // a previous socket (the host left: the relay keeps the socket, not the code) is closed first
    const prev = this.ws;
    this.ws = null;
    if (prev !== null) {
      prev.onclose = null;
      prev.onmessage = null;
      prev.close(1000, 'rejoin');
    }
    return new Promise((resolve, reject) => {
      const ws = new this.Ctor(this.url);
      this.ws = ws;
      let settled = false;
      const fail = (e: Error): void => {
        if (!settled) {
          settled = true;
          reject(e);
        }
      };
      ws.onopen = () => ws.send(JSON.stringify({ type: 'join', code } satisfies RelayClientFrame));
      ws.onmessage = (ev) => {
        const f = parse(ev);
        if (f === null) return;
        if (f.type === 'joined') {
          this.joined = true;
          ws.send(JSON.stringify({ type: 'relay', data: wrapRelayData(this.client.hello()) } satisfies RelayClientFrame));
        } else if (f.type === 'error') {
          fail(new Error(`relay: ${f.message}`));
        } else if (f.type === 'opponent_disconnected') {
          this.hostGone = true;
          this.client.linkDown();
          this.o.onHostGone?.();
          fail(new Error('relay: host left'));
        } else if (f.type === 'relay') {
          const msg = unwrapRelayData<ServerMessage>(f.data);
          if (msg !== null) {
            this.received.push(msg);
            this.client.receive(msg);
            if (!settled && this.received.length > before) {
              if (msg.t === 'snapshot' || msg.t === 'catch_up') {
                settled = true;
                resolve();
              } else if (msg.t === 'error') {
                fail(new Error(msg.reason));
              }
            }
          }
        }
        this.waiters.wake();
      };
      ws.onclose = (ev) => {
        if (this.ws === ws) {
          this.ws = null;
          this.joined = false;
          this.client.linkDown();
        }
        this.o.onClose?.({ code: ev.code, reason: ev.reason });
        fail(new Error(`relay: closed ${ev.code} ${ev.reason}`));
        this.waiters.wake();
      };
      ws.onerror = () => fail(new Error('relay: socket error'));
    });
  }

  close(): Promise<void> {
    const ws = this.ws;
    if (ws === null) return Promise.resolve();
    return new Promise((resolve) => {
      const prev = ws.onclose;
      ws.onclose = (ev) => {
        prev?.(ev);
        resolve();
      };
      ws.close(1000, 'bye');
    });
  }

  until(pred: () => boolean, timeoutMs = 10_000, what = 'condition'): Promise<void> {
    return this.waiters.until(pred, timeoutMs, what);
  }
}
